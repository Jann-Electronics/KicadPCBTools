"""The tracks as the preview needs them to be selected."""
from pcb.geometry import nm_to_mm
from pcb.scene import track_line
from pcb.snapshot import TrackData


def draw_picks(tracks: list[TrackData]) -> list[dict]:
    """'route' is the same number in the tracks of a net that join at their ends, on any layer."""
    parents = {}

    def root(end):
        parents.setdefault(end, end)
        while parents[end] != end:
            parents[end] = parents[parents[end]]
            end = parents[end]
        return end

    for t in tracks:
        parents[root((t.net, t.start))] = root((t.net, t.end))
    numbers = {}
    return [{
        "id": t.id,
        "route": numbers.setdefault(root((t.net, t.start)), len(numbers)),
        "width": nm_to_mm(t.width),
        "points": [[round(nm_to_mm(x), 3), round(nm_to_mm(y), 3)] for x, y in track_line(t).coords],
    } for t in tracks]
