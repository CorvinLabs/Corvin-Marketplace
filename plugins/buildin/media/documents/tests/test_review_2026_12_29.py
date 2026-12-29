"""The findings of the adversarial review of 1.0.0, each held by a test that failed before its fix."""
from __future__ import annotations

import io
import re
import sys
import time
import zipfile
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

docx = pytest.importorskip("docx")

from documents import export, importer, inline, model  # noqa: E402
from docx.oxml import parse_xml  # noqa: E402
from docx.oxml.ns import nsdecls, qn  # noqa: E402


def make(tmp_path: Path, *ops: dict, actor: str = "user") -> tuple[Path, dict]:
    path = tmp_path / "document.json"
    model.save(path, model.new_document("Test"))
    return path, model.apply(path, list(ops), actor, 0)


def paragraph(text: str) -> dict:
    return {"op": "add_block", "block": {"type": "paragraph", "text": text}}


@pytest.mark.parametrize("text", [
    "5*3*2 = 30", "Signature: ______________________ Date: ____________", "snake_case_name and a_b", "2 * 3 * 4", "a ~~ b", "[x](y)"])
def test_ordinary_text_is_not_markup(tmp_path, text):
    path, document = make(tmp_path, paragraph(text))
    export.export(document, path, tmp_path / "o.docx")
    assert docx.Document(str(tmp_path / "o.docx")).paragraphs[0].text == text


def test_markup_escapes_and_links():
    assert list(inline.spans("a **b** *c* ***d*** __e__ ~~f~~ `g*`")) == [
        ("a ", frozenset(), None), ("b", {"b"}, None), (" ", frozenset(), None), ("c", {"i"}, None), (" ", frozenset(), None),
        ("d", {"b", "i"}, None), (" ", frozenset(), None), ("e", {"u"}, None), (" ", frozenset(), None), ("f", {"s"}, None),
        (" ", frozenset(), None), ("g*", {"c"}, None)]
    assert list(inline.spans("[Wiki](https://x.org/Berlin_(city))!"))[0] == ("Wiki", frozenset(), "https://x.org/Berlin_(city)")
    for text in ("**bold**", "__init__", "a\\*b", "`x`", "[a](https://b.c)", "plain"):
        assert inline.plain(inline.literal(text)) == text
    start = time.monotonic()
    inline.plain("**a " * 5000)
    assert time.monotonic() - start < 5


def build(tmp_path: Path, fill) -> Path:
    document = docx.Document()
    fill(document)
    document.save(tmp_path / "in.docx")
    return tmp_path / "in.docx"


def take(tmp_path: Path, fill) -> tuple[dict, list[str]]:
    return importer.import_docx(build(tmp_path, fill), tmp_path / "document.json", "In")


def test_import_keeps_long_content_and_says_what_it_cut(tmp_path):
    def fill(d):
        table = d.add_table(rows=250, cols=22)
        for i, row in enumerate(table.rows):
            row._tr.tc_lst[0].p_lst[0].add_r().text = f"r{i}"
        d.add_paragraph("x" * 30_000)
        d.add_paragraph("2*3*4 __init__")

    document, report = take(tmp_path, fill)
    tables = [b for b in document["blocks"] if b["type"] == "table"]
    assert [len(t["rows"]) for t in tables] == [200, 51] and tables[1]["rows"][0][0] == "r0" and tables[1]["rows"][-1][0] == "r249"
    texts = [b["text"] for b in document["blocks"] if b["type"] == "paragraph"]
    assert sum(len(t) for t in texts[:-1]) == 30_000 and inline.plain(texts[-1]) == "2*3*4 __init__"
    assert report == ["table columns beyond 20"]


def test_import_reads_wrapped_text_word_lists_and_breaks_in_order(tmp_path):
    def fill(d):
        numbering = d.part.numbering_part.element
        numbering.insert(0, parse_xml(f'<w:abstractNum {nsdecls("w")} w:abstractNumId="77"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/>'
                                      f'</w:lvl><w:lvl w:ilvl="1"><w:numFmt w:val="lowerLetter"/></w:lvl></w:abstractNum>'))
        num = numbering.add_num(77).numId
        for text, level in (("one", 0), ("sub", 1), ("two", 0)):
            numbers = d.add_paragraph(text, style="List Paragraph")._p.get_or_add_pPr().get_or_add_numPr()
            numbers.get_or_add_ilvl().val, numbers.get_or_add_numId().val = level, num
        p = d.add_paragraph("BEFORE")
        p.add_run().add_break(docx.enum.text.WD_BREAK.PAGE)
        p.add_run("AFTER")
        p = d.add_paragraph("a ")
        p._p.append(parse_xml(f'<w:sdt {nsdecls("w")}><w:sdtContent><w:r><w:t>control</w:t></w:r></w:sdtContent></w:sdt>'))
        p._p.append(parse_xml(f'<w:fldSimple {nsdecls("w")} w:instr="AUTHOR"><w:r><w:t> field</w:t></w:r></w:fldSimple>'))
        p = d.add_paragraph("x")
        p.add_run("2").font.superscript = True
        d.sections[0].footer.paragraphs[0].text = "Tel. 030 1234567"

    document, report = take(tmp_path, fill)
    blocks = document["blocks"]
    assert blocks[0] == {**blocks[0], "type": "list", "ordered": True, "items": ["one", "  sub", "two"]}
    assert [b.get("text", b["type"]) for b in blocks[1:]] == ["BEFORE", "page_break", "AFTER", "a control field", "x2"]
    assert document["settings"]["footer"] == "Tel. 030 1234567"
    assert report == ["superscript and subscript (kept as normal text)"]


def test_own_footer_with_page_number_comes_back(tmp_path):
    path, document = make(tmp_path, paragraph("x"), {"op": "set_settings", "settings": {"footer": "2026 Budget"}})
    export.export(document, path, tmp_path / "o.docx")
    (tmp_path / "b").mkdir()
    again, _ = importer.import_docx(tmp_path / "o.docx", tmp_path / "b" / "document.json", "x")
    assert (again["settings"]["footer"], again["settings"]["page_numbers"]) == ("2026 Budget", True)


def test_small_hostile_files_are_refused_quickly(tmp_path):
    source = build(tmp_path, lambda d: d.add_table(rows=1, cols=1))
    with zipfile.ZipFile(source) as archive:
        parts = {n: archive.read(n) for n in archive.namelist()}
    span = parts["word/document.xml"].replace(b"<w:tcPr>", b'<w:tcPr><w:gridSpan w:val="5000000"/>', 1)
    many = re.sub(rb"(<w:body>)", rb"\1" + b"<w:p/>" * 200_000 + b"<w:p><w:r><w:t>end</w:t></w:r></w:p>" * 3000, parts["word/document.xml"])
    for number, (body, fails) in enumerate(((span, True), (many, False))):
        with zipfile.ZipFile(tmp_path / f"{number}.docx", "w", zipfile.ZIP_DEFLATED) as archive:
            for name, data in parts.items():
                archive.writestr(name, body if name == "word/document.xml" else data)
        start = time.monotonic()
        if fails:
            with pytest.raises(model.DocumentError, match="too large"):
                importer.import_docx(tmp_path / f"{number}.docx", tmp_path / "document.json", "x")
        else:
            document, report = importer.import_docx(tmp_path / f"{number}.docx", tmp_path / "document.json", "x")
            assert len(document["blocks"]) <= model.MAX_BLOCKS and any("everything after" in r for r in report)
        assert time.monotonic() - start < 20


def picture(form: str, mode: str = "RGB") -> bytes:
    from PIL import Image

    out = io.BytesIO()
    Image.new(mode, (20, 10)).save(out, form)
    return out.getvalue()


def test_unusual_photos_are_made_usable_and_damaged_ones_refused(tmp_path):
    raw = picture("JPEG")
    bare = raw[:2] + raw[2 + 2 + int.from_bytes(raw[4:6], "big"):]  # without the JFIF header
    for number, data in enumerate((raw, bare, picture("JPEG", "CMYK"), picture("PNG"))):
        (tmp_path / f"p{number}").write_bytes(data)
    ops = [{"op": "add_block", "block": {"type": "image", "file": str(tmp_path / f"p{n}")}} for n in range(4)]
    path, document = make(tmp_path, *ops)
    export.export(document, path, tmp_path / "o.docx")
    (tmp_path / "bad").write_bytes(picture("PNG")[:40])
    with pytest.raises(model.DocumentError, match="damaged"):
        model.apply(path, [{"op": "add_block", "block": {"type": "image", "file": str(tmp_path / "bad")}}], "user")


def test_a_half_written_picture_is_repaired_and_unused_ones_make_room(tmp_path, monkeypatch):
    import os

    (tmp_path / "p").write_bytes(picture("PNG"))
    path, document = make(tmp_path, {"op": "add_block", "block": {"type": "image", "file": str(tmp_path / "p")}})
    file = model.assets_dir(path) / document["blocks"][0]["asset"]
    file.write_bytes(b"")
    model.apply(path, [{"op": "add_block", "block": {"type": "image", "file": str(tmp_path / "p")}}], "user")
    assert file.read_bytes() == picture("PNG")
    old = model.assets_dir(path) / ("0" * 64 + ".png")
    old.write_bytes(b"x" * 500)
    os.utime(old, (1, 1))
    monkeypatch.setattr(model, "MAX_DOC_ASSET_BYTES", 600)
    (tmp_path / "q").write_bytes(picture("JPEG")[:0] + picture("PNG", "L"))
    model.apply(path, [{"op": "add_block", "block": {"type": "image", "file": str(tmp_path / "q")}}], "user")
    assert not old.exists() and file.exists()


def test_large_tables_export_quickly_and_sub_items_start_over(tmp_path):
    path, document = make(tmp_path, {"op": "add_block", "block": {"type": "table", "rows": [["x"] * 20] * 200}},
                          {"op": "add_block", "block": {"type": "list", "ordered": True, "items": ["A", "  a", "B", "  b"]}},
                          {"op": "add_block", "block": {"type": "code", "text": "c"}})
    start = time.monotonic()
    export.export(document, path, tmp_path / "o.docx")
    assert time.monotonic() - start < 20
    body = docx.Document(str(tmp_path / "o.docx"))
    items = [p for p in body.paragraphs if p.style.name.startswith("List Number")]
    assert [p._p.pPr.numPr.ilvl.val for p in items] == [0, 1, 0, 1] and len({p._p.pPr.numPr.numId.val for p in items}) == 1
    code = body.paragraphs[-1]._p.pPr
    assert [c.tag for c in code].index(qn("w:shd")) < [c.tag for c in code].index(qn("w:ind"))


def test_title_and_settings_of_the_person_need_a_fresh_look_and_bad_values_are_refused(tmp_path):
    path, document = make(tmp_path, {"op": "set_title", "title": "Mine"})
    with pytest.raises(model.DocumentError, match="run show again"):
        model.apply(path, [{"op": "set_title", "title": "Theirs"}], "agent", 0)
    model.apply(path, [{"op": "set_title", "title": "Theirs"}], "agent", document["version"])
    stroke = {"type": "stroke_group", "opacity": float("nan"), "strokes": [{"points": [[0, 0], [9, 9]]}]}
    for bad in ({"type": []}, {"type": "drawing", "layers": [stroke]}):
        with pytest.raises(model.DocumentError):
            model.apply(path, [{"op": "add_block", "block": bad}], "agent", 2)
