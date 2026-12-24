from host.tool import command
from pcb.board_reader import TRACK_TYPES, BoardReader
from pcb.footprints import replace_selection
from pcb.geometry import mm_to_nm, nm_to_mm
from pcb.via_manager import read_board_rules
from tools.via_review import find_off_track, mark_of
from tools.via_skips import SKIPPED, Skip, main_reason
from tools.via_storage import GroupStore
from tools.via_tool import ViaTool

from .manager import RouteShieldingManager
from .placed import Placed, bare_length, moved_by_hand, places_now, read_placed, save_placed, tracks_of
from .picks import draw_picks
from .placement import gap_minimum
from .types import Side

STORE = GroupStore(
    "route-shielding",
    {"pitch": float, "offset": float, "side": str, "crossZones": list, "tracks": list},
    check=lambda group: Side(group["side"]),
)


class RouteShieldingTool(ViaTool):
    id = "route-shielding"
    manager_type = RouteShieldingManager
    selectable = TRACK_TYPES
    store = STORE
    unknown = {"crossZones": [], "tracks": [], "extraClearance": 0}

    def _preferred_net(self, nets: list[str]) -> str:
        # If the preferred net does not exist, it stays empty instead of picking one at random.
        preferred = self.manager.options.net_name
        return preferred if preferred in nets else ""

    def _own_values(self) -> dict:
        o = self.manager.options
        return {"pitch": o.pitch_mm, "offset": o.offset_mm,
                "side": o.side.value, "crossZones": sorted(o.cross_zones),
                "tracks": list(o.tracks)}

    def _reason(self, result) -> str:
        if result.blocked:
            return "Zones of other nets are in the way. In Advanced, mark the ones the vias can cross."
        reason = main_reason(result.reasons)
        if reason is Skip.EXISTING_VIA:
            return "The route already has vias at this pitch. Use a smaller pitch to add more."
        return f"No via fits. {SKIPPED[reason]}" if reason else ""

    def _set_options(self, options: dict) -> None:
        self._set_via_values(options)
        o = self.manager.options
        o.pitch_mm = float(options["pitch"])
        o.offset_mm = float(options["offset"])
        o.side = Side(options["side"])
        o.cross_zones = frozenset(options["crossZones"])
        o.tracks = tuple(options["tracks"])

    def _review_route(self, row: dict, snapshot, vias: list, options: dict, folder: str) -> None:
        """'partial' if the group is from before what it left without vias was kept, 'unsaved' if nothing was."""
        placed = read_placed(folder).get(row["id"])
        off, bare, nets, _ = self._compare(snapshot, vias, options, placed)
        row.update(off=len(off), bare=round(bare, 1), route=", ".join(nets),
                   partial=placed is None or placed.others is None, unsaved=placed is None)
        row["marks"].update(off=mark_of(sorted(off.items())), bare=mark_of(nets, row["bare"]))

    @staticmethod
    def _compare(snapshot, vias: list, options: dict, placed: Placed | None):
        """The vias that lost their track, the new length without vias, the nets of the route and where each via belongs."""
        shielded, net = set(options["tracks"]), vias[0].net
        nets = sorted({t.net for t in snapshot.tracks if t.id in shielded}.union(placed.nets if placed else ()) - {net})
        now = places_now(placed.places, vias) if placed else {}
        by_hand = moved_by_hand(placed, now, vias) if placed else set()
        gap, pitch = mm_to_nm(options["offset"]), mm_to_nm(options["pitch"])
        off = find_off_track(snapshot, [via for via in vias if via.id not in by_hand], options["tracks"], gap)
        # A via that someone moved or deleted still counts where it was: only a change of the track leaves it bare.
        beside = [*now.values(), *(via.position for via in snapshot.vias if via.net == net)]
        bare = bare_length(tracks_of(snapshot, nets), beside, gap + vias[0].diameter // 2, pitch)
        bare -= placed.bare if placed else 0
        return off, bare if bare > options["pitch"] else 0, nets, now

    def _read_groups(self, group_ids: list[str]):
        """The board, the folder, what was kept, and the vias and options of each group that has them."""
        board = self.host.get_board()
        folder = board.get_project().path
        saved = self.store.read(folder)
        snapshot = BoardReader(board).read_copper(read_board_rules(board))
        vias = {via.id: via for via in snapshot.vias}
        members = {g.group_id: [vias[i] for i in g.via_ids if i in vias] for g in self.manager.list_groups()}
        groups = {uid: (members[uid], saved[uid]) for uid in group_ids if members.get(uid) and uid in saved}
        return snapshot, folder, read_placed(folder), groups

    @command
    def select(self, ids: list[str]) -> None:
        replace_selection(self.host.get_board(), ids)

    def _draw(self, snapshot) -> dict:
        return {**super()._draw(snapshot), "picks": draw_picks(snapshot.tracks)}

    @command
    def remember(self, group_ids: list[str], accept: bool) -> None:
        """Keeps where the vias of the groups are. With 'accept', also of those that are away from the track."""
        snapshot, folder, known, groups = self._read_groups(group_ids)
        shields = {}
        for uid, (vias, options) in groups.items():
            placed = known.get(uid)
            if placed and not (accept and None in placed.places.values()):
                continue
            off, _, nets, now = self._compare(snapshot, vias, options, placed)
            if placed:
                places = {**{via.id: via.position for via in vias if via.id in placed.places}, **now}
                shields[uid] = Placed(places, placed.nets, placed.others, placed.bare)
            else:
                shields[uid] = Placed({via.id: None if via.id in off and not accept else via.position for via in vias}, nets)
        if folder and shields:
            save_placed(folder, shields)

    @command
    def added_tracks(self, group_id: str) -> list[str]:
        """The tracks the route got since it was shielded, by id."""
        snapshot, _, known, groups = self._read_groups([group_id])
        placed = known.get(group_id)
        if group_id not in groups or placed is None or placed.others is None:
            return []
        vias, options = groups[group_id]
        _, bare, nets, _ = self._compare(snapshot, vias, options, placed)
        old = {*options["tracks"], *placed.others}
        is_complete = set(options["tracks"]) <= {t.id for t in snapshot.tracks}
        return [] if is_complete and not bare else [t.id for t in tracks_of(snapshot, nets) if t.id not in old]

    def _after_placing(self, folder: str, result) -> None:
        save_placed(folder, {result.group_id: self.manager.placed})

    def _to_store(self, options: dict, result) -> dict:
        return {**options, "tracks": result.tracks}

    def _describe(self, snapshot, result) -> dict:
        """'loose' is about the vias that are not connected yet; 'missing', the tracks of the group that are gone."""
        o = self.manager.options
        loose = None
        if result is not None and result.loose:
            own = [z for z in snapshot.zones if z.net == o.net_name and not z.is_teardrop]
            if any(not z.is_filled for z in own):
                advice = f"There are zones of {o.net_name} that are not filled. Press B in KiCad to fill them."
            else:
                advice = f"Draw zones of {o.net_name} around the track on two layers. Until then, the DRC reports them as dangling."
            loose = {"count": result.loose, "advice": advice}
        known = {t.id for t in snapshot.tracks}
        return {**super()._describe(snapshot, result), "loose": loose,
                "missing": sum(i not in known for i in o.tracks),
                "minGap": nm_to_mm(gap_minimum(snapshot, o))}
