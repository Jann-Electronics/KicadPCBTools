"""PDFs built by the plugin: joined pages and 3D views.

pypdf and Pillow are imported when used: if they are missing, the rest of the window keeps working.
"""
from dataclasses import dataclass

from .utils.errors import ExportError

# Landscape A4 at 254 points per inch: 10 points per mm.
DPI = 254
PAGE = (2970, 2100)
MARGIN = 120
HEADER = 220
LOGO = (600, 180)
MISSING = "The '{}' package is missing. KiCad installs it when it starts: restart KiCad and try again."


@dataclass
class PageSource:
    name: str
    path: str
    index: int


def join_pages(pages: list[PageSource], target: str) -> None:
    """Joins the pages in order, with their name in the PDF outline."""
    try:
        from pypdf import PdfReader, PdfWriter
    except ImportError as e:
        raise ExportError(MISSING.format("pypdf")) from e
    writer = PdfWriter()
    readers = {path: PdfReader(path) for path in {page.path for page in pages}}
    for number, page in enumerate(pages):
        writer.append(readers[page.path], pages=(page.index, page.index + 1), import_outline=False)
        writer.add_outline_item(title=page.name, page_number=number)
    writer.write(target)


def write_views(title: str, subtitle: str, views: list[tuple[str, str]], logo: str, target: str) -> None:
    """One page per view. 'views' are pairs (name, path of the PNG with transparent background)."""
    image_module, draw_module, font_module = _pillow()
    font, small = font_module.load_default(size=72), font_module.load_default(size=40)
    mark = _open_logo(image_module, logo) if logo else None
    pages = []
    for name, path in views:
        page = image_module.new("RGB", PAGE, "white")
        draw = draw_module.Draw(page)
        draw.text((MARGIN, MARGIN), f"{title}: {name}", fill="black", font=font)
        draw.text((MARGIN, MARGIN + 90), subtitle, fill=(90, 90, 90), font=small)
        if mark:
            page.paste(mark, (PAGE[0] - MARGIN - mark.width, MARGIN), mark)
        view = _cropped(image_module, path)
        room = (PAGE[0] - 2 * MARGIN, PAGE[1] - 2 * MARGIN - HEADER)
        scale = min(room[0] / view.width, room[1] / view.height)
        view = view.resize((round(view.width * scale), round(view.height * scale)), image_module.Resampling.LANCZOS)
        top = MARGIN + HEADER + (room[1] - view.height) // 2
        page.paste(view, ((PAGE[0] - view.width) // 2, top), view)
        pages.append(page)
    pages[0].save(target, "PDF", save_all=True, append_images=pages[1:], resolution=DPI, quality=92, title=f"{title} 3D views")


def _cropped(image_module, path: str):
    with image_module.open(path) as image:
        view = image.convert("RGBA")
    box = view.getchannel("A").getbbox()
    return view.crop(box) if box else view


def _open_logo(image_module, path: str):
    try:
        with image_module.open(path) as image:
            logo = image.convert("RGBA")
    except OSError as e:
        raise ExportError(f"The logo {path} could not be read.") from e
    scale = min(LOGO[0] / logo.width, LOGO[1] / logo.height)
    return logo.resize((max(1, round(logo.width * scale)), max(1, round(logo.height * scale))),
                       image_module.Resampling.LANCZOS)


def _pillow():
    try:
        from PIL import Image, ImageDraw, ImageFont
    except ImportError as e:
        raise ExportError(MISSING.format("Pillow")) from e
    return Image, ImageDraw, ImageFont
