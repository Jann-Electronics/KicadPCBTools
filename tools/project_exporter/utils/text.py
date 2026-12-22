import re

_DIGITS_RE = re.compile(r"(\d+)")
_INVALID_FILENAME_RE = re.compile(r'[<>:"/\\|?*\x00-\x1f]')


def natural_key(text: object) -> list:
    """Natural sort key: R2 before R10.

    re.split with a capture group alternates [text, number, text, ...], so at the
    same position values of the same type are always compared.
    """
    parts = _DIGITS_RE.split(str(text))
    return [int(part) if i % 2 else part.lower() for i, part in enumerate(parts)]


def format_number(value: float, decimals: int) -> str:
    """Format with fixed decimals without producing '-0.000'."""
    text = f"{value:.{decimals}f}"
    if text.startswith("-") and float(text) == 0:
        text = text[1:]
    return text


def replace_invalid(text: str) -> str:
    return _INVALID_FILENAME_RE.sub("_", text)


def sanitize_filename(name: str) -> str:
    """Replace characters that are not valid in file names (Windows is the most restrictive)."""
    return replace_invalid(name).strip().rstrip(". ")
