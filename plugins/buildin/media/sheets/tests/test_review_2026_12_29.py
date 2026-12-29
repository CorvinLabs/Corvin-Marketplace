"""The findings of the adversarial review of 1.0.0, each held by a test that failed before its fix."""
from __future__ import annotations

import csv
import datetime
import shutil
import subprocess
import sys
import time
import zipfile
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from sheets import charts, files, model  # noqa: E402

openpyxl = pytest.importorskip("openpyxl")
ROWS = [[10, "low", "Apple", "", 2], [20, "mid", "Apricot", 10, 0.5], [30, "high", "Pear", 4, "x"]]


def make(tmp_path: Path, *ops: dict) -> tuple[Path, dict]:
    path = tmp_path / "workbook.json"
    model.save(path, model.new_workbook("Test"))
    return path, model.apply(path, list(ops), "user", 0)


def shown(book: dict, cell: str, sheet: int = 0) -> str:
    return model.view(book)["sheets"][sheet]["cells"][cell]["text"]


FORMULAS = {
    "AVERAGE(D1,D2)": "10", "MIN(D1,D2)": "10", "PRODUCT(D1,D2)": "10", "PRODUCT(D1)": "0", "SUM(C1,A1)": "10",
    'COUNTIF(C1:C3,"Ap*")': "2", 'COUNTIF(C1:C3,"?ear")': "1", 'COUNTIF(C1:C3,"<>Ap*")': "1",
    'SUMIF(C1:C3,"A*",A1:A3)': "30", 'SUMIF(A1:A3,">10",A1)': "50", 'SUMIF(A1:A3,">10",D1)': "14",
    'RIGHT("abc",0)': "", 'RIGHT("abc",2)': "bc", "0.1+0.2=0.3": "TRUE", '5="5"': "FALSE", '"10">9': "TRUE",
    "VLOOKUP(25,A1:B3,2)": "mid", "VLOOKUP(20,A1:B3,2,FALSE)": "mid", 'VLOOKUP("Ap*",C1:D3,2,FALSE)': "",
    "MATCH(25,A1:A3)": "2", "MATCH(20,A1:A3,0)": "2", "MATCH(5,A1:A3,1)": "#N/A", "SUM(A:A)": "60", "SUM(1:1)": "12",
    "SUMPRODUCT(A1:A3,D1:D3)": "320", "D1=0": "TRUE", 'D1=""': "TRUE", "-2^2": "4", "COUNT(A1:E3)": "7",
}


@pytest.mark.parametrize("formula", FORMULAS)
def test_results(tmp_path, formula):
    _, book = make(tmp_path, {"op": "set_rows", "rows": ROWS}, {"op": "set_cells", "cells": {"H9": "=" + formula}})
    assert shown(book, "H9") == FORMULAS[formula]


@pytest.mark.skipif(not shutil.which("soffice"), reason="LibreOffice is not installed")
def test_libreoffice_computes_the_same(tmp_path):
    extra = ["TEXT(2.5,\"0\")", "E1+30-E1", "E2-E1", "MAX(E1:E2)-E1", "CONCAT(A1,A2)", "SUM(A1;A2)", "SUM(D1:D10000)"]
    cells = {f"H{i}": "=" + f for i, f in enumerate([*FORMULAS, *extra], 1)}
    _, book = make(tmp_path, {"op": "set_rows", "rows": ROWS}, {"op": "set_cells", "cells": cells},
                   {"op": "set_cells", "cells": {"E1": "2026-01-01", "E2": "2026-03-01"}})
    files.export_xlsx(book, tmp_path / "w.xlsx")
    subprocess.run(["soffice", f"-env:UserInstallation={(tmp_path / 'p').as_uri()}", "--headless", "--convert-to",
                    "csv", "--outdir", str(tmp_path), str(tmp_path / "w.xlsx")], check=True, capture_output=True,
                   timeout=120)
    theirs = [row[7] for row in csv.reader((tmp_path / "w.csv").open(encoding="utf-8"))]
    local = {"WAHR": "TRUE", "FALSCH": "FALSE", "#NV": "#N/A"}  # LibreOffice answers in the language of this computer
    theirs = [local.get(t, t) for t in theirs]
    mine = [shown(book, f"H{i}") for i in range(1, len(cells) + 1)]
    differ = {f: (m, t) for f, m, t in zip([*FORMULAS, *extra], mine, theirs)
              if m != t and not f.startswith(("TEXT", 'VLOOKUP("Ap*"'))}  # not offered here; a blank cell shows as 0 there
    assert differ == {}


def test_errors_inside_a_range_are_not_swallowed(tmp_path):
    _, book = make(tmp_path, {"op": "set_cells", "cells": {
        "A1": "=1/0", "A2": 2, "B1": "=SUMPRODUCT(A1:A2)", "B2": '=SUMIF(A1:A2,">0")', "B3": "=SUMIF(C1:C2,\"\",A1:A2)"}})
    assert shown(book, "B1") == "#DIV/0!" and shown(book, "B2") == "2" and shown(book, "B3") == "#DIV/0!"


def test_a_long_running_balance_is_no_cycle_and_a_large_sheet_is_quick(tmp_path):
    count = 5000
    rows = [[1, "=A1" if i == 1 else f"=C{i - 1}+A{i}", f"=B{i}", f"=SUM(A$1:A{i})"] for i in range(1, count + 1)]
    _, book = make(tmp_path, {"op": "add_sheet", "name": "Data"}, {"op": "set_cells", "cells": {"A1": f"=Data!B{count}"}},
                   {"op": "set_rows", "sheet": "Data", "rows": rows})
    start = time.monotonic()
    values = model.calculate(book)
    assert time.monotonic() - start < 40  # 12.5 million cells read; about 7 s on an idle machine
    assert values[book["sheets"][0]["sheet_id"]]["A1"] == count
    assert values[book["sheets"][1]["sheet_id"]][f"D{count}"] == count


def test_dates_are_numbers(tmp_path):
    _, book = make(tmp_path, {"op": "set_cells", "cells": {
        "A1": "2026-01-01", "A2": "2026-03-01", "B1": "=A2-A1", "B2": "=A1+30", "B3": "=MAX(A1:A2)", "C1": "=TODAY()"}},
        {"op": "set_style", "range": "B2:B3", "style": {"format": "date"}})
    assert [shown(book, c) for c in ("A1", "B1", "B2", "B3")] == ["2026-01-01", "59", "2026-01-31", "2026-03-01"]
    assert shown(book, "C1") == datetime.date.today().isoformat()
    assert model.view(book)["sheets"][0]["cells"]["A1"]["input"] == "2026-01-01"
    old = {**book, "sheets": [{**book["sheets"][0], "cells": {"A1": {"v": "2026-01-01", "style": {"format": "date"}},
                                                              "A2": {"f": "A1+1"}}}]}
    assert shown(old, "A2") == "46024"  # a workbook of the first release


def test_currencies_and_times_survive_an_import(tmp_path):
    source = openpyxl.Workbook()
    sheet = source.active
    for cell, value, pattern in (("A1", 100, '"$"#,##0.00'), ("A2", 100, "[$£-809]#,##0.00"), ("A3", 100, "#,##0.00 €"),
                                 ("A4", datetime.datetime(2026, 1, 5, 14, 30), "[$-409]yyyy-mm-dd hh:mm"),
                                 ("A5", datetime.time(14, 30), "hh:mm")):
        sheet[cell], sheet[cell].number_format = value, pattern
    source.save(tmp_path / "in.xlsx")
    book, report = files.import_xlsx(tmp_path / "in.xlsx", "x")
    assert [shown(book, f"A{i}") for i in range(1, 6)] == ["$100.00", "£100.00", "100.00 €", "2026-01-05 14:30", "14:30"]
    assert report == []
    files.export_xlsx(book, tmp_path / "out.xlsx")
    again = openpyxl.load_workbook(tmp_path / "out.xlsx").active
    assert again["A4"].value == datetime.datetime(2026, 1, 5, 14, 30) and "$" in again["A1"].number_format


@pytest.mark.parametrize("text,expected", [
    ("a;b\n1.234;1.250,00\n12.000;3,5\n", [["1234", "1250"], ["12000", "3.5"]]),
    ("a;b\n1.234;x\n12.000;y\n", [["1234", "x"], ["12000", "y"]]),
    ("a;b\n1.5;x\n1.234;y\n", [["1.5", "x"], ["1.234", "y"]]),
    ("a,b\n1.234,'tis\n", [["1.234", "'tis"]]),
])
def test_csv_numbers(tmp_path, text, expected):
    (tmp_path / "in.csv").write_text(text, encoding="utf-8")
    book, _ = files.import_csv(tmp_path / "in.csv", "x")
    sheet = book["sheets"][0]["sheet_id"]
    assert [[c.replace(",", "") if c[:1].isdigit() else c for c in row] for row in model.table(book, sheet)[1:]] == expected


def test_no_digit_is_lost_and_halves_round_away_from_zero(tmp_path):
    _, book = make(tmp_path, {"op": "set_rows", "rows": [[123456789.12, 12345678901.5, 2.5, 0.125, -0.125]]},
                   {"op": "set_style", "range": "C1", "style": {"format": "integer"}},
                   {"op": "set_style", "range": "D1:E1", "style": {"format": "number"}})
    assert [shown(book, c) for c in ("A1", "B1", "C1", "D1", "E1")] == ["123456789.12", "12345678901.5", "3", "0.13", "-0.13"]
    files.export_csv(book, tmp_path / "o.csv")
    assert (tmp_path / "o.csv").read_text(encoding="utf-8-sig").strip() == "123456789.12,12345678901.5,2.5,0.125,-0.125"


def test_sheet_names_in_formulas(tmp_path):
    path, book = make(tmp_path, {"op": "add_sheet", "name": "S"}, {"op": "set_cells", "cells": {"A3": 7, "A4": 1}},
                      {"op": "set_cells", "sheet": "S", "cells": {"A1": '=Sheet1!A3*2&"see Sheet1!A3"'}})
    for name in ("Umsätze", "Q1", "It's 2026"):
        book = model.apply(path, [{"op": "rename_sheet", "sheet": book["sheets"][0]["sheet_id"], "name": name}], "user")
        assert shown(book, "A1", 1) == "14see Sheet1!A3", name
    book = model.apply(path, [{"op": "rename_sheet", "sheet": book["sheets"][0]["sheet_id"], "name": "Q1 2026"},
                              {"op": "set_cells", "sheet": "S", "cells": {"B1": 2, "B2": 1, "C1": "='Q1 2026'!A3+B1", "C2": "=B2"}},
                              {"op": "sort", "sheet": "S", "range": "B1:C2", "column": "B"}], "user")
    assert book["sheets"][1]["cells"]["C2"]["f"] == "'Q1 2026'!A3+B2"


def test_ranges_to_the_last_row_and_whole_columns_survive_an_insert(tmp_path):
    path, _ = make(tmp_path, {"op": "set_rows", "rows": [[1], [2], [3]]},
                   {"op": "set_cells", "cells": {"C1": "=SUM(A2:A10000)", "C2": "=SUM(A:A)+A3"}})
    cells = model.apply(path, [{"op": "insert_rows", "at": 1}], "user")["sheets"][0]["cells"]
    assert (cells["C2"]["f"], cells["C3"]["f"]) == ("SUM(A3:A10000)", "SUM(A:A)+A4")
    cells = model.apply(path, [{"op": "insert_cols", "at": 1}], "user")["sheets"][0]["cells"]
    assert cells["D3"]["f"] == "SUM(B:B)+B4"


def test_exported_formulas_are_ones_other_programs_read(tmp_path):
    _, book = make(tmp_path, {"op": "set_cells", "cells": {"A1": "=SUM(1;2)", "A2": "=CONCAT(1,2)", "A3": "=1+", "A4": "=_xlfn.CONCAT(3,4)"}})
    files.export_xlsx(book, tmp_path / "o.xlsx")
    sheet = openpyxl.load_workbook(tmp_path / "o.xlsx").active
    assert [sheet[c].value for c in ("A1", "A2", "A3", "A4")] == ["=SUM(1,2)", "=_xlfn.CONCAT(1,2)", "=1+", "=_xlfn.CONCAT(3,4)"]
    assert sheet["A3"].data_type == "s" and shown(book, "A4") == "34"


def test_small_files_cannot_fill_the_memory(tmp_path):
    source = openpyxl.Workbook()
    for i in range(3):
        source.create_sheet(f"s{i}")["GR10000"] = 1
    source.save(tmp_path / "far.xlsx")
    start = time.monotonic()
    files.import_xlsx(tmp_path / "far.xlsx", "x")
    assert time.monotonic() - start < 5
    with zipfile.ZipFile(tmp_path / "bomb.xlsx", "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("xl/worksheets/sheet1.xml", "<c r='A1'/>" * 300_000)
    with pytest.raises(model.WorkbookError, match="more than"):
        files.import_xlsx(tmp_path / "bomb.xlsx", "x")
    chain = {"A1": "=\"" + "x" * 1000 + "\"", **{f"A{i}": f"=CONCAT({','.join([f'A{i - 1}'] * 20)})" for i in range(2, 6)}}
    _, book = make(tmp_path, {"op": "set_cells", "cells": chain})
    assert shown(book, "A5") == "#VALUE!"


def test_what_is_cut_is_reported(tmp_path):
    (tmp_path / "in.csv").write_text("a,b\n" + "x" * 6000 + ",1\n", encoding="utf-8")
    assert "5000 characters" in files.import_csv(tmp_path / "in.csv", "x")[1][0]


def test_bad_values_are_refused_and_a_chart_without_numbers_goes(tmp_path):
    path, _ = make(tmp_path, {"op": "set_rows", "rows": [["a", "b"], ["x", 1], ["y", 2]]},
                   {"op": "add_chart", "range": "A1:B3", "type": "pie"})
    for bad in ({"op": "freeze", "rows": 1.0}, {"op": "set_cells", "cells": {"A1": 10 ** 400}}, {"op": "add_sheet", "name": "a\x01"}):
        with pytest.raises(model.WorkbookError):
            model.apply(path, [bad], "user")
    assert model.apply(path, [{"op": "delete_cols", "at": 2}], "user")["sheets"][0]["charts"] == []
    assert charts.table_png([["a"]]).startswith(b"\x89PNG")


def test_copy_and_move_carry_style_and_shift_references_like_a_spreadsheet(tmp_path):
    path = tmp_path / "workbook.json"
    model.save(path, model.new_workbook("T"))

    def cells(*ops):
        return model.apply(path, list(ops), "user", 0)["sheets"][0]["cells"]

    out = cells({"op": "set_cells", "cells": {"A1": "1", "A2": "2", "B1": "=A1*$A$1"}},
                {"op": "set_style", "range": "B1", "style": {"bold": True}},
                {"op": "copy_range", "range": "B1", "to": "B2:B4"})
    assert [out[f"B{n}"]["f"] for n in (2, 3, 4)] == ["A2*$A$1", "A3*$A$1", "A4*$A$1"] and out["B4"]["style"] == {"bold": True}
    out = cells({"op": "copy_range", "range": "B1", "to": "C1"}, {"op": "copy_range", "range": "B2", "to": "A5"})
    assert out["C1"]["f"] == "B1*$A$1" and out["A5"]["f"] == "#REF!*$A$1"
    out = cells({"op": "copy_range", "range": "B1:B2", "to": "D3", "move": True})
    assert "B1" not in out and [out["D3"]["f"], out["D4"]["f"]] == ["A1*$A$1", "A2*$A$1"]


def test_ten_thousand_plain_formulas_take_no_noticeable_time(tmp_path):
    count = model.MAX_ROWS
    _, book = make(tmp_path, {"op": "set_rows", "at": "A1", "rows": [[i, f"=A{i}*2+1"] for i in range(1, count + 1)]})
    start = time.monotonic()
    model.calculate(book)
    assert time.monotonic() - start < 4  # 0.2 s on an idle machine, 9 s before the fix
