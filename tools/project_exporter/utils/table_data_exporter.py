"""Export of TableData to CSV, XLSX or TXT."""

import csv
import os

from tools.project_exporter.utils.errors import ExportError
from tools.project_exporter.models.table_data import TableData

OPENPYXL_MISSING = (
    "XLSX files need the 'openpyxl' package, which is not installed "
    "in the plugin's environment. "
    "KiCad installs it when it starts: restart KiCad "
    "or choose CSV or TXT."
)


def export_table(file_path: str, data: TableData, file_format: str) -> str:
    """Write data to file_path in the given format and return the path written.

    Raises ExportError with a message for the user if something fails.
    """
    _validate(data)

    writers = {"csv": _write_csv, "xlsx": _write_xlsx, "txt": _write_txt}
    file_format = file_format.lower()
    writer = writers.get(file_format)
    if writer is None:
        raise ExportError(f"Unknown output format: '{file_format}'.")

    # Check dependencies before creating folders or files
    if file_format == "xlsx":
        try:
            import openpyxl  # type: ignore  # noqa: F401
        except ImportError as e:
            raise ExportError(OPENPYXL_MISSING) from e

    try:
        directory = os.path.dirname(file_path)
        if directory:
            os.makedirs(directory, exist_ok=True)
        writer(file_path, data)
    except PermissionError as e:
        raise ExportError(
            f"Could not write {file_path}. "
            "Is it open in another program, such as Excel?"
        ) from e
    except OSError as e:
        raise ExportError(f"Could not write {file_path}: {e.strerror or e}") from e

    return file_path


def _validate(data: TableData) -> None:
    if not data.headers:
        raise ExportError("There are no columns to export.")

    expected = len(data.headers)
    for i, row in enumerate(data.components):
        if len(row) != expected:
            raise ExportError(
                f"Internal error: row {i} has {len(row)} columns and {expected} were expected."
            )


def _write_csv(file_path: str, data: TableData) -> None:
    # utf-8-sig: with a BOM, Excel detects UTF-8 and shows characters such as Ω or µ correctly
    with open(file_path, "w", newline="", encoding="utf-8-sig") as f:
        writer = csv.writer(f)
        writer.writerow(data.headers)
        writer.writerows(data.components)


def _write_txt(file_path: str, data: TableData) -> None:
    def clean(cell: object) -> str:
        # A tab or line break inside a value would break the columns or the rows
        return str(cell).replace("\t", " ").replace("\r", " ").replace("\n", " ")

    with open(file_path, "w", encoding="utf-8") as f:
        f.write("\t".join(clean(h) for h in data.headers) + "\n")
        for row in data.components:
            f.write("\t".join(clean(cell) for cell in row) + "\n")


def _write_xlsx(file_path: str, data: TableData) -> None:
    import openpyxl  # type: ignore
    from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE  # type: ignore
    from openpyxl.styles import Alignment, Font  # type: ignore

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Exported data"  # type: ignore

    for col, header in enumerate(data.headers, 1):
        cell = ws.cell(row=1, column=col, value=header)  # type: ignore
        cell.font = Font(bold=True)
        cell.alignment = Alignment(horizontal="center")

    for row_idx, row in enumerate(data.components, 2):
        for col_idx, value in enumerate(row, 1):
            cell = ws.cell(row=row_idx, column=col_idx, value=ILLEGAL_CHARACTERS_RE.sub("", str(value)))  # type: ignore
            cell.data_type = "s"  # A value that starts with = is text, not a formula.

    # Adjust column width (50 characters max)
    for column in ws.columns:  # type: ignore
        max_length = max((len(str(c.value)) for c in column if c.value is not None), default=0)
        ws.column_dimensions[column[0].column_letter].width = min(max_length + 2, 50)  # type: ignore

    wb.save(file_path)
