"""What is on the board that the API cannot rotate well.

Most of it comes from the board text, because the API does not show the fill patterns, nor the
lock of a zone, nor what a footprint loses when it is sent again.
"""
import json
import re

from kipy.proto.board.board_types_pb2 import BoardTextBox

from pcb.design_rules import project_file

from .rotation import is_tilted

BLOCKS = {
    "tuningPatterns": r"^\t\(generated\b",
    "tables": r"^\t\(table\b",
    "barcodes": r"^\t{1,2}\(barcode\b",
    "points": r"^\t{1,2}\(point\b",
    "hatches": r"^\t{2,3}\(fill (?:\w+_)?hatch\)",
    "images": r"^\t\(image\b",
    "textBoxes": r"^\t\(gr_text_box\b",
    "footprintExtras": r"^\t\t\((?:group|dimension)\b",
}
_BLOCKS = {name: re.compile(pattern, re.MULTILINE) for name, pattern in BLOCKS.items()}
_ZONE_HEADER = re.compile(r"^\t\(zone\b.*?^\t\t\(polygon\b", re.MULTILINE | re.DOTALL)
_LOST_BY_ZONES = re.compile(r"^\t\t\(locked yes\)|\(hatch_smoothing_level\s+[1-9]", re.MULTILINE)


def count_contents(board, footprints, text_boxes) -> dict[str, int]:
    text = board.get_as_string()
    counts = {name: len(pattern.findall(text)) for name, pattern in _BLOCKS.items()}
    counts["zones"] = sum(1 for zone in _ZONE_HEADER.findall(text) if _LOST_BY_ZONES.search(zone))
    counts["tiltedTextBoxes"] = sum(map(is_tilted, [*text_boxes, *_inner_text_boxes(footprints)]))
    counts["exclusions"] = _count_exclusions(board.get_project())
    return counts


def _inner_text_boxes(footprints):
    for fp in footprints:
        for item in fp.definition.items:
            box = BoardTextBox()
            if item.Unpack(box):
                yield box


def _count_exclusions(project) -> int:
    """0 if the project cannot be read: it only serves to warn."""
    try:
        with open(project_file(project.path, project.name), encoding="utf-8") as file:
            return len(json.load(file)["board"]["design_settings"]["drc_exclusions"])
    except (OSError, ValueError, KeyError, TypeError):
        return 0
