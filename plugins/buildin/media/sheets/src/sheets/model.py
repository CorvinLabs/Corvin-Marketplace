"""The workbook model: a versioned JSON workbook that the person and the agent edit through ops (NOTE-0040)."""
from __future__ import annotations

import contextlib
import copy
import datetime
import decimal
import json
import math
import os
import re
import shutil
import tempfile
import time
import uuid
from pathlib import Path
from typing import Any, Callable, Iterator

from . import formulas as fx

MAX_SHEETS, MAX_ROWS, MAX_COLS, MAX_CELLS = 20, 10_000, 200, 50_000
MAX_TEXT, MAX_TITLE, MAX_HISTORY, MAX_CHARTS = 5_000, 200, 50, 20
ACTORS = ("user", "agent")
FORMATS = ("general", "number", "integer", "currency", "percent", "date", "datetime", "time")
SYMBOLS = ("€", "$", "£")
ALIGNS = ("left", "center", "right")
CHARTS = ("bar", "line", "pie")
_STYLE = {"bold": bool, "italic": bool, "color": str, "fill": str, "align": str, "format": str, "symbol": str}
_COLOUR = re.compile(r"#[0-9a-fA-F]{6}")
_SHEET_NAME = re.compile(r"[^\[\]:*?/\\\x00-\x1f\x7f]{1,31}")
_EPOCH = datetime.datetime(1899, 12, 30)
_NUMBER = re.compile(r"-?(?:0|[1-9]\d*)(?:\.\d+)?|-?\.\d+")


class WorkbookError(ValueError):
    """An op or a workbook breaks a rule; the message names the field."""


def new_id() -> str:
    return uuid.uuid4().hex[:8]


def new_sheet(name: str) -> dict:
    return {"sheet_id": new_id(), "name": name, "cells": {}, "widths": {}, "freeze": 0, "charts": []}


def new_workbook(title: str) -> dict:
    return {"wb_id": uuid.uuid4().hex[:12], "title": _text(title, "title", MAX_TITLE), "version": 0,
            "sheets": [new_sheet("Sheet1")]}


def load(path: Path) -> dict:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise WorkbookError("no such workbook") from None
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise WorkbookError("this is not a workbook file") from None


def _replace(tmp: str | Path, path: Path) -> None:
    """``os.replace``, repeated for a moment: on Windows it fails while another thread reads the file."""
    for attempt in range(40):
        try:
            os.replace(tmp, path)
            return
        except PermissionError:
            if attempt == 39:
                raise
            time.sleep(0.025)


def save(path: Path, workbook: dict) -> None:
    fd, tmp = tempfile.mkstemp(dir=path.parent, suffix=".tmp")
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump(workbook, fh, ensure_ascii=False, separators=(",", ":"))
    _replace(tmp, path)


@contextlib.contextmanager
def locked(path: Path) -> Iterator[None]:
    with open(f"{path}.lock", "a+") as fh:
        if os.name == "nt":
            import msvcrt

            fh.seek(0)
            msvcrt.locking(fh.fileno(), msvcrt.LK_LOCK, 1)
            try:
                yield
            finally:
                fh.seek(0)
                msvcrt.locking(fh.fileno(), msvcrt.LK_UNLCK, 1)
        else:
            import fcntl

            fcntl.flock(fh, fcntl.LOCK_EX)
            yield


# ── values ───────────────────────────────────────────────────────────────────

def _text(value: Any, field: str, limit: int = MAX_TEXT) -> str:
    if not isinstance(value, str) or len(value) > limit:
        raise WorkbookError(f"{field} must be text of at most {limit} characters")
    if any((ord(c) < 32 and c not in "\n\t") or 0xD800 <= ord(c) <= 0xDFFF or ord(c) in (0xFFFE, 0xFFFF)
           for c in value):
        raise WorkbookError(f"{field} contains a control character")
    return value


def serial(moment: datetime.date | datetime.datetime) -> int | float:
    """Days since 1899-12-30, the way spreadsheets count dates; a time of day is the fraction."""
    if not isinstance(moment, datetime.datetime):
        moment = datetime.datetime(moment.year, moment.month, moment.day)
    delta = moment.replace(tzinfo=None) - _EPOCH
    seconds = delta.seconds + delta.microseconds / 1e6
    return delta.days + seconds / 86400 if seconds else delta.days


def moment(value: float) -> datetime.datetime | None:
    try:
        return _EPOCH + datetime.timedelta(seconds=round(value * 86400))
    except (OverflowError, ValueError):
        return None


def parse_input(raw: Any) -> dict | None:
    """What a typed entry means: a formula, a number, a truth value, a date, or text. None: an empty cell."""
    if raw is None or raw == "":
        return None
    if isinstance(raw, bool):
        return {"v": raw}
    if isinstance(raw, (int, float)):
        if abs(raw) > 1e307 or raw != raw:
            raise WorkbookError("value must be a finite number")
        return {"v": raw}
    text = _text(raw, "value")
    if text.startswith("=") and len(text) > 1:
        formula = fx.normal(text[1:])
        is_date = re.fullmatch(r"\s*TODAY\(\s*\)\s*(?:[-+]\s*\d+\s*)?", formula, re.IGNORECASE)
        return {"f": formula, **({"style": {"format": "date"}} if is_date else {})}
    if text.startswith("'"):
        return {"v": text[1:]}
    stripped = text.strip()
    if _NUMBER.fullmatch(stripped):
        number = float(stripped)
        if math.isfinite(number):
            return {"v": int(number) if "." not in stripped and abs(number) < 2 ** 53 else number}
    if stripped.upper() in ("TRUE", "FALSE"):
        return {"v": stripped.upper() == "TRUE"}
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", stripped):
        try:
            return {"v": serial(datetime.date.fromisoformat(stripped)), "style": {"format": "date"}}
        except ValueError:
            pass
    return {"v": text}


def parse_area(area: Any) -> tuple[int, int, int, int]:
    """``A1`` or ``A1:C5`` -> (row1, col1, row2, col2)."""
    if not isinstance(area, str):
        raise WorkbookError("range must be like A1:C5")
    ends = area.upper().replace("$", "").split(":")
    if len(ends) == 2 and all(e.isalpha() and e.isascii() and len(e) <= 3 for e in ends):
        ends = [f"{ends[0]}1", f"{ends[1]}{MAX_ROWS}"]
    elif len(ends) == 2 and all(e.isdigit() and e.isascii() and len(e) <= 7 for e in ends):
        ends = [f"A{ends[0]}", f"{fx.column_name(MAX_COLS)}{ends[1]}"]
    try:
        points = [fx.split_ref(e) for e in ends]
    except ValueError:
        raise WorkbookError(f"not a range: {area[:40]}") from None
    if len(points) > 2:
        raise WorkbookError(f"not a range: {area[:40]}")
    (r1, c1), (r2, c2) = points[0], points[-1]
    r1, r2, c1, c2 = min(r1, r2), max(r1, r2), min(c1, c2), max(c1, c2)
    if not (1 <= r1 and r2 <= MAX_ROWS and 1 <= c1 and c2 <= MAX_COLS):
        raise WorkbookError(f"a sheet has at most {MAX_ROWS} rows and {MAX_COLS} columns")
    return r1, c1, r2, c2


def area_cells(area: str) -> Iterator[str]:
    r1, c1, r2, c2 = parse_area(area)
    if (r2 - r1 + 1) * (c2 - c1 + 1) > MAX_CELLS:
        raise WorkbookError("the range is too large")
    for row in range(r1, r2 + 1):
        for column in range(c1, c2 + 1):
            yield fx.cell_name(row, column)


def used(sheet: dict) -> tuple[int, int]:
    rows = columns = 0
    for name in sheet["cells"]:
        row, column = fx.split_ref(name)
        rows, columns = max(rows, row), max(columns, column)
    return rows, columns


# ── calculation ──────────────────────────────────────────────────────────────

def _constant(cell: dict) -> Any:
    value = cell.get("v")
    if isinstance(value, str) and cell.get("style", {}).get("format") == "date":  # files of the first release
        try:
            return serial(datetime.date.fromisoformat(value))
        except ValueError:
            pass
    return value


def calculate(workbook: dict) -> dict[str, dict[str, Any]]:
    """``{sheet_id: {cell: value}}`` of every filled cell. Formulas are computed after what they read, without
    recursion, so a chain may be as long as the sheet; only a real cycle is ``#CYCLE!``."""
    by_name = {s["name"].lower(): s["sheet_id"] for s in workbook["sheets"]}
    values: dict[str, dict[tuple[int, int], Any]] = {}
    formulas: dict[str, dict[tuple[int, int], str]] = {}
    waiting: dict[str, dict[int, set[int]]] = {}  # rows of formulas not computed yet, by column
    extent: dict[str, tuple[int, int]] = {}
    for sheet in workbook["sheets"]:
        sid = sheet["sheet_id"]
        values[sid], formulas[sid], waiting[sid], extent[sid] = {}, {}, {}, used(sheet)
        for name, cell in sheet["cells"].items():
            at = fx.split_ref(name)
            if "f" in cell:
                formulas[sid][at] = cell["f"]
                waiting[sid].setdefault(at[1], set()).add(at[0])
            elif "v" in cell:
                values[sid][at] = _constant(cell)
    active: set[tuple[str, tuple[int, int]]] = set()
    budget = 20_000_000

    def read(sid: str, r1: int, c1: int, r2: int, c2: int) -> list[list[Any]]:
        nonlocal budget
        budget -= (r2 - r1 + 1) * (c2 - c1 + 1)
        if budget < 0:
            return [[fx.LIMIT]]
        have, missing = values[sid], []
        for column in range(c1, c2 + 1):
            rows = waiting[sid].get(column)
            if rows:
                span = range(r1, r2 + 1)  # look through the shorter side: most references are one cell
                inside = (row for row in span if row in rows) if len(span) < len(rows) else (row for row in rows if row in span)
                missing += [(sid, (row, column)) for row in inside]
        if missing:
            if any(cell in active for cell in missing):
                return [[fx.CYCLE]]
            raise fx.Need(missing)
        return [[have.get((r, c)) for c in range(c1, c2 + 1)] for r in range(r1, r2 + 1)]

    def resolver(own: str):
        def resolve(sheet_name: str | None, area: str) -> Any:
            sid = own if sheet_name is None else by_name.get(sheet_name.lower())
            if sid is None:
                return fx.REF
            try:
                r1, c1, r2, c2 = parse_area(area)
            except WorkbookError:
                return fx.REF
            last_row, last_column = max(extent[sid][0], r1), max(extent[sid][1], c1)
            rows = read(sid, r1, c1, min(r2, last_row), min(c2, last_column))
            return fx.as_range(rows, (r2 - r1 + 1, c2 - c1 + 1), lambda height, width: read(
                sid, r1, c1, min(r1 + height - 1, MAX_ROWS), min(c1 + width - 1, MAX_COLS)))
        return resolve

    resolvers = {sid: resolver(sid) for sid in values}
    for sid, cells in formulas.items():
        for start in sorted(cells):  # top down: most formulas find what they read already computed
            stack = [(sid, start)]
            while stack:
                key = stack[-1]
                own, at = key
                if at[0] not in waiting[own].get(at[1], ()):
                    active.discard(key)
                    stack.pop()
                    continue
                active.add(key)
                try:
                    result = fx.evaluate(formulas[own][at], resolvers[own])
                except fx.Need as need:
                    stack.extend(need.cells)
                    continue
                values[own][at] = result
                waiting[own][at[1]].discard(at[0])
                active.discard(key)
                stack.pop()
    out = {}
    for sheet in workbook["sheets"]:
        have = values[sheet["sheet_id"]]
        out[sheet["sheet_id"]] = {name: have.get(fx.split_ref(name)) for name in sheet["cells"]}
    return out


def _rounded(value: float, digits: int) -> str:
    """Half away from zero, on the digits a person sees (0.125 -> 0.13), with thousands separators."""
    step = decimal.Decimal(1).scaleb(-digits)
    try:
        number = decimal.Decimal(f"{value:.15g}").quantize(step, rounding=decimal.ROUND_HALF_UP)
    except decimal.InvalidOperation:
        return f"{value:.6g}"
    return f"{number if number else abs(number):,}"


def plain_number(value: float) -> str:
    """Every digit that counts, for files that other programs read."""
    if isinstance(value, float) and value.is_integer() and abs(value) < 1e15:
        value = int(value)
    return str(value) if isinstance(value, int) else f"{value:.15g}"


def display(value: Any, style: dict | None) -> str:
    """The text a cell shows."""
    if value is None:
        return ""
    if isinstance(value, bool):
        return "TRUE" if value else "FALSE"
    kind = (style or {}).get("format", "general")
    if isinstance(value, (int, float)):
        if kind == "number":
            return _rounded(value, 2)
        if kind == "integer":
            return _rounded(value, 0)
        if kind == "currency":
            symbol = (style or {}).get("symbol", "€")
            text = _rounded(value, 2)
            return f"{text} €" if symbol == "€" else f"-{symbol}{text[1:]}" if text.startswith("-") else f"{symbol}{text}"
        if kind == "percent":
            return f"{_rounded(value * 100, 1)} %"
        if kind in ("date", "datetime", "time"):
            at = moment(value)
            if at is None:
                return plain_number(value)
            return at.strftime("%H:%M") if kind == "time" else \
                at.date().isoformat() + (at.strftime(" %H:%M") if kind == "datetime" else "")
        if isinstance(value, float):
            if value.is_integer() and abs(value) < 1e15:
                return str(int(value))
            return f"{value:.12g}"
    return str(value)


def table(workbook: dict, sheet_id: str, area: str | None = None) -> list[list[str]]:
    """The shown texts of a range (default: the used part of the sheet), as rows."""
    sheet = find_sheet(workbook, sheet_id)
    if area is None:
        rows, columns = used(sheet)
        if not rows:
            return []
        area = f"A1:{fx.cell_name(rows, columns)}"
    r1, c1, r2, c2 = parse_area(area)
    if (r2 - r1 + 1) * (c2 - c1 + 1) > MAX_CELLS:
        raise WorkbookError("the range is too large")
    values = calculate(workbook)[sheet["sheet_id"]]
    return [[display(values.get(n), sheet["cells"].get(n, {}).get("style"))
             for n in (fx.cell_name(r, c) for c in range(c1, c2 + 1))] for r in range(r1, r2 + 1)]


# ── ops ──────────────────────────────────────────────────────────────────────

def find_sheet(workbook: dict, wanted: Any) -> dict:
    """By id or by name; None: the first sheet."""
    if wanted is None:
        return workbook["sheets"][0]
    for sheet in workbook["sheets"]:
        if wanted == sheet["sheet_id"] or (isinstance(wanted, str) and wanted.lower() == sheet["name"].lower()):
            return sheet
    raise WorkbookError(f"no sheet {str(wanted)[:40]}")


def _sheet_name(workbook: dict, name: Any, ignore: dict | None = None) -> str:
    if not isinstance(name, str) or not _SHEET_NAME.fullmatch(name.strip()):
        raise WorkbookError("a sheet name has 1 to 31 characters, without [ ] : * ? / \\")
    name = name.strip()
    if any(s["name"].lower() == name.lower() for s in workbook["sheets"] if s is not ignore):
        raise WorkbookError(f"there is already a sheet {name}")
    return name


def _style(raw: Any) -> dict:
    if not isinstance(raw, dict) or set(raw) - set(_STYLE):
        raise WorkbookError(f"style may hold {', '.join(_STYLE)}")
    for key, value in raw.items():
        if value is None:
            continue
        if not isinstance(value, _STYLE[key]):
            raise WorkbookError(f"style.{key} has the wrong type")
        if key in ("color", "fill") and not _COLOUR.fullmatch(value):
            raise WorkbookError(f"style.{key} must be a colour like #e89b2c")
        if key == "align" and value not in ALIGNS:
            raise WorkbookError(f"style.align must be one of {', '.join(ALIGNS)}")
        if key == "symbol" and value not in SYMBOLS:
            raise WorkbookError(f"style.symbol must be one of {', '.join(SYMBOLS)}")
        if key == "format" and value not in FORMATS:
            raise WorkbookError(f"style.format must be one of {', '.join(FORMATS)}")
    return raw


def _index(value: Any, field: str, high: int) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= high:
        raise WorkbookError(f"{field} must be a whole number from 1 to {high}")
    return value


class _Guard:
    """ADR-2371 rule: an agent that has not seen the latest version may not touch the person's work."""

    def __init__(self, actor: str, stale: bool) -> None:
        self.actor, self.stale = actor, stale

    def __call__(self, *items: Any) -> None:
        if self.actor == "agent" and self.stale and any(i and i.get("by") == "user" for i in items):
            raise WorkbookError("the person changed these cells since you read them; run show again")


def _put(sheet: dict, name: str, cell: dict | None, actor: str) -> None:
    old = sheet["cells"].get(name)
    if cell is None:
        if old and old.get("style"):
            sheet["cells"][name] = {"style": old["style"], "by": actor}
        else:
            sheet["cells"].pop(name, None)
        return
    style = {**(old or {}).get("style", {}), **cell.get("style", {})}
    sheet["cells"][name] = {**{k: v for k, v in cell.items() if k in ("v", "f")},
                            **({"style": style} if style else {}), "by": actor}


def _move(workbook: dict, sheet: dict, axis: str, at: int, count: int) -> None:
    moved = {}
    for name, cell in sheet["cells"].items():
        row, column = fx.split_ref(name)
        value = row if axis == "row" else column
        if count < 0 and at <= value < at - count:
            continue
        if value >= at:
            value += count
        row, column = (value, column) if axis == "row" else (row, value)
        if row <= MAX_ROWS and column <= MAX_COLS:
            moved[fx.cell_name(row, column)] = cell
        else:
            raise WorkbookError("there is no room left at the end of the sheet")
    sheet["cells"] = moved
    for other in workbook["sheets"]:
        for cell in other["cells"].values():
            if "f" in cell:
                cell["f"] = fx.shift(cell["f"], other["name"], sheet["name"], axis, at, count)
    kept = []
    for chart in sheet["charts"]:
        shifted = fx.shift(chart["range"], sheet["name"], sheet["name"], axis, at, count)
        try:  # a chart whose labels or numbers were deleted goes with them
            r1, c1, r2, c2 = parse_area(shifted)
        except WorkbookError:
            continue
        if r2 > r1 and c2 > c1:
            chart["range"] = shifted
            kept.append(chart)
    sheet["charts"] = kept
    if axis == "col":
        widths = {}
        for key, width in sheet["widths"].items():
            index = fx.column_index(key)
            if count < 0 and at <= index < at - count:
                continue
            widths[fx.column_name(index + count if index >= at else index)] = width
        sheet["widths"] = widths


def _sort_key(value: Any) -> tuple:
    if value is None or value == "":
        return (2, 0, "")
    if isinstance(value, (int, float)):
        return (0, value, "")
    return (1, 0, str(value).lower())


def _sort(workbook: dict, sheet: dict, op: dict, guard: _Guard, actor: str) -> None:
    r1, c1, r2, c2 = parse_area(op.get("range"))
    column = op.get("column")
    key_column = fx.column_index(column) if isinstance(column, str) and column.isalpha() else c1
    if not c1 <= key_column <= c2:
        raise WorkbookError("column must lie inside the range")
    values = calculate(workbook)[sheet["sheet_id"]]
    rows = [[sheet["cells"].get(fx.cell_name(r, c)) for c in range(c1, c2 + 1)] for r in range(r1, r2 + 1)]
    guard(*[c for row in rows for c in row])
    order = list(range(len(rows)))
    keys = [_sort_key(values.get(fx.cell_name(r1 + i, key_column))) for i in order]
    descending = bool(op.get("descending"))
    filled = sorted((i for i in order if keys[i][0] != 2), key=lambda i: keys[i], reverse=descending)
    order = filled + [i for i in order if keys[i][0] == 2]  # blanks stay last
    for target, source in enumerate(order):
        for offset, cell in enumerate(rows[source]):
            name = fx.cell_name(r1 + target, c1 + offset)
            if cell is None:
                sheet["cells"].pop(name, None)
            else:
                moved = copy.deepcopy(cell)
                moved["by"] = actor
                if "f" in moved and source != target:
                    moved["f"] = fx.relocate(moved["f"], target - source, sheet["name"])
                sheet["cells"][name] = moved


def _copy_range(workbook: dict, sheet: dict, op: dict, guard: _Guard, actor: str) -> None:
    """Copy (or move) cells with their style. A copy's relative references move along; one block fills a larger
    target that is a whole multiple of it, like in every spreadsheet."""
    source = find_sheet(workbook, op.get("from_sheet") or sheet["sheet_id"])
    r1, c1, r2, c2 = parse_area(op.get("range"))
    t1, u1, t2, u2 = parse_area(op.get("to"))
    height, width, move = r2 - r1 + 1, c2 - c1 + 1, bool(op.get("move"))
    down = (t2 - t1 + 1) // height if not move and (t2 - t1 + 1) % height == 0 else 1
    right = (u2 - u1 + 1) // width if not move and (u2 - u1 + 1) % width == 0 else 1
    if t1 + height * down - 1 > MAX_ROWS or u1 + width * right - 1 > MAX_COLS:
        raise WorkbookError(f"a sheet has at most {MAX_ROWS} rows and {MAX_COLS} columns")
    if height * down * width * right > MAX_CELLS:
        raise WorkbookError("too many cells")
    block = {(r, c): copy.deepcopy(source["cells"].get(fx.cell_name(r1 + r, c1 + c)))
             for r in range(height) for c in range(width)}
    if move:
        for r, c in block:
            guard(source["cells"].pop(fx.cell_name(r1 + r, c1 + c), None))
    for r in range(height * down):
        for c in range(width * right):
            name = fx.cell_name(t1 + r, u1 + c)
            guard(sheet["cells"].get(name))
            cell = copy.deepcopy(block[r % height, c % width])
            if cell is None:
                sheet["cells"].pop(name, None)
                continue
            cell["by"] = actor
            if "f" in cell and not move:
                cell["f"] = fx.relocate(cell["f"], t1 + r - r1 - r % height, None, u1 + c - c1 - c % width)
            sheet["cells"][name] = cell


def _chart(sheet: dict, raw: dict, old: dict | None) -> dict:
    merged = {**(old or {"type": "bar", "title": ""}), **{k: v for k, v in raw.items() if k in ("type", "range", "title")}}
    if merged["type"] not in CHARTS:
        raise WorkbookError(f"chart type must be one of {', '.join(CHARTS)}")
    r1, c1, r2, c2 = parse_area(merged.get("range"))
    if c2 - c1 < 1 or r2 - r1 < 1 or r2 - r1 > 200 or c2 - c1 > 10:
        raise WorkbookError("a chart needs a header row, a label column and at most 200 rows and 10 series")
    return {"chart_id": merged.get("chart_id") or new_id(), "type": merged["type"],
            "range": f"{fx.cell_name(r1, c1)}:{fx.cell_name(r2, c2)}",
            "title": _text(merged.get("title", ""), "title", MAX_TITLE)}


def find_chart(workbook: dict, chart_id: Any) -> tuple[dict, dict]:
    for sheet in workbook["sheets"]:
        for chart in sheet["charts"]:
            if chart["chart_id"] == chart_id:
                return sheet, chart
    raise WorkbookError(f"no chart {str(chart_id)[:40]}")


def _rows(sheet: dict, at: str, rows: Any, actor: str, guard: _Guard) -> None:
    if not isinstance(rows, list) or not all(isinstance(r, list) for r in rows):
        raise WorkbookError("rows must be a list of lists")
    if len(rows) > MAX_ROWS or sum(len(r) for r in rows) > MAX_CELLS:
        raise WorkbookError("too many cells")
    top, left, _, _ = parse_area(at)
    for y, row in enumerate(rows):
        for x, raw in enumerate(row):
            if top + y > MAX_ROWS or left + x > MAX_COLS:
                raise WorkbookError(f"a sheet has at most {MAX_ROWS} rows and {MAX_COLS} columns")
            name = fx.cell_name(top + y, left + x)
            guard(sheet["cells"].get(name))
            _put(sheet, name, parse_input(raw), actor)


def _apply_one(workbook: dict, op: dict, actor: str, stale: bool) -> None:
    guard = _Guard(actor, stale)
    name = op.get("op")
    if name == "set_title":
        workbook["title"] = _text(op.get("title"), "title", MAX_TITLE)
        return
    if name == "add_sheet":
        if len(workbook["sheets"]) >= MAX_SHEETS:
            raise WorkbookError(f"a workbook holds at most {MAX_SHEETS} sheets")
        number = len(workbook["sheets"]) + 1
        while any(s["name"].lower() == f"sheet{number}" for s in workbook["sheets"]):
            number += 1
        workbook["sheets"].append(new_sheet(_sheet_name(workbook, op.get("name") or f"Sheet{number}")))
        return
    if name in ("update_chart", "remove_chart"):
        sheet, chart = find_chart(workbook, op.get("chart_id"))
        if name == "remove_chart":
            sheet["charts"].remove(chart)
        else:
            sheet["charts"][sheet["charts"].index(chart)] = _chart(sheet, op, chart)
        return
    sheet = find_sheet(workbook, op.get("sheet"))
    if name == "set_cells":
        cells = op.get("cells")
        if not isinstance(cells, dict) or not cells or len(cells) > MAX_CELLS:
            raise WorkbookError("set_cells needs cells like {\"A1\": \"Name\", \"B2\": \"=SUM(B3:B9)\"}")
        for ref, raw in cells.items():
            r, c, r2, c2 = parse_area(ref)
            if (r, c) != (r2, c2):
                raise WorkbookError("set_cells takes single cells; use set_rows for a block")
            target = fx.cell_name(r, c)
            guard(sheet["cells"].get(target))
            _put(sheet, target, parse_input(raw), actor)
    elif name == "set_rows":
        _rows(sheet, op.get("at", "A1"), op.get("rows"), actor, guard)
    elif name == "clear":
        for ref in area_cells(op.get("range")):
            if ref in sheet["cells"]:
                guard(sheet["cells"][ref])
                sheet["cells"].pop(ref)
    elif name == "set_style":
        style = _style(op.get("style"))
        for ref in area_cells(op.get("range")):
            cell = sheet["cells"].get(ref, {"by": actor})
            merged = {k: v for k, v in {**cell.get("style", {}), **style}.items() if v not in (None, False, "general")}
            if merged:
                sheet["cells"][ref] = {**cell, "style": merged}
            elif "style" in cell:
                cell.pop("style")
                if "v" not in cell and "f" not in cell:
                    sheet["cells"].pop(ref)
    elif name == "set_width":
        column = op.get("column")
        if not isinstance(column, str) or not column.isalpha() or fx.column_index(column) > MAX_COLS:
            raise WorkbookError("column must be a column letter")
        width = op.get("width")
        if isinstance(width, bool) or not isinstance(width, (int, float)) or not 30 <= width <= 600:
            raise WorkbookError("width must be 30 to 600 pixels")
        sheet["widths"][column.upper()] = width
    elif name == "freeze":
        rows = op.get("rows")
        if type(rows) is not int or rows not in (0, 1, 2, 3):
            raise WorkbookError("rows must be 0 to 3")
        sheet["freeze"] = rows
    elif name in ("insert_rows", "delete_rows", "insert_cols", "delete_cols"):
        axis = "row" if name.endswith("rows") else "col"
        limit = MAX_ROWS if axis == "row" else MAX_COLS
        at = _index(op.get("at"), "at", limit)
        count = _index(op.get("count", 1), "count", limit)
        if name.startswith("delete"):
            for ref, cell in sheet["cells"].items():
                if at <= fx.split_ref(ref)[0 if axis == "row" else 1] < at + count:
                    guard(cell)
            count = -count
        _move(workbook, sheet, axis, at, count)
    elif name == "copy_range":
        _copy_range(workbook, sheet, op, guard, actor)
    elif name == "sort":
        _sort(workbook, sheet, op, guard, actor)
    elif name == "rename_sheet":
        old, new = sheet["name"], _sheet_name(workbook, op.get("name"), ignore=sheet)
        for other in workbook["sheets"]:
            for cell in other["cells"].values():
                if "f" in cell:
                    cell["f"] = fx.rename_sheet(cell["f"], old, new)
        sheet["name"] = new
    elif name == "delete_sheet":
        if len(workbook["sheets"]) == 1:
            raise WorkbookError("a workbook keeps at least one sheet")
        guard(*sheet["cells"].values())
        workbook["sheets"].remove(sheet)
    elif name == "duplicate_sheet":
        if len(workbook["sheets"]) >= MAX_SHEETS:
            raise WorkbookError(f"a workbook holds at most {MAX_SHEETS} sheets")
        clone = copy.deepcopy(sheet)
        clone["sheet_id"] = new_id()
        for chart in clone["charts"]:
            chart["chart_id"] = new_id()
        number, base = 2, sheet["name"][:26]
        while any(s["name"].lower() == f"{base} ({number})".lower() for s in workbook["sheets"]):
            number += 1
        clone["name"] = f"{base} ({number})"
        workbook["sheets"].insert(workbook["sheets"].index(sheet) + 1, clone)
    elif name == "add_chart":
        if len(sheet["charts"]) >= MAX_CHARTS:
            raise WorkbookError(f"a sheet holds at most {MAX_CHARTS} charts")
        chart = _chart(sheet, op, None)
        sheet["charts"].append(chart)
    else:
        raise WorkbookError(f"unknown op: {name}")


def _check_size(workbook: dict) -> None:
    if sum(len(s["cells"]) for s in workbook["sheets"]) > MAX_CELLS:
        raise WorkbookError(f"a workbook holds at most {MAX_CELLS} cells")


def _history(path: Path) -> Path:
    return path.with_name("history")


def _redo(path: Path) -> Path:
    return path.with_name("redo")


def _push(folder: Path, workbook: dict) -> None:
    folder.mkdir(exist_ok=True)
    save(folder / f"{workbook['version']:08d}.json", workbook)
    for old in sorted(folder.glob("*.json"))[:-MAX_HISTORY]:
        old.unlink()


def apply(path: Path, ops: list, actor: str, base_version: int | None = None,
          before_commit: Callable[[dict], None] | None = None) -> dict:
    """Apply all ops or none; returns the new workbook. ``before_commit`` may still refuse by raising."""
    if actor not in ACTORS:
        raise WorkbookError("actor must be user or agent")
    if not isinstance(ops, list) or not ops or not all(isinstance(o, dict) for o in ops):
        raise WorkbookError("ops must be a non-empty list of objects")
    with locked(path):
        workbook = load(path)
        previous = copy.deepcopy(workbook)
        stale = base_version != workbook["version"]
        for index, op in enumerate(ops):
            try:
                _apply_one(workbook, op, actor, stale)
                _check_size(workbook)
            except WorkbookError as exc:
                raise WorkbookError(f"op {index}: {exc}") from None
        workbook["version"] += 1
        if before_commit:
            before_commit(workbook)
        _push(_history(path), previous)
        shutil.rmtree(_redo(path), ignore_errors=True)
        save(path, workbook)
    return workbook


def _step(path: Path, source: Path, target: Path, what: str,
          before_commit: Callable[[dict], None] | None) -> dict:
    with locked(path):
        workbook = load(path)
        states = sorted(source.glob("*.json"))
        if not states:
            raise WorkbookError(f"nothing to {what}")
        restored = load(states[-1])
        restored["version"] = workbook["version"] + 1
        if before_commit:
            before_commit(restored)
        _push(target, workbook)
        save(path, restored)
        states[-1].unlink()
    return restored


def undo(path: Path, before_commit: Callable[[dict], None] | None = None) -> dict:
    return _step(path, _history(path), _redo(path), "undo", before_commit)


def redo(path: Path, before_commit: Callable[[dict], None] | None = None) -> dict:
    return _step(path, _redo(path), _history(path), "redo", before_commit)


def view(workbook: dict, values: dict | None = None) -> dict:
    """The workbook with every cell's computed value and shown text."""
    values = calculate(workbook) if values is None else values
    out = copy.deepcopy(workbook)
    for sheet in out["sheets"]:
        computed = values[sheet["sheet_id"]]
        for name, cell in sheet["cells"].items():
            value = computed.get(name)
            cell["text"] = display(value, cell.get("style"))
            if isinstance(value, fx.Error):
                cell["error"] = True
            elif isinstance(value, (int, float)) and not isinstance(value, bool):
                cell["number"] = value  # what the text rounds
                if cell.get("style", {}).get("format") in ("date", "datetime") and "f" not in cell:
                    cell["input"] = cell["text"]  # a date is edited as a date, not as its day number
    return out


def warnings(workbook: dict, values: dict | None = None) -> list[str]:
    out = []
    values = calculate(workbook) if values is None else values
    for sheet in workbook["sheets"]:
        broken = [n for n, v in values[sheet["sheet_id"]].items() if isinstance(v, fx.Error)]
        if broken:
            out.append(f"{sheet['name']}: {len(broken)} formula error(s), first in {broken[0]}")
    return out


def stats(workbook: dict) -> dict:
    return {"cell_count": sum(len(s["cells"]) for s in workbook["sheets"]), "sheet_count": len(workbook["sheets"])}
