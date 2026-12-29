"""The workbook model: a versioned JSON workbook that the person and the agent edit through ops (NOTE-0040)."""
from __future__ import annotations

import contextlib
import copy
import datetime
import json
import math
import os
import re
import shutil
import tempfile
import uuid
from pathlib import Path
from typing import Any, Callable, Iterator

from . import formulas as fx

MAX_SHEETS, MAX_ROWS, MAX_COLS, MAX_CELLS = 20, 10_000, 200, 50_000
MAX_TEXT, MAX_TITLE, MAX_HISTORY, MAX_CHARTS = 5_000, 200, 50, 20
ACTORS = ("user", "agent")
FORMATS = ("general", "number", "integer", "currency", "percent", "date")
ALIGNS = ("left", "center", "right")
CHARTS = ("bar", "line", "pie")
_STYLE = {"bold": bool, "italic": bool, "color": str, "fill": str, "align": str, "format": str}
_COLOUR = re.compile(r"#[0-9a-fA-F]{6}")
_SHEET_NAME = re.compile(r"[^\[\]:*?/\\]{1,31}")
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


def save(path: Path, workbook: dict) -> None:
    fd, tmp = tempfile.mkstemp(dir=path.parent, suffix=".tmp")
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump(workbook, fh, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, path)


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


def parse_input(raw: Any) -> dict | None:
    """What a typed entry means: a formula, a number, a truth value, a date, or text. None: an empty cell."""
    if raw is None or raw == "":
        return None
    if isinstance(raw, bool):
        return {"v": raw}
    if isinstance(raw, (int, float)):
        if not math.isfinite(raw):
            raise WorkbookError("value must be a finite number")
        return {"v": raw}
    text = _text(raw, "value")
    if text.startswith("=") and len(text) > 1:
        return {"f": text[1:]}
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
            datetime.date.fromisoformat(stripped)
            return {"v": stripped, "style": {"format": "date"}}
        except ValueError:
            pass
    return {"v": text}


def parse_area(area: Any) -> tuple[int, int, int, int]:
    """``A1`` or ``A1:C5`` -> (row1, col1, row2, col2)."""
    if not isinstance(area, str):
        raise WorkbookError("range must be like A1:C5")
    ends = area.upper().replace("$", "").split(":")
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

def calculate(workbook: dict) -> dict[str, dict[str, Any]]:
    """``{sheet_id: {cell: value}}`` of every filled cell; formulas are computed, cycles become ``#CYCLE!``."""
    by_name = {s["name"].lower(): s for s in workbook["sheets"]}
    done: dict[tuple[str, str], Any] = {}
    active: set[tuple[str, str]] = set()
    budget = [2_000_000]

    def value(sheet: dict, name: str) -> Any:
        key = (sheet["sheet_id"], name)
        if key in done:
            return done[key]
        cell = sheet["cells"].get(name)
        if cell is None or ("f" not in cell and "v" not in cell):
            return None
        if "f" not in cell:
            return cell["v"]
        if key in active or len(active) > 120:
            return fx.CYCLE
        active.add(key)
        try:
            def resolve(sheet_name: str | None, area: str) -> Any:
                target = sheet if sheet_name is None else by_name.get(sheet_name.lower())
                if target is None:
                    return fx.REF
                try:
                    r1, c1, r2, c2 = parse_area(area)
                except WorkbookError:
                    return fx.REF
                if r1 == r2 and c1 == c2:
                    return value(target, fx.cell_name(r1, c1))
                max_row, max_col = used(target)
                r2, c2 = min(r2, max(max_row, r1)), min(c2, max(max_col, c1))
                budget[0] -= (r2 - r1 + 1) * (c2 - c1 + 1)
                if budget[0] < 0:
                    return fx.NUM
                return fx.as_range([[value(target, fx.cell_name(r, c)) for c in range(c1, c2 + 1)]
                                    for r in range(r1, r2 + 1)])

            result = fx.evaluate(cell["f"], resolve)
        finally:
            active.discard(key)
        done[key] = result
        return result

    out = {}
    for sheet in workbook["sheets"]:
        order = sorted(sheet["cells"], key=fx.split_ref)  # top down, so long chains stay shallow
        out[sheet["sheet_id"]] = {name: value(sheet, name) for name in order}
    return out


def display(value: Any, style: dict | None) -> str:
    """The text a cell shows."""
    if value is None:
        return ""
    if isinstance(value, bool):
        return "TRUE" if value else "FALSE"
    kind = (style or {}).get("format", "general")
    if isinstance(value, (int, float)):
        if kind == "number":
            return f"{value:,.2f}"
        if kind == "integer":
            return f"{value:,.0f}"
        if kind == "currency":
            return f"{value:,.2f} €"
        if kind == "percent":
            return f"{value * 100:.1f} %"
        if kind == "date":
            try:
                return (datetime.date(1899, 12, 30) + datetime.timedelta(days=int(value))).isoformat()
            except (OverflowError, ValueError):
                return str(value)
        if isinstance(value, float):
            if value.is_integer() and abs(value) < 1e15:
                return str(int(value))
            return f"{value:.10g}"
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
    for chart in sheet["charts"]:
        shifted = fx.shift(chart["range"], sheet["name"], sheet["name"], axis, at, count)
        if shifted != "#REF!":
            chart["range"] = shifted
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
                    moved["f"] = _relocate(moved["f"], source, target)
                sheet["cells"][name] = moved


def _relocate(formula: str, source: int, target: int) -> str:
    """A formula that moved with its row keeps pointing at its own row."""
    def shift_row(match: re.Match) -> str:
        if match[3]:
            return match[0]
        row = int(match[4]) + target - source
        return f"{match[1]}{match[2]}{row}" if row >= 1 else match[0]

    parts = re.split(r'("(?:[^"]|"")*")', formula)
    return "".join(p if p.startswith('"') else re.sub(r"(\$?)([A-Za-z]{1,3})(\$?)([0-9]{1,7})(?![A-Za-z0-9_(!])",
                                                     shift_row, p) for p in parts)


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
        if rows not in (0, 1, 2, 3):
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
    elif name == "sort":
        _sort(workbook, sheet, op, guard, actor)
    elif name == "rename_sheet":
        old, new = sheet["name"], _sheet_name(workbook, op.get("name"), ignore=sheet)
        quoted = f"'{new.replace(chr(39), chr(39) * 2)}'" if not re.fullmatch(r"[A-Za-z_]\w*", new) else new
        for other in workbook["sheets"]:
            for cell in other["cells"].values():
                if "f" in cell:
                    cell["f"] = re.sub(rf"(?<![\w'])(?:'{re.escape(old.replace(chr(39), chr(39) * 2))}'|{re.escape(old)})!",
                                       lambda _: quoted + "!", cell["f"], flags=re.IGNORECASE)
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


def view(workbook: dict) -> dict:
    """The workbook with every cell's computed value and shown text."""
    values = calculate(workbook)
    out = copy.deepcopy(workbook)
    for sheet in out["sheets"]:
        computed = values[sheet["sheet_id"]]
        for name, cell in sheet["cells"].items():
            value = computed.get(name)
            cell["text"] = display(value, cell.get("style"))
            if isinstance(value, fx.Error):
                cell["error"] = True
            elif isinstance(value, (int, float)) and not isinstance(value, bool):
                cell["number"] = True
    return out


def warnings(workbook: dict) -> list[str]:
    out = []
    values = calculate(workbook)
    for sheet in workbook["sheets"]:
        broken = [n for n, v in values[sheet["sheet_id"]].items() if isinstance(v, fx.Error)]
        if broken:
            out.append(f"{sheet['name']}: {len(broken)} formula error(s), first in {broken[0]}")
    return out


def stats(workbook: dict) -> dict:
    return {"cell_count": sum(len(s["cells"]) for s in workbook["sheets"]), "sheet_count": len(workbook["sheets"])}
