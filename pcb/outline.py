"""The board's edge as drawing data, in mm."""
import shapely

from .board_reader import EDGE_CUTS, footprint_items, edge_geometry
from .geometry import nm_to_mm


def read_edges(board, footprints) -> list:
    """Edge.Cuts lines of the board and of its footprints, as shapely geometries in nm."""
    shapes = [s.proto for s in board.get_shapes()] + footprint_items(footprints)["BoardGraphicShape"]
    edges = (edge_geometry(s.shape) for s in shapes if s.layer == EDGE_CUTS)
    return [e for e in edges if e is not None]


def bounds_mm(edges: list) -> tuple[float, float, float, float] | None:
    if not edges:
        return None
    return tuple(nm_to_mm(v) for v in shapely.total_bounds(edges))


def svg_path(edges: list) -> str:
    """Path data for the 'd' attribute of an SVG path."""
    parts = []
    for line in shapely.get_parts(edges):
        points = [f"{nm_to_mm(x):.3f} {nm_to_mm(y):.3f}" for x, y in line.coords]
        parts.append("M" + "L".join(points))
    return "".join(parts)
