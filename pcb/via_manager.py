"""What the tools that place vias share: the run itself and the groups it leaves on the board."""
import time
from dataclasses import replace
from typing import Callable

import shapely
from shapely.geometry import MultiPoint, Point

from .board_reader import BoardReader
from .board_writer import BoardWriter
from .design_rules import project_file, read_design_rules
from .footprints import read_groups
from .geometry import XY, mm_to_nm
from .items import WriteError
from .placement import ProgressCallback, fit_default_via_to_board
from .refill import refill_after
from .snapshot import BoardSnapshot
from .types import DesignRules, ViaGroupInfo


class GroupNotFoundError(RuntimeError):
    """The group was deleted or changed in the editor since it was listed."""


def read_board_rules(board) -> DesignRules:
    project = board.get_project()
    if not project.path or not project.name:
        return read_design_rules("")
    return read_design_rules(project_file(project.path, project.name))


# The gap that KiCad leaves around a via is a polygon, slightly larger than the clearance.
_GAP_TOLERANCE_NM = mm_to_nm(0.05)


def without_group(snapshot: BoardSnapshot, group_id: str) -> BoardSnapshot:
    """The board as if the vias of the group were not there, to plan the ones that replace them."""
    group = next((g for g in snapshot.groups if g.id == group_id), None)
    if group is None:
        raise GroupNotFoundError("That group is no longer on the board.")
    members = set(group.item_ids)
    removed = [v for v in snapshot.vias if v.id in members]

    def closed(zone, fill):
        """The fill without the gaps of the removed vias of other nets."""
        discs = []
        for via in removed:
            reach = via.diameter // 2 + max(zone.clearance, via.clearance) + _GAP_TOLERANCE_NM
            center = Point(via.position)
            if via.net != zone.net and not fill.is_empty and shapely.dwithin(fill, center, reach):
                discs.append(center.buffer(reach))
        return shapely.union_all([fill, *discs]).intersection(zone.outline) if discs else fill

    return replace(
        snapshot,
        vias=[v for v in snapshot.vias if v.id not in members],
        zones=[replace(z, fills={layer: closed(z, fill) for layer, fill in z.fills.items()}) for z in snapshot.zones],
    )


class ViaManager:
    """State of a via tool while the window is open.

    KiCad stays usable with the window open: the user can edit, undo, change the
    selection or switch boards. So the board is fetched again for every operation
    and nothing read from it is kept between operations. The preview is the exception.
    """

    LABEL = ""         # Name of the undo steps in KiCad.
    GROUP_PREFIX = ""  # Groups are named '<prefix>_<timestamp>'.
    KEEP_SELECTED: tuple = ()  # Types that stay selected when a group is highlighted.

    def __init__(self, get_board: Callable, options):
        """get_board returns the board open now; normally it is KiCad.get_board."""
        self._get_board = get_board
        self.options = options
        self.placed_ids: list[str] = []  # The vias of the last apply, in the order of the plan.
        self._highlighted = False
        self._preview: BoardSnapshot | None = None
        self._preview_unknown: set[str] = set()
        self.fit_via()

    def fit_via(self) -> None:
        """Raises the via to the minimums of the open board."""
        fit_default_via_to_board(self.options.via, read_board_rules(self._get_board()))

    def plan(self, snapshot: BoardSnapshot, progress: ProgressCallback | None):
        """Returns an object with the positions and the result to fill in."""
        raise NotImplementedError

    def draw_targets(self, snapshot: BoardSnapshot) -> dict:
        """What the vias go around: 'route', 'arrows', 'zones' and the 'focus' bounds, in mm."""
        raise NotImplementedError

    def read_preview(self, reload: bool) -> tuple[BoardSnapshot, bool]:
        """The board to draw, and whether it was read now.

        It is kept because every change of an option asks for a new plan, and reading a
        large board takes seconds. apply() never uses it.
        """
        board = self._get_board()
        reader = BoardReader(board)
        if self._preview is not None and not reload:
            reader.read_selection(self._preview)
            if reader.unknown_selection <= self._preview_unknown:
                return self._preview, False
        self._preview = None  # If the read fails, the next one must not use the old board.
        self._preview = reader.read(read_board_rules(board))
        self._preview_unknown = reader.unknown_selection
        return self._preview, True

    def list_net_names(self) -> list[str]:
        return sorted(n.name for n in self._get_board().get_nets() if n.name)

    def apply(self, progress: ProgressCallback | None = None, replaced_group: str = ""):
        """With replaced_group, the new vias take the place of that group in the same undo step."""
        self.options.validate()
        board = self._get_board()
        rules = read_board_rules(board)
        if progress:
            progress("Reading the board...")
        snapshot = BoardReader(board).read(rules)
        plan = self.plan(without_group(snapshot, replaced_group) if replaced_group else snapshot, progress)
        result = plan.result
        if progress and not progress("Adding vias...", can_cancel=False):
            result.cancelled = True
        if result.cancelled:
            # Nothing is written until the plan is complete, so cancelling leaves the board as it was.
            result.placed = 0
            return result
        if not plan.positions:
            return result

        self._preview = None
        writer = BoardWriter(board, self.LABEL)
        replaced = self._current(replaced_group) if replaced_group else None
        gone = set(replaced.via_ids) if replaced else set()
        radius = mm_to_nm(self.options.via.copper_diameter_mm) / 2
        self._write(writer, board, snapshot, plan.positions, result, replaced)
        places = [*plan.positions, *(via.position for via in snapshot.vias if via.id in gone)]
        refill_after(board, result, self.options.refill, lambda: [(None, MultiPoint(places).buffer(radius))], progress)
        return result

    def _write(self, writer: BoardWriter, board, snapshot: BoardSnapshot, positions: list[XY], result,
               replaced: ViaGroupInfo | None) -> None:
        net = next(n for n in board.get_nets() if n.name == self.options.net_name)
        self.placed_ids = via_ids = writer.place_vias(
            positions,
            net,
            mm_to_nm(self.options.via.copper_diameter_mm),
            mm_to_nm(self.options.via.drill_diameter_mm),
            replaced.via_ids + [replaced.group_id] if replaced else [],
        )
        self._highlighted = False
        try:
            result.group_id = writer.group_items(self.unique_group_name({g.name for g in snapshot.groups}), via_ids)
        except WriteError as e:
            # The vias are already on the board and work without the group.
            result.group_error = str(e)

    # --- groups ----------------------------------------------------------------

    @classmethod
    def is_own_group(cls, name: str) -> bool:
        return name == cls.GROUP_PREFIX or name.startswith(cls.GROUP_PREFIX + "_")

    def parse_group_timestamp(self, name: str) -> int:
        """Trailing timestamp of '<prefix>_<ts>', or 0 if absent."""
        suffix = name.removeprefix(self.GROUP_PREFIX + "_")
        return int(suffix) if suffix != name and suffix.isdecimal() else 0

    def unique_group_name(self, existing: set[str], now: float | None = None) -> str:
        stamp = int(time.time() if now is None else now)
        while f"{self.GROUP_PREFIX}_{stamp}" in existing:
            stamp += 1
        return f"{self.GROUP_PREFIX}_{stamp}"

    def list_groups(self) -> list[ViaGroupInfo]:
        board = self._get_board()
        vias = {v.id.value: v for v in board.get_vias()}
        infos = []
        for group in read_groups(board):
            name = group.name
            if not self.is_own_group(name):
                continue
            via_ids = [i.value for i in group.items if i.value in vias]
            first = vias[via_ids[0]] if via_ids else None
            infos.append(ViaGroupInfo(
                group_id=group.id.value,
                name=name,
                net_name=first.net.name if first else "",
                via_ids=via_ids,
                created_timestamp=self.parse_group_timestamp(name),
                copper_diameter=first.diameter if first else 0,
                drill_diameter=first.drill_diameter if first else 0,
            ))
        infos.sort(key=lambda i: i.created_timestamp, reverse=True)
        return infos

    def _current(self, group_id: str) -> ViaGroupInfo:
        for info in self.list_groups():
            if info.group_id == group_id:
                return info
        raise GroupNotFoundError("That group is no longer on the board.")

    def highlight_group(self, group_id: str) -> list[XY]:
        """Selects the group's vias in the editor, so they are easy to see. Returns where they are."""
        via_ids = set(self._current(group_id).via_ids)
        board = self._get_board()
        BoardWriter(board, self.LABEL).select_only([*via_ids, *self._kept(board)])
        self._highlighted = True
        return [(v.position.x, v.position.y) for v in board.get_vias() if v.id.value in via_ids]

    def _kept(self, board) -> list[str]:
        if not self.KEEP_SELECTED:
            return []
        return [item.id.value for item in board.get_selection(self.KEEP_SELECTED)]

    def clear_highlight(self) -> None:
        if self._highlighted:
            board = self._get_board()
            BoardWriter(board, self.LABEL).select_only(self._kept(board))
            self._highlighted = False

    def delete_group(self, group_id: str) -> int:
        """Deletes the group and its vias in one commit. Returns the vias deleted.

        Other items the user added to the group stay on the board: deleting the
        group just ungroups them.
        """
        current = self._current(group_id)
        board = self._get_board()
        BoardWriter(board, self.LABEL).select_only(self._kept(board))
        self._highlighted = False
        self._preview = None
        BoardWriter(board, self.LABEL).delete_items(current.via_ids + [current.group_id])
        return current.via_count
