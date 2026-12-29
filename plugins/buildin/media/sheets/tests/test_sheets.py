"""Formulas, ops, .xlsx/.csv and charts of the sheets plugin."""
from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from sheets import charts, files, formulas, model, templates  # noqa: E402

pytest.importorskip("openpyxl")


def make(tmp_path: Path, ops: list, actor: str = "user") -> tuple[Path, dict]:
    path = tmp_path / "workbook.json"
    model.save(path, model.new_workbook("Test"))
    return path, model.apply(path, ops, actor, 0)


def shown(workbook: dict, cell: str, sheet: int = 0) -> str:
    return model.view(workbook)["sheets"][sheet]["cells"][cell]["text"]


DATA = [["Item", "Qty", "Price", "Total"], ["Apple", 3, 2, "=B2*C2"], ["Pear", 1, 5, "=B3*C3"],
        ["Plum", 4, 1, "=B4*C4"]]


@pytest.mark.parametrize("formula,expected", [
    ("=SUM(D2:D4)", "15"), ("=AVERAGE(B2:B4)", "2.66666666667"), ("=MAX(B2:B4)-MIN(B2:B4)", "3"),
    ("=IF(B2>2,\"many\",\"few\")", "many"), ("=IFERROR(1/0,\"none\")", "none"), ("=1/0", "#DIV/0!"),
    ("=VLOOKUP(\"pear\",A2:D4,3,FALSE)", "5"), ("=INDEX(A2:A4,MATCH(4,B2:B4,0))", "Plum"),
    ("=SUMIF(B2:B4,\">1\",D2:D4)", "10"), ("=COUNTIF(A2:A4,\"Apple\")", "1"),
    ("=ROUND(2.675,2)&\" EUR\"", "2.68 EUR"), ("=SUMPRODUCT(B2:B4,C2:C4)", "15"), ("=NOPE(1)", "#NAME?"),
    ("=A2&\" \"&LEN(A2)", "Apple 5"), ("=-2^2+10%", "4.1"), ("=COUNTA(A1:A9)", "4"),
])
def test_formulas(tmp_path, formula, expected):
    _, book = make(tmp_path, [{"op": "set_rows", "rows": DATA}, {"op": "set_cells", "cells": {"F1": formula}}])
    assert shown(book, "F1") == expected


def test_cycles_and_long_chains(tmp_path):
    cells = {"A1": "=B1", "B1": "=A1", "C1": 1, **{f"C{i}": f"=C{i - 1}+1" for i in range(2, 3000)}}
    _, book = make(tmp_path, [{"op": "set_cells", "cells": cells}])
    assert shown(book, "A1") == "#CYCLE!" and shown(book, "C2999") == "2999"


def test_rows_and_columns_move_references(tmp_path):
    path, book = make(tmp_path, [{"op": "set_rows", "rows": DATA},
                                 {"op": "set_cells", "cells": {"F1": "=SUM(D2:D4)"}}])
    book = model.apply(path, [{"op": "insert_rows", "at": 2, "count": 1}], "user")
    assert book["sheets"][0]["cells"]["F1"]["f"] == "SUM(D3:D5)" and shown(book, "F1") == "15"
    book = model.apply(path, [{"op": "delete_rows", "at": 4}], "user")
    assert book["sheets"][0]["cells"]["F1"]["f"] == "SUM(D3:D4)" and shown(book, "F1") == "10"
    book = model.apply(path, [{"op": "delete_cols", "at": 2}], "user")
    assert book["sheets"][0]["cells"]["C3"]["f"] == "#REF!*B3"


def test_sheets_rename_sort_and_undo(tmp_path):
    path, book = make(tmp_path, [{"op": "set_rows", "rows": DATA}, {"op": "add_sheet", "name": "Sum"},
                                 {"op": "set_cells", "sheet": "Sum", "cells": {"A1": "=SUM(Sheet1!D2:D4)"}}])
    book = model.apply(path, [{"op": "rename_sheet", "sheet": "Sheet1", "name": "My data"}], "user")
    assert book["sheets"][1]["cells"]["A1"]["f"] == "SUM('My data'!D2:D4)" and shown(book, "A1", 1) == "15"
    book = model.apply(path, [{"op": "sort", "sheet": "My data", "range": "A2:D4", "column": "B"}], "user")
    assert [shown(book, f"A{i}") for i in (2, 3, 4)] == ["Pear", "Apple", "Plum"]
    assert [shown(book, f"D{i}") for i in (2, 3, 4)] == ["5", "6", "4"]
    assert shown(model.undo(path), "A2") == "Apple" and shown(model.redo(path), "A2") == "Pear"


def test_agent_cannot_overwrite_the_person_with_a_stale_version(tmp_path):
    path, book = make(tmp_path, [{"op": "set_cells", "cells": {"A1": "mine"}}])
    change = [{"op": "set_cells", "cells": {"A1": "theirs"}}]
    with pytest.raises(model.WorkbookError, match="run show again"):
        model.apply(path, change, "agent", 0)
    assert shown(model.apply(path, change, "agent", book["version"]), "A1") == "theirs"


def test_bad_input_leaves_everything_as_it_was(tmp_path):
    path, book = make(tmp_path, [{"op": "set_cells", "cells": {"A1": "keep"}}])
    for bad in ({"op": "set_cells", "cells": {"ZZZ1": 1}}, {"op": "set_cells", "cells": {"A1": "a\x00"}},
                {"op": "add_chart", "range": "A1:A2"}, {"op": "delete_sheet"}, {"op": "set_style", "range": "A1",
                                                                                 "style": {"fill": "red"}}):
        with pytest.raises(model.WorkbookError):
            model.apply(path, [{"op": "set_title", "title": "changed"}, bad], "user")
    assert model.load(path) == {**book}


def test_xlsx_round_trip_keeps_formulas_styles_and_is_deterministic(tmp_path):
    path, book = make(tmp_path, templates.ops("budget", "de") + [
        {"op": "set_cells", "cells": {"F1": "'=not a formula"}}, {"op": "set_width", "column": "B", "width": 140}])
    first = files.export_xlsx(book, tmp_path / "a.xlsx")
    assert first["sha256"] == files.export_xlsx(book, tmp_path / "b.xlsx")["sha256"]
    again, left_out = files.import_xlsx(tmp_path / "a.xlsx", "Back")
    cells = again["sheets"][0]["cells"]
    assert cells["D2"]["f"] == "B2-C2" and cells["B2"]["style"]["format"] == "currency" and cells["A1"]["style"]["bold"]
    assert cells["F1"]["v"] == "=not a formula" and "f" not in cells["F1"]
    assert left_out == ["charts"] and again["sheets"][0]["freeze"] == 1


@pytest.mark.skipif(not (shutil.which("soffice")), reason="LibreOffice is not installed")
def test_libreoffice_computes_the_exported_formulas(tmp_path):
    _, book = make(tmp_path, [{"op": "set_rows", "rows": DATA},
                              {"op": "set_cells", "cells": {"F1": "=SUMIF(B2:B4,\">1\",D2:D4)"}},
                              {"op": "add_chart", "range": "A1:B4", "type": "pie"}])
    files.export_xlsx(book, tmp_path / "w.xlsx")
    subprocess.run(["soffice", f"-env:UserInstallation={(tmp_path / 'p').as_uri()}", "--headless", "--convert-to",
                    "csv", "--outdir", str(tmp_path), str(tmp_path / "w.xlsx")], check=True, capture_output=True,
                   timeout=120)
    assert (tmp_path / "w.csv").read_text().splitlines()[0].split(",")[5] == "10"


def test_csv_in_and_out(tmp_path):
    source = tmp_path / "de.csv"
    source.write_bytes("Name;Betrag;Notiz\r\nMüller;1.234,50;=cmd()\r\n".encode("cp1252"))
    book, _ = files.import_csv(source, "DE")
    cells = book["sheets"][0]["cells"]
    assert cells["A2"]["v"] == "Müller" and cells["B2"]["v"] == 1234.5
    assert cells["C2"]["v"] == "=cmd()" and "f" not in cells["C2"]
    files.export_csv(book, tmp_path / "out.csv")
    text = (tmp_path / "out.csv").read_text(encoding="utf-8-sig")
    assert "Müller,1234.5,'=cmd()" in text


def test_pictures_of_charts_and_ranges(tmp_path):
    for kind in ("bar", "line", "pie"):
        folder = tmp_path / kind
        folder.mkdir()
        _, book = make(folder, [{"op": "set_rows", "rows": DATA},
                                {"op": "add_chart", "range": "A1:C4", "type": kind, "title": "T"}])
        assert charts.chart_png(book, book["sheets"][0]["charts"][0]["chart_id"]).startswith(b"\x89PNG")
    assert charts.table_png(model.table(book, "Sheet1", "A1:D4")).startswith(b"\x89PNG")


def test_every_template(tmp_path):
    for name in templates.TEMPLATES:
        for lang in ("de", "en"):
            folder = tmp_path / f"{name}{lang}"
            folder.mkdir()
            _, book = make(folder, templates.ops(name, lang) or [{"op": "set_title", "title": "x"}])
            assert model.warnings(book) == []
            files.export_xlsx(book, folder / "t.xlsx")


def test_column_names():
    assert [formulas.column_name(i) for i in (1, 26, 27, 200)] == ["A", "Z", "AA", "GR"]
