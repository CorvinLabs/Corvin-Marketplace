""".xlsx and .csv: export (deterministic xlsx with native formulas and charts) and import."""
from __future__ import annotations

import csv
import datetime
import hashlib
import io
import re
import zipfile
from pathlib import Path

from . import formulas as fx
from . import model

_MAX_UNPACKED = 80 * 1024 * 1024
_EPOCH = datetime.datetime(2000, 1, 1)
_NUMBER_FORMATS = {"number": "#,##0.00", "integer": "#,##0", "currency": "#,##0.00 €", "percent": "0.0 %",
                   "date": "yyyy-mm-dd", "datetime": "yyyy-mm-dd hh:mm", "time": "hh:mm"}


def _normalise(data: bytes) -> bytes:
    source = zipfile.ZipFile(io.BytesIO(data))
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as target:
        for name in source.namelist():
            info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            content = source.read(name)
            if name == "docProps/core.xml":  # openpyxl stamps the save time here
                content = re.sub(rb"(<dcterms:(?:created|modified)[^>]*>)[^<]*", rb"\g<1>2000-01-01T00:00:00Z", content)
            target.writestr(info, content)
    return out.getvalue()


def _add_chart(sheet_out, sheet: dict, chart: dict, position: int) -> None:
    from openpyxl.chart import BarChart, LineChart, PieChart, Reference

    r1, c1, r2, c2 = model.parse_area(chart["range"])
    kind = {"bar": BarChart, "line": LineChart, "pie": PieChart}[chart["type"]]
    drawn = kind()
    drawn.title = chart["title"] or None
    last = c1 + 1 if chart["type"] == "pie" else c2
    drawn.add_data(Reference(sheet_out, min_col=c1 + 1, max_col=last, min_row=r1, max_row=r2), titles_from_data=True)
    drawn.set_categories(Reference(sheet_out, min_col=c1, min_row=r1 + 1, max_row=r2))
    width = max(model.used(sheet)[1], c2)
    sheet_out.add_chart(drawn, fx.cell_name(1 + position * 16, width + 2))


def export_xlsx(workbook: dict, out: Path) -> dict:
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill

    book = Workbook()
    book.remove(book.active)
    values = model.calculate(workbook)
    for sheet in workbook["sheets"]:
        target = book.create_sheet(sheet["name"])
        for name, cell in sheet["cells"].items():
            written = target[name]
            style = cell.get("style", {})
            if "f" in cell:
                formula = fx.exportable(cell["f"])
                written.value = "=" + (formula if formula is not None else cell["f"])
                if formula is None:
                    written.data_type = "s"  # not a formula any program could read: kept as the text it is
            elif "v" in cell:
                value = cell["v"]
                if style.get("format") == "date" and isinstance(value, str):  # files of the first release
                    try:
                        value = model.serial(datetime.date.fromisoformat(value))
                    except ValueError:
                        pass
                written.value = value
                if isinstance(value, str):
                    written.data_type = "s"  # text that starts with "=" stays text
            if style.get("bold") or style.get("italic") or style.get("color"):
                written.font = Font(bold=style.get("bold"), italic=style.get("italic"),
                                    color=style["color"][1:] if style.get("color") else None)
            if style.get("fill"):
                written.fill = PatternFill("solid", fgColor=style["fill"][1:])
            if style.get("align"):
                written.alignment = Alignment(horizontal=style["align"])
            if style.get("format") in _NUMBER_FORMATS:
                written.number_format = _NUMBER_FORMATS[style["format"]]
                if style["format"] == "currency" and style.get("symbol", "€") != "€":
                    written.number_format = f'"{style["symbol"]}"#,##0.00'
        for column, width in sheet["widths"].items():
            target.column_dimensions[column].width = width / 7
        if sheet["freeze"]:
            target.freeze_panes = f"A{sheet['freeze'] + 1}"
        for position, chart in enumerate(sheet["charts"]):
            _add_chart(target, sheet, chart, position)
    book.properties.title, book.properties.creator = workbook["title"], ""
    book.properties.created = book.properties.modified = _EPOCH
    buffer = io.BytesIO()
    book.save(buffer)
    data = _normalise(buffer.getvalue())
    out.write_bytes(data)
    del values
    return {"sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data), "sheets": len(workbook["sheets"])}


def export_csv(workbook: dict, out: Path, sheet_id: str | None = None) -> dict:
    """The computed values of one sheet, UTF-8 with BOM (Excel reads it), comma separated."""
    sheet = model.find_sheet(workbook, sheet_id)
    values = model.calculate(workbook)[sheet["sheet_id"]]
    rows, columns = model.used(sheet)
    buffer = io.StringIO()
    writer = csv.writer(buffer, lineterminator="\r\n")
    for row in range(1, rows + 1):
        line = []
        for column in range(1, columns + 1):
            value = values.get(fx.cell_name(row, column))
            if value is None:
                line.append("")
            elif isinstance(value, bool):
                line.append("TRUE" if value else "FALSE")
            elif isinstance(value, (int, float)):
                shown = sheet["cells"].get(fx.cell_name(row, column), {}).get("style", {})
                line.append(model.display(value, shown) if shown.get("format") in ("date", "datetime", "time")
                            else model.plain_number(value))
            else:
                # A text that starts like a formula would run when the file is opened in a spreadsheet.
                text = str(value)
                line.append("'" + text if text.startswith(("=", "+", "-", "@", "\t", "\r")) else text)
        writer.writerow(line)
    data = ("﻿" + buffer.getvalue()).encode("utf-8")
    out.write_bytes(data)
    return {"sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data), "sheets": 1}


def _decode(data: bytes) -> str:
    for encoding in ("utf-8-sig", "utf-16"):
        if encoding == "utf-16" and data[:2] not in (b"\xff\xfe", b"\xfe\xff"):
            continue
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            continue
    return data.decode("cp1252", errors="replace")


_GROUPED = re.compile(r"-?\d{1,3}(\.\d{3})+")


def read_csv(source: Path) -> tuple[list[list[str]], list[str]]:
    """Rows of a CSV/TSV file and what was changed. Semicolon files are read the German way: 1.234,50."""
    text = _decode(source.read_bytes()).replace("\x00", "")
    first = text[:4000]
    delimiter = max((";", ",", "\t", "|"), key=lambda d: (first.split("\n")[0].count(d), d == ","))
    try:
        rows = list(csv.reader(io.StringIO(text, newline=""), delimiter=delimiter))
    except csv.Error:
        raise model.WorkbookError("this CSV file cannot be read") from None
    while rows and not any(c.strip() for c in rows[-1]):
        rows.pop()
    if len(rows) > model.MAX_ROWS or any(len(r) > model.MAX_COLS for r in rows) \
            or sum(len(r) for r in rows) > model.MAX_CELLS:
        raise model.WorkbookError("the file has more rows, columns or cells than a sheet can hold")
    report: set[str] = set()
    values = [v.strip() for row in rows for v in row] if delimiter == ";" else []
    comma = any(re.fullmatch(r"-?(\d{1,3}(\.\d{3})+|\d+),\d+", v) for v in values)
    dotted = [v for v in values if re.fullmatch(r"-?\d+(\.\d+)+", v)]
    # 1.234 is a thousand and more when the file writes decimals with a comma, or never uses the dot otherwise
    grouped = bool(dotted) and (comma or all(_GROUPED.fullmatch(v) for v in dotted))
    if grouped and not comma:
        report.add("dots read as thousands separators (1.234 = 1234)")
    out = []
    for row in rows:
        line = []
        for value in row:
            value = "".join(c for c in value if c in "\n\t" or ord(c) >= 32)
            if len(value) > model.MAX_TEXT:
                value = value[:model.MAX_TEXT]
                report.add(f"text beyond {model.MAX_TEXT} characters in a cell")
            number = value.strip()
            if comma and re.fullmatch(r"-?(\d{1,3}(\.\d{3})+|\d+),\d+", number):
                value = number.replace(".", "").replace(",", ".")
            elif grouped and _GROUPED.fullmatch(number):
                value = number.replace(".", "")
            # A file is data: nothing in it may become a formula, and a leading apostrophe stays.
            line.append("'" + value if value.startswith(("=", "'")) else value)
        out.append(line)
    return out, sorted(report)


def import_csv(source: Path, title: str) -> tuple[dict, list[str]]:
    workbook = model.new_workbook(title[:model.MAX_TITLE] or "Imported table")
    rows, report = read_csv(source)
    if rows:
        model._rows(workbook["sheets"][0], "A1", rows, "user", model._Guard("user", False))
        workbook["sheets"][0]["freeze"] = 1
    return workbook, report


def _number_style(pattern: str) -> dict:
    """The nearest format of ours for an Excel number format."""
    symbol = next((s for s in re.findall(r"\[\$([^\]-]*)", pattern) if s), "")
    plain = re.sub(r"\[[^\]]*\]", "", pattern).split(";")[0]
    literal = re.sub(r'"[^"]*"|\\.', "", plain).lower()
    symbol = next((s for s in model.SYMBOLS if s in symbol or s in plain), "")
    if "%" in literal:
        return {"format": "percent"}
    if symbol:
        return {"format": "currency", **({} if symbol == "€" else {"symbol": symbol})}
    day, clock = bool(re.search(r"[yd]", literal)), "h" in literal
    if day or clock:
        return {"format": "datetime" if day and clock else "date" if day else "time"}
    if "0.0" in literal:
        return {"format": "number"}
    return {"format": "integer"} if "#,##0" in literal else {}


def import_xlsx(source: Path, title: str) -> tuple[dict, list[str]]:
    """Values, formulas, basic styles, column widths and frozen rows. Reports what was left out."""
    try:
        with zipfile.ZipFile(source) as archive:
            if sum(i.file_size for i in archive.infolist()) > _MAX_UNPACKED:
                raise model.WorkbookError("the file unpacks to more than 200 MB")
            names = archive.namelist()
            cells = 0
            for name in names:  # counted before anything is built in memory
                if name.startswith("xl/worksheets/") and name.endswith(".xml"):
                    with archive.open(name) as part:
                        rest = b""
                        while chunk := part.read(1 << 20):
                            cells += len(re.findall(rb"<c[ >]", rest + chunk))
                            rest = chunk[-2:]
            if cells > 4 * model.MAX_CELLS:
                raise model.WorkbookError(f"the file holds more than {model.MAX_CELLS} cells")
    except (zipfile.BadZipFile, OSError):
        raise model.WorkbookError("this is not an Excel file") from None
    from openpyxl import load_workbook
    from openpyxl.utils import get_column_letter

    try:
        book = load_workbook(source, data_only=False, keep_links=False)
    except Exception:  # noqa: BLE001 - openpyxl raises many types for a broken file
        raise model.WorkbookError("this is not an Excel file") from None
    left_out: set[str] = set()
    for marker, label in (("xl/charts/", "charts"), ("xl/pivotTables/", "pivot tables"), ("xl/vbaProject", "macros"),
                          ("xl/media/", "pictures"), ("xl/comments", "comments")):
        if any(n.startswith(marker) for n in names):
            left_out.add(label)
    if len(getattr(book, "defined_names", {}) or {}):
        left_out.add("defined names")
    workbook = model.new_workbook(title[:model.MAX_TITLE] or "Imported workbook")
    workbook["sheets"] = []
    total = 0
    for source_sheet in book.worksheets[:model.MAX_SHEETS]:
        name = re.sub(r"[\[\]:*?/\\]", " ", source_sheet.title).strip()[:31] or "Sheet"
        while any(s["name"].lower() == name.lower() for s in workbook["sheets"]):
            name = name[:28] + "_2"
        sheet = model.new_sheet(name)
        if (source_sheet.max_row or 0) > model.MAX_ROWS or (source_sheet.max_column or 0) > model.MAX_COLS:
            left_out.add(f"rows beyond {model.MAX_ROWS} and columns beyond {model.MAX_COLS}")
        # the cells that exist, not the rectangle around them: one cell far away must not create two million
        for row in [[c for (r, k), c in sorted(source_sheet._cells.items()) if r <= model.MAX_ROWS and k <= model.MAX_COLS]]:
            for item in row:
                value = item.value
                style: dict = {}
                if item.has_style:
                    if item.font.bold:
                        style["bold"] = True
                    if item.font.italic:
                        style["italic"] = True
                    for key, colour in (("color", item.font.color),
                                        ("fill", item.fill.fgColor if item.fill.fill_type == "solid" else None)):
                        rgb = getattr(colour, "rgb", None) if colour is not None else None
                        if isinstance(rgb, str) and re.fullmatch(r"[0-9A-Fa-f]{8}", rgb) \
                                and not (key == "color" and rgb[2:] == "000000"):
                            style[key] = "#" + rgb[2:].lower()
                        elif colour is not None and getattr(colour, "type", "") == "theme" and \
                                not (key == "color" and colour.theme in (0, 1)):
                            left_out.add("theme colours")
                    if item.alignment.horizontal in model.ALIGNS:
                        style["align"] = item.alignment.horizontal
                    style.update(_number_style(item.number_format or ""))
                entry: dict = {}
                if isinstance(value, str) and value.startswith("=") and item.data_type == "f":
                    entry["f"] = fx.normal(value[1:][:model.MAX_TEXT])
                elif isinstance(value, (bool, int, float)):
                    entry["v"] = value
                elif isinstance(value, (datetime.datetime, datetime.date)):
                    entry["v"] = model.serial(value)
                    style["format"] = "datetime" if isinstance(entry["v"], float) else "date"
                elif isinstance(value, (datetime.time, datetime.timedelta)):
                    seconds = value.total_seconds() if isinstance(value, datetime.timedelta) else \
                        value.hour * 3600 + value.minute * 60 + value.second
                    entry["v"] = seconds / 86400
                    style["format"] = "time"
                elif isinstance(value, str) and value:
                    entry["v"] = "".join(c for c in value if c in "\n\t" or ord(c) >= 32)[:model.MAX_TEXT]
                    if len(value) > model.MAX_TEXT:
                        left_out.add(f"text beyond {model.MAX_TEXT} characters in a cell")
                elif value is not None:
                    left_out.add("array formulas and other special cells")
                if not entry and not style.get("fill"):
                    continue
                total += 1
                if total > model.MAX_CELLS:
                    raise model.WorkbookError(f"the file holds more than {model.MAX_CELLS} cells")
                if style:
                    entry["style"] = style
                entry["by"] = "user"
                sheet["cells"][fx.cell_name(item.row, item.column)] = entry
        for key, dimension in source_sheet.column_dimensions.items():
            if dimension.width and re.fullmatch(r"[A-Z]{1,3}", key) and fx.column_index(key) <= model.MAX_COLS:
                sheet["widths"][get_column_letter(fx.column_index(key))] = max(30, min(600, round(dimension.width * 7)))
        frozen = re.fullmatch(r"A([2-4])", str(source_sheet.freeze_panes or ""))
        if frozen:
            sheet["freeze"] = int(frozen[1]) - 1
        if source_sheet.merged_cells.ranges:
            left_out.add("merged cells")
        if source_sheet.conditional_formatting:
            left_out.add("conditional formatting")
        workbook["sheets"].append(sheet)
    if len(book.worksheets) > model.MAX_SHEETS:
        left_out.add(f"sheets beyond {model.MAX_SHEETS}")
    if not workbook["sheets"]:
        workbook["sheets"].append(model.new_sheet("Sheet1"))
    return workbook, sorted(left_out)
