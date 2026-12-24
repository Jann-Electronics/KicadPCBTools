"""Reads the open board over KiCad's IPC API into a BoardSnapshot.

Most work is done on the protobuf messages: some kipy wrappers drop data the
plugin needs (get_pad_shapes_as_polygons skips pads without a shape, so its
list no longer matches the pads it was given).
"""
from functools import lru_cache

import shapely
from shapely.geometry import LineString, MultiLineString, Polygon
from shapely.geometry.base import BaseGeometry

from kipy.proto.board import board_commands_pb2, board_types_pb2
from kipy.proto.board.board_types_pb2 import BoardLayer, PadType, ZoneType
from kipy.proto.common.commands import base_commands_pb2
from kipy.proto.common.types import KiCadObjectType, PolySet
from kipy.proto.common.types.base_types_pb2 import GraphicFillType, LockedState

from .footprints import read_footprints, read_groups
from .geometry import XY, areas_only, circle_points, cubic_bezier_points, flatten_arc, make_polygon, thick_path
from .snapshot import BoardSnapshot, GroupData, PadData, TrackData, ViaData, ZoneData
from .types import DesignRules


FIRST_COPPER = BoardLayer.BL_F_Cu
LAST_COPPER = BoardLayer.BL_B_Cu
EDGE_CUTS = BoardLayer.BL_Edge_Cuts
TRACK_TYPES = (KiCadObjectType.KOT_PCB_TRACE, KiCadObjectType.KOT_PCB_ARC)
ZONE_TYPES = (KiCadObjectType.KOT_PCB_ZONE,)
# Smaller fills are not kept: a board can have hundreds of teardrops, and they would push out the large ones.
_KEPT_FILL_BYTES = 4096


def is_copper(layer: int) -> bool:
    # The enum lists F.Cu, In1.Cu ... In30.Cu, B.Cu in stack order.
    return FIRST_COPPER <= layer <= LAST_COPPER


def _xy(v) -> XY:
    return v.x_nm, v.y_nm


def _distance(d) -> int:
    return d.value_nm


# --- protobuf geometry -> shapely ----------------------------------------------

def polyline_points(polyline) -> list[XY]:
    """Points of a PolyLine, with its arcs turned into chords."""
    points: list[XY] = []
    for node in polyline.nodes:
        if node.HasField("arc"):
            arc = node.arc
            chunk = flatten_arc(_xy(arc.start), _xy(arc.mid), _xy(arc.end))
        else:
            chunk = [_xy(node.point)]
        for p in chunk:
            if not points or points[-1] != p:
                points.append(p)
    if len(points) > 1 and points[0] == points[-1]:
        points.pop()
    return points


def polyset_area(polyset) -> BaseGeometry:
    parts = [
        make_polygon(polyline_points(p.outline), [polyline_points(h) for h in p.holes])
        for p in polyset.polygons
    ]
    parts = [p for p in parts if not p.is_empty]
    if not parts:
        return Polygon()
    return parts[0] if len(parts) == 1 else areas_only(shapely.union_all(parts))


def fill_area(shapes: bytes) -> BaseGeometry:
    """A PolySet as bytes. Kept for what is read again on each return to the window: a large fill takes seconds."""
    return _kept_area(shapes) if len(shapes) >= _KEPT_FILL_BYTES else _read_area(shapes)


def _read_area(shapes: bytes) -> BaseGeometry:
    return polyset_area(PolySet.FromString(shapes))


_kept_area = lru_cache(maxsize=64)(_read_area)


def polyset_rings(polyset) -> list[list[XY]]:
    rings = []
    for p in polyset.polygons:
        rings.append(polyline_points(p.outline))
        rings.extend(polyline_points(h) for h in p.holes)
    return [r for r in rings if len(r) >= 2]


def _closed(points: list[XY]) -> list[XY]:
    return points + points[:1]


def shape_paths(shape) -> tuple[list[list[XY]], BaseGeometry | None]:
    """Centre lines of a GraphicShape, and the area it covers when filled."""
    kind = shape.WhichOneof("geometry")
    filled = shape.attributes.fill.fill_type == GraphicFillType.GFT_FILLED
    if kind == "segment":
        return [[_xy(shape.segment.start), _xy(shape.segment.end)]], None
    if kind == "arc":
        a = shape.arc
        return [flatten_arc(_xy(a.start), _xy(a.mid), _xy(a.end))], None
    if kind == "circle":
        cx, cy = _xy(shape.circle.center)
        rx, ry = _xy(shape.circle.radius_point)
        ring = circle_points(cx, cy, ((rx - cx) ** 2 + (ry - cy) ** 2) ** 0.5)
        return [_closed(ring)], (Polygon(ring) if filled else None)
    if kind == "rectangle":
        (x0, y0), (x1, y1) = _xy(shape.rectangle.top_left), _xy(shape.rectangle.bottom_right)
        ring = [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]
        return [_closed(ring)], (Polygon(ring) if filled else None)
    if kind == "polygon":
        rings = [_closed(r) for r in polyset_rings(shape.polygon)]
        return rings, (polyset_area(shape.polygon) if filled else None)
    if kind == "bezier":
        b = shape.bezier
        return [cubic_bezier_points(_xy(b.start), _xy(b.control1), _xy(b.control2), _xy(b.end))], None
    return [], None


def edge_geometry(shape) -> BaseGeometry | None:
    """Edge.Cuts lines; their width is only drawn, so it is ignored."""
    paths, _ = shape_paths(shape)
    lines = [LineString(p) for p in paths if len(p) >= 2]
    if not lines:
        return None
    return lines[0] if len(lines) == 1 else MultiLineString(lines)


def copper_geometry(shape) -> BaseGeometry | None:
    paths, area = shape_paths(shape)
    width = _distance(shape.attributes.stroke.width)
    parts = [thick_path(p, width) for p in paths if p]
    if area is not None:
        parts.append(area)
    if not parts:
        return None
    return shapely.union_all(parts)


_FOOTPRINT_ITEM_TYPES = {
    "Zone": board_types_pb2.Zone,
    "BoardGraphicShape": board_types_pb2.BoardGraphicShape,
    "BoardText": board_types_pb2.BoardText,
    "BoardTextBox": board_types_pb2.BoardTextBox,
}


def footprint_items(footprints) -> dict[str, list]:
    """Footprint children the plugin needs, by message name.

    Unpacked here instead of through kipy's unwrap, which asserts on any item
    type it does not know.
    """
    out: dict[str, list] = {name: [] for name in _FOOTPRINT_ITEM_TYPES}
    for fp in footprints:
        for any_item in fp.definition.items:
            name = any_item.type_url.rsplit(".", 1)[-1]
            cls = _FOOTPRINT_ITEM_TYPES.get(name)
            if cls is not None:
                message = cls()
                any_item.Unpack(message)
                out[name].append(message)
    return out


# --- reader --------------------------------------------------------------------

def pad_shapes(board, pad_ids: list, layer: int) -> dict[str, BaseGeometry]:
    """Exact shape of some pads on a layer, keyed by pad id."""
    if not pad_ids:
        return {}
    cmd = board_commands_pb2.GetPadShapeAsPolygon()
    cmd.board.CopyFrom(board.document)
    cmd.layer = layer
    cmd.pads.extend(pad_ids)
    response = board.client.send(cmd, board_commands_pb2.PadShapeAsPolygonResponse)
    areas = {
        pad_id.value: make_polygon(polyline_points(polygon.outline), [polyline_points(h) for h in polygon.holes])
        for pad_id, polygon in zip(response.pads, response.polygons)
    }
    return {pad_id: area for pad_id, area in areas.items() if not area.is_empty}


PAD_KINDS = {
    PadType.PT_PTH: "Through-hole", PadType.PT_SMD: "SMD", PadType.PT_EDGE_CONNECTOR: "Edge connector", PadType.PT_NPTH: "NPTH, mechanical",
}


class BoardReader:

    def __init__(self, board):
        self.board = board
        self._net_clearance: dict[str, int] = {}
        self._net_classes: dict[str, list[str]] = {}
        self._pair_gap: dict[str, int] = {}
        self.unknown_selection: set[str] = set()  # Selected, but not in the snapshot.

    def read(self, rules: DesignRules) -> BoardSnapshot:
        board = self.board
        nets = list(board.get_nets())
        snapshot = BoardSnapshot(rules=rules, net_names=sorted(n.name for n in nets if n.name))
        self._net_clearance = self._read_net_clearances(nets)
        snapshot.net_clearance = dict(self._net_clearance)
        snapshot.net_classes = self._net_classes
        snapshot.pair_gap = self._pair_gap
        snapshot.copper_layers = sorted(layer for layer in board.get_enabled_layers() if is_copper(layer))

        footprints = read_footprints(board)
        snapshot.references = {fp.id.value: fp.reference_field.text.text.text for fp in footprints}
        fp_items = footprint_items(footprints)
        for zone in [z.proto for z in board.get_zones()] + fp_items["Zone"]:
            if zone.type == ZoneType.ZT_RULE_AREA:
                self._add_keepout(snapshot, zone)
            else:
                self._add_zone(snapshot, zone)

        self._add_pads(snapshot, board.get_pads(), footprints)
        self._add_tracks(snapshot, board.get_tracks())
        self._add_vias(snapshot, board.get_vias())

        shapes = [s.proto for s in board.get_shapes()] + fp_items["BoardGraphicShape"]
        texts = [t.proto for t in board.get_text()] + fp_items["BoardText"] + fp_items["BoardTextBox"]
        self._add_shapes(snapshot, shapes)
        self._add_texts(snapshot, texts)

        snapshot.groups = [
            GroupData(g.id.value, g.name, [i.value for i in g.items])
            for g in read_groups(board)
        ]
        self.read_selection(snapshot)
        return snapshot

    def read_copper(self, rules: DesignRules) -> BoardSnapshot:
        """Only the zones, the tracks, the vias and the groups: what tells if the vias still connect something."""
        board = self.board
        snapshot = BoardSnapshot(rules=rules)
        zones = [z.proto for z in board.get_zones()] + footprint_items(read_footprints(board))["Zone"]
        for zone in zones:
            if zone.type != ZoneType.ZT_RULE_AREA:
                self._add_zone(snapshot, zone)
        self._add_tracks(snapshot, board.get_tracks())
        self._add_vias(snapshot, board.get_vias())
        return snapshot

    def read_selection(self, snapshot: BoardSnapshot) -> None:
        """Marks the tracks and zones selected now."""
        selected = {item.id.value for item in self.board.get_selection(TRACK_TYPES + ZONE_TYPES)}
        items = snapshot.tracks + snapshot.zones
        for item in items:
            item.selected = item.id in selected
        self.unknown_selection = selected - {item.id for item in items}

    def _read_net_clearances(self, nets) -> dict[str, int]:
        named = [n for n in nets if n.name]
        if not named:
            return {}
        classes = self.board.get_netclass_for_nets(named)
        self._net_classes = {name: nc.constituents or [nc.name] for name, nc in classes.items()}
        self._pair_gap = {name: nc.diff_pair_gap or 0 for name, nc in classes.items()}
        return {name: (nc.clearance or 0) for name, nc in classes.items()}

    def _clearance_of_net(self, net_name: str) -> int:
        return self._net_clearance.get(net_name, 0)

    @staticmethod
    def _add_keepout(snapshot: BoardSnapshot, zone) -> None:
        """Only rule areas that forbid vias or tracks matter."""
        rules, layers = zone.rule_area_settings, [layer for layer in zone.layers if is_copper(layer)]
        if not layers or not (rules.keepout_vias or rules.keepout_tracks):
            return
        area = polyset_area(zone.outline)
        if area.is_empty:
            return
        if rules.keepout_vias:
            snapshot.via_keepouts.append(area)
        if rules.keepout_tracks:
            snapshot.track_keepouts.append((area, layers))

    def _add_zone(self, snapshot: BoardSnapshot, zone) -> None:
        layers = sorted(layer for layer in zone.layers if is_copper(layer))
        if not layers or zone.type not in (ZoneType.ZT_COPPER, ZoneType.ZT_TEARDROP):
            return
        settings = zone.copper_settings
        net = settings.net.name
        local = _distance(settings.clearance) if settings.HasField("clearance") else 0
        snapshot.zones.append(ZoneData(
            id=zone.id.value,
            net=net,
            layers=layers,
            outline=polyset_area(zone.outline),
            fills={e.layer: fill_area(e.shapes.SerializeToString()) for e in zone.filled_polygons if is_copper(e.layer)},
            clearance=max(local, self._clearance_of_net(net)),
            thermal_gap=_distance(settings.connection.thermal_spokes.gap),
            name=zone.name,
            is_teardrop=zone.type == ZoneType.ZT_TEARDROP,
        ))

    def _add_pads(self, snapshot: BoardSnapshot, pads, footprints) -> None:
        pads = list(pads)
        fp_clearance = {}
        for fp in footprints:
            overrides = fp.overrides
            if overrides.HasField("copper_clearance"):
                fp_clearance[fp.id.value] = _distance(overrides.copper_clearance)

        shapes = self._pad_copper(pads)
        for pad in pads:
            proto = pad.proto
            copper = shapes.get(proto.id.value)
            drill = proto.pad_stack.drill.diameter
            hole_radius = max(drill.x_nm, drill.y_nm) // 2
            if copper is None and hole_radius <= 0:
                continue
            if proto.HasField("copper_clearance_override"):
                clearance = _distance(proto.copper_clearance_override)
            elif proto.parent.value in fp_clearance:
                clearance = fp_clearance[proto.parent.value]
            else:
                clearance = self._clearance_of_net(proto.net.name)
            snapshot.pads.append(PadData(
                copper=copper if copper is not None else Polygon(),
                position=_xy(proto.position),
                hole_radius=hole_radius,
                clearance=clearance,
                net=proto.net.name,
                layers=[layer for layer in proto.pad_stack.layers if is_copper(layer)],
                id=proto.id.value,
                owner=proto.parent.value,
                number=proto.number,
                kind=PAD_KINDS.get(proto.type, ""),
            ))

    def _pad_copper(self, pads) -> dict[str, BaseGeometry]:
        """Pad copper merged over every copper layer, keyed by pad id."""
        by_layer: dict[int, list] = {}
        for pad in pads:
            for layer in pad.proto.pad_stack.layers:
                if is_copper(layer):
                    by_layer.setdefault(layer, []).append(pad.proto.id)
        parts: dict[str, list] = {}
        for layer, ids in by_layer.items():
            for pad_id, area in pad_shapes(self.board, ids, layer).items():
                parts.setdefault(pad_id, []).append(area)
        return {k: (v[0] if len(v) == 1 else shapely.union_all(v)) for k, v in parts.items()}

    def _add_tracks(self, snapshot: BoardSnapshot, tracks) -> None:
        for track in tracks:
            proto = track.proto
            mid = _xy(proto.mid) if proto.DESCRIPTOR.name == "Arc" else None
            snapshot.tracks.append(TrackData(
                start=_xy(proto.start),
                end=_xy(proto.end),
                width=_distance(proto.width),
                clearance=self._clearance_of_net(proto.net.name),
                net=proto.net.name,
                mid=mid,
                id=proto.id.value,
                layer=proto.layer,
                locked=proto.locked == LockedState.LS_LOCKED,
            ))

    def _add_vias(self, snapshot: BoardSnapshot, vias) -> None:
        for via in vias:
            proto = via.proto
            stack = proto.pad_stack
            diameter = max((max(l.size.x_nm, l.size.y_nm) for l in stack.copper_layers), default=0)
            snapshot.vias.append(ViaData(
                id=proto.id.value,
                position=_xy(proto.position),
                diameter=diameter,
                drill=stack.drill.diameter.x_nm,
                net=proto.net.name,
                clearance=self._clearance_of_net(proto.net.name),
                locked=proto.locked == LockedState.LS_LOCKED,
            ))

    def _add_shapes(self, snapshot: BoardSnapshot, shapes) -> None:
        for shape in shapes:
            if shape.layer == EDGE_CUTS:
                geometry = edge_geometry(shape.shape)
                if geometry is not None:
                    snapshot.edges.append(geometry)
            elif is_copper(shape.layer):
                geometry = copper_geometry(shape.shape)
                if geometry is not None and not geometry.is_empty:
                    snapshot.copper_graphics.append(geometry)
                    snapshot.graphic_layers.append(shape.layer)

    def _add_texts(self, snapshot: BoardSnapshot, texts) -> None:
        copper = [t for t in texts if is_copper(t.layer)]
        if not copper:
            return
        cmd = base_commands_pb2.GetTextAsShapes()
        for t in copper:
            inner = base_commands_pb2.TextOrTextBox()
            if t.DESCRIPTOR.name == "BoardText":
                inner.text.CopyFrom(t.text)
            else:
                inner.textbox.CopyFrom(t.textbox)
            cmd.text.append(inner)
        reply = self.board.client.send(cmd, base_commands_pb2.GetTextAsShapesResponse)
        for text, entry in zip(copper, reply.text_with_shapes):
            parts = [g for g in (copper_geometry(s) for s in entry.shapes.shapes) if g is not None]
            if parts:
                snapshot.copper_graphics.append(shapely.union_all(parts))
                snapshot.graphic_layers.append(text.layer)
