"""A small spreadsheet formula evaluator: no dependency, no ``eval``.

Errors are values (``#DIV/0!`` ...), as in a spreadsheet. The same tokenizer rewrites references when rows or
columns are inserted or deleted.
"""
from __future__ import annotations

import datetime
import math
import re
import statistics
from typing import Any, Callable

MAX_DEPTH = 40  # nested parentheses and signs; far below Python's own recursion limit
MAX_TEXT = 32_767  # characters a cell can hold, as in Excel
MAX_ROW, MAX_COLUMN = 10_000, 200
_TOKEN = re.compile(
    r"(?P<ws>\s+)"
    r"|(?P<str>\"(?:[^\"]|\"\")*\")"
    r"|(?P<err>#REF!|#DIV/0!|#VALUE!|#NAME\?|#N/A|#CYCLE!|#NUM!)"
    r"|(?P<ref>(?:(?:'(?:[^']|'')+'|[^\W\d][\w.]*)!)?(?:\$?[A-Za-z]{1,3}\$?[0-9]{1,7}"
    r"(?::\$?[A-Za-z]{1,3}\$?[0-9]{1,7})?|\$?[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}|\$?[0-9]{1,7}:\$?[0-9]{1,7})"
    r"(?![A-Za-z0-9_(:!]))"
    r"|(?P<num>(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?)"
    r"|(?P<name>[^\W\d][\w.]*)"
    r"|(?P<op><>|<=|>=|[-+*/^&=<>(),;%])")
_CELL = re.compile(r"(\$?)([A-Za-z]{1,3})(\$?)([0-9]{1,7})")


class Error(str):
    """A spreadsheet error value."""


DIV0, REF, VALUE, NAME, NA, CYCLE, NUM, LIMIT = (Error(e) for e in (
    "#DIV/0!", "#REF!", "#VALUE!", "#NAME?", "#N/A", "#CYCLE!", "#NUM!", "#LIMIT!"))


class Need(Exception):
    """Raised by ``resolve`` for cells that have to be computed first."""

    def __init__(self, cells: list) -> None:
        super().__init__("cells to compute first")
        self.cells = cells


class _Fail(Exception):
    def __init__(self, error: Error) -> None:
        self.error = error


def column_index(letters: str) -> int:
    n = 0
    for c in letters.upper():
        n = n * 26 + ord(c) - 64
    return n


def column_name(index: int) -> str:
    out = ""
    while index:
        index, rem = divmod(index - 1, 26)
        out = chr(65 + rem) + out
    return out


def split_ref(cell: str) -> tuple[int, int]:
    """``B3`` -> (row 3, column 2)."""
    match = _CELL.fullmatch(cell)
    if not match:
        raise ValueError(f"not a cell reference: {cell}")
    return int(match[4]), column_index(match[2])


def cell_name(row: int, column: int) -> str:
    return f"{column_name(column)}{row}"


def tokens(formula: str) -> list[tuple[str, str]]:
    out, position = [], 0
    while position < len(formula):
        match = _TOKEN.match(formula, position)
        if not match:
            raise _Fail(NAME)
        kind = match.lastgroup
        if kind != "ws":
            out.append((kind, match.group()))
        position = match.end()
    return out


def _sheet_and_cells(reference: str) -> tuple[str | None, str]:
    if "!" not in reference:
        return None, reference
    sheet, cells = reference.rsplit("!", 1)
    if sheet.startswith("'"):
        sheet = sheet[1:-1].replace("''", "'")
    return sheet, cells


def quoted_sheet(name: str) -> str:
    """A sheet name as it stands before ``!``: quoted unless it is a plain word that is no cell name."""
    if re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", name) and not re.fullmatch(r"[A-Za-z]{1,3}[0-9]+|[Rr][Cc]?[0-9]*", name):
        return name
    return "'" + name.replace("'", "''") + "'"


def rewrite(formula: str, change: Callable[[str, str], str]) -> str:
    """The formula with ``change(kind, text)`` applied to every token; unchanged when it is not fully understood."""
    parts = [(m.lastgroup, m.group()) for m in _TOKEN.finditer(formula)]
    if "".join(t for _, t in parts) != formula:
        return formula
    return "".join(change(k, t) for k, t in parts)


def normal(formula: str) -> str:
    """One spelling for what people type: ``,`` between arguments, no ``_xlfn.``, sheet names quoted where needed."""
    def change(kind: str, text: str) -> str:
        if kind == "op" and text == ";":
            return ","
        if kind == "name" and text.lower().startswith("_xlfn."):
            return text[6:]
        if kind == "ref" and "!" in text:
            sheet, cells = _sheet_and_cells(text)
            return f"{quoted_sheet(sheet)}!{cells}"
        return text

    return rewrite(formula, change)


def rename_sheet(formula: str, old: str, new: str) -> str:
    def change(kind: str, text: str) -> str:
        if kind == "ref" and "!" in text:
            sheet, cells = _sheet_and_cells(text)
            if sheet.lower() == old.lower():
                return f"{quoted_sheet(new)}!{cells}"
        return text

    return rewrite(formula, change)


def relocate(formula: str, rows: int, own_sheet: str | None, columns: int = 0) -> str:
    """The formula ``rows`` further down and ``columns`` further right: relative references move along - into its own
    sheet only (sort), or into every sheet (``own_sheet`` None: a copy)."""
    def change(kind: str, text: str) -> str:
        if kind != "ref":
            return text
        sheet, cells = _sheet_and_cells(text)
        if own_sheet is not None and sheet is not None and sheet.lower() != own_sheet.lower():
            return text

        def cell(match: re.Match) -> str:
            row = int(match[4]) if match[3] else int(match[4]) + rows
            column = column_index(match[2]) + (0 if match[1] else columns)
            if row < 1 or column < 1 or row > MAX_ROW or column > MAX_COLUMN:
                return "#REF!"
            return f"{match[1]}{column_name(column)}{match[3]}{row}"

        moved = _CELL.sub(cell, cells)
        return "#REF!" if "#REF!" in moved else text[:len(text) - len(cells)] + moved

    return rewrite(formula, change)


def exportable(formula: str) -> str | None:
    """The formula as other programs read it; None when it is not a complete formula."""
    try:
        items = tokens(formula)
    except _Fail:
        return None
    depth = 0
    for _, text in items:
        depth += {"(": 1, ")": -1}.get(text, 0)
        if depth < 0:
            return None
    if depth or not items or (items[-1][0] == "op" and items[-1][1] not in (")", "%")):
        return None
    return rewrite(formula, lambda kind, text: "_xlfn." + text if kind == "name" and text.upper() == "CONCAT" else text)


def shift(formula: str, sheet_of_formula: str, edited_sheet: str, axis: str, at: int, count: int) -> str:
    """The formula after ``count`` rows/columns were inserted (negative: deleted) before index ``at``."""
    try:
        parts = [(m.lastgroup, m.group()) for m in _TOKEN.finditer(formula)]
    except re.error:
        return formula
    if "".join(t for _, t in parts) != formula:
        return formula  # not fully understood: leave it, it shows its own error

    limit = MAX_ROW if axis == "row" else MAX_COLUMN

    def moved(cell: str, is_end: bool) -> str | None:
        whole = re.fullmatch(r"(\$?)([A-Za-z]{1,3}|[0-9]{1,7})", cell)
        if whole:  # A:C or 3:5
            if whole[2].isdigit() != (axis == "row"):
                return cell
            value = place(int(whole[2]) if axis == "row" else column_index(whole[2]), is_end)
            return None if value < 1 else whole[1] + (str(value) if axis == "row" else column_name(value))
        col_abs, col, row_abs, row = _CELL.fullmatch(cell).groups()
        r, c = int(row), column_index(col)
        value = place(r if axis == "row" else c, is_end)
        if value < 1:
            return None
        r, c = (value, c) if axis == "row" else (r, value)
        return f"{col_abs}{column_name(c)}{row_abs}{r}"

    def place(value: int, is_end: bool) -> int:
        if count < 0 and at <= value < at - count:
            # inside the deleted span: a range shrinks to its edge, a single cell is lost
            return at - 1 if is_end else at
        return min(value + count, limit) if value >= at and value <= limit else value

    def lost(cells: list[str]) -> bool:
        values = []
        for cell in (c.replace("$", "") for c in cells):
            if cell.isdigit() or cell.isalpha():
                if cell.isdigit() != (axis == "row"):
                    return False
                values.append(int(cell) if cell.isdigit() else column_index(cell))
            else:
                values.append(split_ref(cell)[0 if axis == "row" else 1])
        return count < 0 and all(at <= v < at - count for v in values)

    out = []
    for kind, text in parts:
        if kind == "ref":
            sheet, cells = _sheet_and_cells(text)
            if (sheet or sheet_of_formula).lower() == edited_sheet.lower():
                ends = cells.split(":")
                new = [moved(cell, i == 1) for i, cell in enumerate(ends)]
                if lost(ends) or None in new:
                    text = "#REF!"
                else:
                    text = text[:len(text) - len(cells)] + ":".join(new)
        out.append(text)
    return "".join(out)


# ── parser ───────────────────────────────────────────────────────────────────

class _Range:
    """Values of a reference. ``rows`` may be cut to the used part of the sheet; ``shape`` is what was asked for and
    ``resize(rows, columns)`` reads another size from the same corner."""

    def __init__(self, rows: list[list[Any]], shape: tuple[int, int] | None = None,
                 resize: Callable[[int, int], list[list[Any]]] | None = None) -> None:
        self.rows = rows
        self.shape = shape or (len(rows), len(rows[0]) if rows else 0)
        self.resize = resize

    def flat(self) -> list[Any]:
        return [v for row in self.rows for v in row]


def _number(value: Any) -> float:
    if isinstance(value, _Range):
        if len(value.rows) == 1 and len(value.rows[0]) == 1:
            value = value.rows[0][0]
        else:
            raise _Fail(VALUE)
    if isinstance(value, Error):
        raise _Fail(value)
    if value is None or value == "":
        return 0.0
    if isinstance(value, bool):
        return float(value)
    if isinstance(value, (int, float)):
        return float(value)
    try:
        return float(str(value).strip())
    except ValueError:
        raise _Fail(VALUE) from None


def _scalar(value: Any) -> Any:
    if isinstance(value, _Range):
        if len(value.rows) == 1 and len(value.rows[0]) == 1:
            value = value.rows[0][0]
        else:
            raise _Fail(VALUE)
    if isinstance(value, Error):
        raise _Fail(value)
    return value


def _text(value: Any) -> str:
    value = _scalar(value)
    if value is None:
        return ""
    if isinstance(value, bool):
        return "TRUE" if value else "FALSE"
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value)


def _truth(value: Any) -> bool:
    value = _scalar(value)
    if isinstance(value, str):
        if value.upper() in ("TRUE", "FALSE"):
            return value.upper() == "TRUE"
        raise _Fail(VALUE)
    return bool(value)


def _numbers(args: list) -> list[float]:
    """The numbers of the arguments; text and blanks inside ranges are skipped, as spreadsheets do."""
    out = []
    for arg in args:
        if isinstance(arg, _Range):
            for v in arg.flat():
                if isinstance(v, Error):
                    raise _Fail(v)
                if isinstance(v, (int, float)) and not isinstance(v, bool):
                    out.append(float(v))
        else:
            out.append(_number(arg))
    return out


def _wildcard(pattern: str) -> re.Pattern | None:
    """``*`` and ``?`` with ``~`` as escape; None when the text has none of them."""
    if not re.search(r"[*?~]", pattern):
        return None
    out, i = "", 0
    while i < len(pattern):
        c = pattern[i]
        if c == "~" and i + 1 < len(pattern) and pattern[i + 1] in "*?~":
            i += 1
            out += re.escape(pattern[i])
        elif c == "*":
            out += "" if out.endswith(".*") else ".*"
        else:
            out += "." if c == "?" else re.escape(c)
        i += 1
    return re.compile(out, re.DOTALL)


def _matcher(criterion: Any) -> Callable[[Any], bool]:
    criterion = _scalar(criterion)
    text = _text(criterion)
    match = re.fullmatch(r"(<>|<=|>=|=|<|>)(.*)", text, re.DOTALL)
    op, rest = (match[1], match[2]) if match else ("=", text)
    try:
        wanted: Any = float(rest)
    except ValueError:
        wanted = rest.lower()
    pattern = _wildcard(wanted) if isinstance(wanted, str) and op in ("=", "<>") else None

    def test(value: Any) -> bool:
        if isinstance(value, Error):
            return False
        if pattern is not None:
            return (isinstance(value, str) and pattern.fullmatch(value.lower()) is not None) == (op == "=")
        if isinstance(wanted, float):
            if not isinstance(value, (int, float)) or isinstance(value, bool):
                return op == "<>"
            have: Any = float(value)
        else:
            have = "" if value is None else str(value).lower()
        return {"=": have == wanted, "<>": have != wanted, "<": have < wanted, "<=": have <= wanted,
                ">": have > wanted, ">=": have >= wanted}[op]

    return test


def _range(value: Any) -> _Range:
    if not isinstance(value, _Range):
        value = _Range([[value]])
    return value


def _sumif(args: list, how: str) -> float:
    area, test = _range(args[0]), _matcher(args[1])
    if how == "count":
        return float(sum(1 for a in area.flat() if test(a)))
    values = area
    if len(args) > 2:  # as large as the tested range, from its own first cell
        values = _range(args[2])
        size = (len(area.rows), len(area.rows[0]) if area.rows else 0)
        if values.resize:
            values = _Range(values.resize(*size))
    picked = [v for a, v in zip(area.flat(), values.flat()) if test(a)]
    for v in picked:
        if isinstance(v, Error):
            raise _Fail(v)
    numbers = [float(v) for v in picked if isinstance(v, (int, float)) and not isinstance(v, bool)]
    if how == "average":
        if not numbers:
            raise _Fail(DIV0)
        return sum(numbers) / len(numbers)
    return sum(numbers)


def _lookup_equal(a: Any, b: Any) -> bool:
    return _rank(a) == _rank(b)


def _digits(value: float) -> float:
    """Numbers are compared as spreadsheets do: at 15 digits."""
    return float(f"{value:.15g}") if math.isfinite(value) else value


def _rank(value: Any) -> tuple:
    """Order across types: numbers, then text, then truth values."""
    if isinstance(value, bool):
        return 2, float(value)
    if isinstance(value, (int, float)):
        return 0, _digits(float(value))
    return 1, str(value).lower()


def _ordered(a: Any, b: Any) -> tuple[tuple, tuple]:
    """Two values to compare; a blank is 0 beside a number, FALSE beside a truth value and "" beside text."""
    if a is None:
        a = "" if isinstance(b, str) else False if isinstance(b, bool) else 0.0
    if b is None:
        b = "" if isinstance(a, str) else False if isinstance(a, bool) else 0.0
    return _rank(a), _rank(b)


def _find(key: Any, values: list, kind: int) -> int:
    """Index of ``key``: exact (0), the last one not above it (1, ascending), the last one not below it (-1)."""
    wanted = _rank("" if key is None else key)
    if kind == 0:
        pattern = _wildcard(key.lower()) if isinstance(key, str) else None
        for i, value in enumerate(values):
            if value is None or isinstance(value, Error):
                continue
            if _rank(value) == wanted or (pattern and isinstance(value, str) and pattern.fullmatch(value.lower())):
                return i
        raise _Fail(NA)
    best = None
    for i, value in enumerate(values):
        if value is None or isinstance(value, Error) or _rank(value)[0] != wanted[0]:
            continue
        if (_rank(value) <= wanted) if kind > 0 else (_rank(value) >= wanted):
            best = i
        else:
            break
    if best is None:
        raise _Fail(NA)
    return best


def _vlookup(args: list) -> Any:
    key, table, col = _scalar(args[0]), _range(args[1]), int(_number(args[2]))
    approximate = _truth(args[3]) if len(args) > 3 else True
    if col < 1 or col > table.shape[1]:
        raise _Fail(REF)
    rows = [row for row in table.rows if row[0] is not None and not isinstance(row[0], Error)]
    at = _find(key, [row[0] for row in rows], 1 if approximate else 0)
    return rows[at][col - 1] if col <= len(rows[at]) else None


def _match(args: list) -> float:
    kind = _number(args[2]) if len(args) > 2 else 1.0
    return float(_find(_scalar(args[0]), _range(args[1]).flat(), (kind > 0) - (kind < 0)) + 1)


def _index(args: list) -> Any:
    table = _range(args[0])
    row = int(_number(args[1]))
    col = int(_number(args[2])) if len(args) > 2 else 1
    if table.shape[0] == 1 and len(args) == 2:
        row, col = 1, row
    if not (1 <= row <= table.shape[0] and 1 <= col <= table.shape[1]):
        raise _Fail(REF)
    return table.rows[row - 1][col - 1] if row <= len(table.rows) and col <= len(table.rows[0]) else None


def _round(args: list) -> float:
    value, digits = _number(args[0]), int(_number(args[1])) if len(args) > 1 else 0
    factor = 10.0 ** max(-12, min(12, digits))
    return math.floor(abs(value) * factor + 0.5 + 1e-9) / factor * (1 if value >= 0 else -1)


def _sumproduct(args: list) -> float:
    areas = [_range(a) for a in args]
    if len({a.shape for a in areas}) != 1:
        raise _Fail(VALUE)
    for value in (v for a in areas for v in a.flat()):
        if isinstance(value, Error):
            raise _Fail(value)
    height = min(len(a.rows) for a in areas)
    width = min(len(a.rows[0]) if a.rows else 0 for a in areas)  # beyond the used part everything is blank
    return sum(math.prod(float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else 0.0
                         for v in (a.rows[r][c] for a in areas)) for r in range(height) for c in range(width))


def _joined(parts: Any) -> str:
    out = ""
    for part in parts:
        out += part
        if len(out) > MAX_TEXT:
            raise _Fail(VALUE)
    return out


def _side(args: list, right: bool) -> str:
    text, count = _text(args[0]), int(_number(args[1])) if len(args) > 1 else 1
    if count < 0:
        raise _Fail(VALUE)
    return (text[len(text) - count:] if count < len(text) else text) if right else text[:count]


def _product(args: list) -> float:
    numbers = _numbers(args)
    return math.prod(numbers) if numbers else 0.0


def _average(args: list) -> float:
    numbers = _numbers(args)
    if not numbers:
        raise _Fail(DIV0)
    return sum(numbers) / len(numbers)


def _mod(args: list) -> float:
    divisor = _number(args[1])
    if divisor == 0:
        raise _Fail(DIV0)
    return _number(args[0]) % divisor


def _sqrt(args: list) -> float:
    value = _number(args[0])
    if value < 0:
        raise _Fail(NUM)
    return math.sqrt(value)


def _power(base: float, exponent: float) -> float:
    try:
        result = base ** exponent
    except (OverflowError, ZeroDivisionError):
        raise _Fail(NUM) from None
    if isinstance(result, complex):
        raise _Fail(NUM)
    return result


FUNCTIONS: dict[str, Callable[[list], Any]] = {
    "SUM": lambda a: sum(_numbers(a)),
    "AVERAGE": _average,
    "MIN": lambda a: min(_numbers(a), default=0.0),
    "MAX": lambda a: max(_numbers(a), default=0.0),
    "MEDIAN": lambda a: statistics.median(_numbers(a) or [0.0]),
    "PRODUCT": _product,
    "COUNT": lambda a: float(sum(1 for x in a for v in _range(x).flat()
                                 if isinstance(v, (int, float)) and not isinstance(v, bool))),
    "COUNTA": lambda a: float(sum(1 for x in a for v in _range(x).flat() if v not in (None, ""))),
    "AND": lambda a: all([_truth(v) for x in a for v in _range(x).flat() if v not in (None, "")]),
    "OR": lambda a: any([_truth(v) for x in a for v in _range(x).flat() if v not in (None, "")]),
    "NOT": lambda a: not _truth(a[0]),
    "ROUND": _round,
    "ABS": lambda a: abs(_number(a[0])),
    "INT": lambda a: float(math.floor(_number(a[0]))),
    "MOD": _mod,
    "SQRT": _sqrt,
    "POWER": lambda a: _power(_number(a[0]), _number(a[1])),
    "SUMIF": lambda a: _sumif(a, "sum"),
    "COUNTIF": lambda a: _sumif(a, "count"),
    "AVERAGEIF": lambda a: _sumif(a, "average"),
    "SUMPRODUCT": _sumproduct,
    "VLOOKUP": _vlookup,
    "MATCH": _match,
    "INDEX": _index,
    "LEN": lambda a: float(len(_text(a[0]))),
    "UPPER": lambda a: _text(a[0]).upper(),
    "LOWER": lambda a: _text(a[0]).lower(),
    "TRIM": lambda a: " ".join(_text(a[0]).split()),
    "LEFT": lambda a: _side(a, False),
    "RIGHT": lambda a: _side(a, True),
    "MID": lambda a: _text(a[0])[max(int(_number(a[1])) - 1, 0):max(int(_number(a[1])) - 1 + int(_number(a[2])), 0)],
    "CONCAT": lambda a: _joined(_text(v) for x in a for v in _range(x).flat()),
    "CONCATENATE": lambda a: _joined(_text(x) for x in a),
    "TODAY": lambda a: float((datetime.date.today() - datetime.date(1899, 12, 30)).days),
}


class _Parser:
    def __init__(self, items: list, resolve: Callable[[str | None, str], Any]) -> None:
        self.items, self.at, self.resolve, self.depth = items, 0, resolve, 0

    def peek(self) -> str:
        return self.items[self.at][1] if self.at < len(self.items) else ""

    def take(self) -> tuple[str, str]:
        if self.at >= len(self.items):
            raise _Fail(VALUE)
        self.at += 1
        return self.items[self.at - 1]

    def expect(self, text: str) -> None:
        if self.take()[1] != text:
            raise _Fail(VALUE)

    def compare(self) -> Any:
        left = self.concat()
        while self.peek() in ("=", "<>", "<", "<=", ">", ">="):
            op = self.take()[1]
            a, b = _scalar(left), _scalar(self.concat())
            a, b = _ordered(a, b)
            left = {"=": a == b, "<>": a != b, "<": a < b, "<=": a <= b, ">": a > b, ">=": a >= b}[op]
        return left

    def concat(self) -> Any:
        left = self.add()
        while self.peek() == "&":
            self.take()
            left = _joined((_text(left), _text(self.add())))
        return left

    def add(self) -> Any:
        left = self.multiply()
        while self.peek() in ("+", "-"):
            op = self.take()[1]
            a, b = _number(left), _number(self.multiply())
            left = a + b if op == "+" else a - b
        return left

    def multiply(self) -> Any:
        left = self.power()
        while self.peek() in ("*", "/"):
            op = self.take()[1]
            a, b = _number(left), _number(self.power())
            if op == "/" and b == 0:
                raise _Fail(DIV0)
            left = a * b if op == "*" else a / b
        return left

    def power(self) -> Any:
        left = self.unary()
        while self.peek() == "^":
            self.take()
            left = _power(_number(left), _number(self.unary()))
        return left

    def unary(self) -> Any:
        self.depth += 1
        if self.depth > MAX_DEPTH:
            raise _Fail(VALUE)
        try:
            if self.peek() in ("-", "+"):
                sign = self.take()[1]
                value = _number(self.unary())
                return -value if sign == "-" else value
            value = self.atom()
            while self.peek() == "%":
                self.take()
                value = _number(value) / 100
            return value
        finally:
            self.depth -= 1

    def atom(self) -> Any:
        kind, text = self.take()
        if kind == "num":
            return float(text)
        if kind == "str":
            return text[1:-1].replace('""', '"')
        if kind == "err":
            raise _Fail(Error(text))
        if kind == "ref":
            sheet, cells = _sheet_and_cells(text)
            return self.resolve(sheet, cells.replace("$", "").upper())
        if kind == "name":
            upper = text.upper()
            if upper in ("TRUE", "FALSE"):
                return upper == "TRUE"
            if self.peek() != "(":
                raise _Fail(NAME)
            self.take()
            if upper in ("IF", "IFERROR"):
                return self.conditional(upper)
            args = []
            if self.peek() != ")":
                args.append(self.compare())
                while self.peek() in (",", ";"):
                    self.take()
                    args.append(self.compare())
            self.expect(")")
            function = FUNCTIONS.get(upper)
            if function is None:
                raise _Fail(NAME)
            try:
                return function(args)
            except (IndexError, TypeError):
                raise _Fail(VALUE) from None
        if text == "(":
            value = self.compare()
            self.expect(")")
            return value
        raise _Fail(VALUE)

    def skip_argument(self) -> None:
        depth = 0
        while self.at < len(self.items):
            text = self.peek()
            if depth == 0 and text in (",", ";", ")"):
                return
            depth += {"(": 1, ")": -1}.get(text, 0)
            self.at += 1

    def conditional(self, name: str) -> Any:
        """IF and IFERROR evaluate only the branch they take."""
        start = self.at
        error = None
        try:
            first = self.compare()
            if name == "IFERROR":
                first = _scalar(first)
        except _Fail as fail:
            if name == "IF":
                raise
            error = fail.error
            self.at = start
            self.skip_argument()
        branches = []
        if name == "IF":
            take = 0 if _truth(first) else 1
        else:
            take = 0 if error else -1
        while self.peek() in (",", ";"):
            self.take()
            if len(branches) == take:
                branches.append(self.compare())
            else:
                self.skip_argument()
                branches.append(None)
        self.expect(")")
        if name == "IFERROR":
            return first if error is None else (branches[0] if branches else "")
        return branches[take] if take < len(branches) else False


def evaluate(formula: str, resolve: Callable[[str | None, str], Any]) -> Any:
    """``formula`` without the leading ``=``. ``resolve(sheet, "A1" or "A1:B3")`` gives a value or a range."""
    try:
        parser = _Parser(tokens(formula), resolve)
        value = parser.compare()
        if parser.at != len(parser.items):
            return VALUE
        value = _scalar(value)
        if isinstance(value, float) and not math.isfinite(value):
            return NUM
        return value
    except _Fail as fail:
        return fail.error
    except RecursionError:
        return VALUE
    except (ValueError, OverflowError, ZeroDivisionError):
        return VALUE


def as_range(rows: list[list[Any]], shape: tuple[int, int] | None = None,
             resize: Callable[[int, int], list[list[Any]]] | None = None) -> _Range:
    return _Range(rows, shape, resize)
