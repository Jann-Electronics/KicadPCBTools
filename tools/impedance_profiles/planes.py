"""Where the routed tracks of a class have no copper on their reference plane."""
from functools import lru_cache

import shapely
from kipy.board_types import ArcTrack
from kipy.proto.board.board_types_pb2 import BoardLayer, ZoneType
from kipy.proto.common.types import PolySet
from shapely.geometry import LineString, Polygon
from shapely.geometry.base import BaseGeometry

from pcb.board_reader import polyset_area
from pcb.geometry import flatten_arc, mm_to_nm

from .tracks import tracks_of_class, xy

# A smaller hole is the clearance of a via or a pad, and it barely changes the impedance.
SMALL_HOLE_NM = mm_to_nm(3)
MIN_LENGTH_NM = mm_to_nm(0.1)


def find_uncovered(board, name: str, field: str, references: dict[str, list[str]]) -> list[dict]:
    """'references' has the planes of each layer. Returns, for each one with something to say:

    {"layer", "plane", "filled", "length" in mm, "tracks" with their ids}. Planes without zones are left out.
    """
    routed = tracks_of_class(board, name, field)
    wanted = {BoardLayer.Value(p) for layer, planes in references.items() if BoardLayer.Value(layer) in routed for p in planes}
    planes = _read_planes(board, wanted)
    found = []
    for layer, names in references.items():
        tracks = routed.get(BoardLayer.Value(layer), [])
        for plane in names:
            copper = planes.get(BoardLayer.Value(plane))
            if not tracks or copper is None:
                continue
            lengths = {} if copper.is_empty else _uncovered(tracks, copper)
            if copper.is_empty or lengths:
                found.append({"layer": layer, "plane": plane, "filled": not copper.is_empty,
                              "length": round(sum(lengths.values()) / 1e6, 2), "tracks": list(lengths)})
    return found


def _read_planes(board, layers: set[int]) -> dict[int, BaseGeometry]:
    """The copper of the zones of each layer, empty if they are not filled."""
    fills = {}
    for zone in board.get_zones() if layers else []:
        if zone.proto.type != ZoneType.ZT_COPPER or not zone.proto.copper_settings.net.name:
            continue
        for layer in layers.intersection(zone.proto.layers):
            fills.setdefault(layer, []).extend(_fill_area(f.shapes.SerializeToString()) for f in zone.proto.filled_polygons if f.layer == layer)
    return {layer: _without_small_holes(shapely.union_all(own)) for layer, own in fills.items()}


@lru_cache(maxsize=64)
def _fill_area(shapes: bytes) -> BaseGeometry:
    """Kept because it is read again on each return to the window, and a large fill takes seconds."""
    return polyset_area(PolySet.FromString(shapes))


def _without_small_holes(area: BaseGeometry) -> BaseGeometry:
    kept = [Polygon(part.exterior, [h for h in part.interiors if _size(h) > SMALL_HOLE_NM])
            for part in shapely.get_parts(area) if isinstance(part, Polygon)]
    return shapely.union_all(kept)


def _size(ring) -> float:
    x0, y0, x1, y1 = ring.bounds
    return max(x1 - x0, y1 - y0)


def _uncovered(tracks: list, copper: BaseGeometry) -> dict[str, float]:
    """Length without copper of each track that has any, in nm, by track id."""
    lines = [LineString(flatten_arc(xy(t.start), xy(t.mid), xy(t.end)) if isinstance(t, ArcTrack) else [xy(t.start), xy(t.end)])
             for t in tracks]
    shapely.prepare(copper)
    outside = [i for i, covered in enumerate(shapely.covers(copper, lines)) if not covered]
    lengths = {tracks[i].id.value: shapely.difference(lines[i], copper).length for i in outside}
    return {uid: length for uid, length in lengths.items() if length >= MIN_LENGTH_NM}
