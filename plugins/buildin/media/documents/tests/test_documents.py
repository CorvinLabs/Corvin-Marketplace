"""Model, export, import and drawing renderer of the documents plugin."""
from __future__ import annotations

import io
import sys
import zipfile
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from documents import export, importer, model, templates  # noqa: E402

pytest.importorskip("docx")

SHAPE = {"type": "stroke_group", "strokes": [{"points": [[100, 100], [300, 200]], "color": "#1f4e79",
                                             "width": 4, "shape": "round-rect", "fill": True,
                                             "fill_color": "#fde68a"}]}
LABEL = {"type": "text", "x": 130, "y": 130, "text": "Start", "style": {"size": 24}}


def make(tmp_path: Path, ops: list, actor: str = "user") -> tuple[Path, dict]:
    path = tmp_path / "document.json"
    model.save(path, model.new_document("Test"))
    return path, model.apply(path, ops, actor, 0)


MARKDOWN = """# Title

[TOC]

## Part

Some **bold**, *italic* and a [link](https://example.org).

- one
- two
  - nested

1. first
2. second

| a | b |
| --- | --- |
| 1 | 2 |

> quoted

```
code **not bold**
```

<!-- pagebreak -->
"""


def test_markdown_becomes_blocks(tmp_path):
    _, document = make(tmp_path, [{"op": "add_markdown", "markdown": MARKDOWN}])
    assert [b["type"] for b in document["blocks"]] == [
        "heading", "toc", "heading", "paragraph", "list", "list", "table", "paragraph", "code", "page_break"]
    assert document["blocks"][4]["items"] == ["one", "two", "  nested"]
    assert document["blocks"][5]["ordered"] is True


def test_export_has_real_styles_fields_and_pictures_and_is_deterministic(tmp_path):
    path, document = make(tmp_path, [
        {"op": "add_markdown", "markdown": MARKDOWN},
        {"op": "add_block", "block": {"type": "drawing", "layers": [SHAPE, LABEL], "caption": "Flow"}},
        {"op": "set_settings", "settings": {"header": "Head", "footer": "Foot"}},
    ])
    first = export.export(document, path, tmp_path / "a.docx")
    second = export.export(document, path, tmp_path / "b.docx")
    assert first["sha256"] == second["sha256"]

    from docx import Document

    doc = Document(str(tmp_path / "a.docx"))
    styles = {p.style.name for p in doc.paragraphs}
    assert {"Heading 1", "Heading 2", "List Bullet", "List Bullet 2", "List Number", "Quote", "Caption"} <= styles
    assert len(doc.tables) == 1 and len(doc.inline_shapes) == 1
    assert doc.sections[0].header.paragraphs[0].text == "Head"
    with zipfile.ZipFile(tmp_path / "a.docx") as archive:
        body = archive.read("word/document.xml").decode()
        footer = next(archive.read(n).decode() for n in archive.namelist() if n.startswith("word/footer"))
    assert "TOC \\o" in body and "w:hyperlink" in body and "PAGE" in footer


@pytest.mark.skipif(not export.soffice(), reason="LibreOffice is not installed")
def test_libreoffice_opens_the_export(tmp_path):
    ops = templates.ops("report", "de") + [{"op": "add_block", "block": {"type": "drawing", "layers": [SHAPE]}}]
    path, document = make(tmp_path, ops)
    export.export(document, path, tmp_path / "r.docx")
    assert export.to_pdf(tmp_path / "r.docx", tmp_path).read_bytes().startswith(b"%PDF")


def test_every_template_exports(tmp_path):
    for name in templates.TEMPLATES:
        for lang in ("de", "en"):
            folder = tmp_path / f"{name}-{lang}"
            folder.mkdir()
            ops = templates.ops(name, lang) or [{"op": "set_title", "title": "x"}]
            path, document = make(folder, ops)
            export.export(document, path, folder / "t.docx")


def test_import_takes_over_what_the_export_wrote(tmp_path):
    path, document = make(tmp_path, [
        {"op": "add_markdown", "markdown": MARKDOWN},
        {"op": "add_block", "block": {"type": "drawing", "layers": [SHAPE]}},
    ])
    export.export(document, path, tmp_path / "out.docx")
    folder = tmp_path / "imported"
    folder.mkdir()
    again, left_out = importer.import_docx(tmp_path / "out.docx", folder / "document.json", "Back")
    kinds = [b["type"] for b in again["blocks"]]
    assert kinds[0] == "heading" and {"list", "table", "image", "page_break", "toc"} <= set(kinds)
    assert any("**bold**" in b.get("text", "") for b in again["blocks"])
    assert left_out == []


def test_agent_cannot_overwrite_the_person_with_a_stale_version(tmp_path):
    path, document = make(tmp_path, [{"op": "add_block", "block": {"type": "paragraph", "text": "mine"}}])
    block = document["blocks"][0]["block_id"]
    change = [{"op": "update_block", "block_id": block, "fields": {"text": "theirs"}}]
    with pytest.raises(model.DocumentError, match="run show again"):
        model.apply(path, change, "agent", 0)
    assert model.apply(path, change, "agent", document["version"])["blocks"][0]["text"] == "theirs"


def test_undo_redo_convert_move_replace(tmp_path):
    path, document = make(tmp_path, [{"op": "add_markdown", "markdown": "alpha\n\nbeta"}])
    first, second = (b["block_id"] for b in document["blocks"])
    document = model.apply(path, [{"op": "convert_block", "block_id": first, "type": "heading", "level": 2},
                                  {"op": "move_block", "block_id": second, "index": 0},
                                  {"op": "replace_text", "find": "beta", "replace": "gamma"}], "user")
    assert [b.get("text") for b in document["blocks"]] == ["gamma", "alpha"]
    assert [b.get("text") for b in model.undo(path)["blocks"]] == ["alpha", "beta"]
    assert [b.get("text") for b in model.redo(path)["blocks"]] == ["gamma", "alpha"]


def test_all_ops_or_none_and_bad_input_is_refused(tmp_path):
    path, document = make(tmp_path, [{"op": "add_block", "block": {"type": "paragraph", "text": "keep"}}])
    for bad in ({"type": "paragraph", "text": "a\x00b"}, {"type": "table", "rows": []},
                {"type": "image", "file": "/nonexistent"}, {"type": "drawing", "layers": [{"type": "x"}]},
                {"type": "heading", "text": "h", "level": 9}):
        with pytest.raises(model.DocumentError):
            model.apply(path, [{"op": "set_title", "title": "changed"}, {"op": "add_block", "block": bad}], "user")
    assert model.load(path)["title"] == "Test" and model.load(path)["version"] == document["version"]


def test_huge_coordinates_do_not_hang_the_renderer(tmp_path):
    stroke = {"points": [[0, 0], [1e12, 1e12]], "color": "#000000", "width": 2, "dash": "dotted"}
    _, document = make(tmp_path, [{"op": "add_block", "block": {
        "type": "drawing", "layers": [{"type": "stroke_group", "strokes": [stroke]}]}}])
    assert document["blocks"][0]["asset"].endswith(".png")


def test_drawing_png_is_cropped_to_what_was_drawn(tmp_path):
    from PIL import Image

    path, document = make(tmp_path, [{"op": "add_block", "block": {"type": "drawing", "layers": [SHAPE]}}])
    png = model.assets_dir(path) / document["blocks"][0]["asset"]
    with Image.open(io.BytesIO(png.read_bytes())) as picture:
        assert 400 < picture.width < 500 and 200 < picture.height < 300
