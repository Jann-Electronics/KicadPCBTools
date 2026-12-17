"""What is on the board that the API cannot rotate well.

It comes from the board text, because the API does not show the fill patterns, nor the lock
of a zone, nor what a footprint loses when it is sent again.
"""
import re

BLOCKS = {
    "tuningPatterns": r"^\t\(generated\b",
    "tables": r"^\t\(table\b",
    "barcodes": r"^\t\(barcode\b",
    "images": r"^\t\(image\b",
    "textBoxes": r"^\t\(gr_text_box\b",
    "footprintExtras": r"^\t\t\((?:group|dimension)\b",
}
_BLOCKS = {name: re.compile(pattern, re.MULTILINE) for name, pattern in BLOCKS.items()}
_ZONE_HEADER = re.compile(r"^\t\(zone\b.*?^\t\t\(polygon\b", re.MULTILINE | re.DOTALL)
_LOST_BY_ZONES = re.compile(r"^\t\t\(locked yes\)|\(hatch_smoothing_level\s+[1-9]", re.MULTILINE)


def count_contents(board) -> dict[str, int]:
    text = board.get_as_string()
    counts = {name: len(pattern.findall(text)) for name, pattern in _BLOCKS.items()}
    counts["zones"] = sum(1 for zone in _ZONE_HEADER.findall(text) if _LOST_BY_ZONES.search(zone))
    return counts
