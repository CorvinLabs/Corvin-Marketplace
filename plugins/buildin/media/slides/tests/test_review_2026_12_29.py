"""The findings of the adversarial review of 1.4.0, each held by a test that failed before its fix."""
from __future__ import annotations

import io
import shutil
import sys
import zipfile
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

pytest.importorskip("pptx")

from pptx import Presentation  # noqa: E402
from pptx.dml.color import RGBColor  # noqa: E402
from pptx.enum.dml import MSO_THEME_COLOR  # noqa: E402
from pptx.enum.shapes import MSO_SHAPE  # noqa: E402
from pptx.util import Emu, Inches  # noqa: E402

from slides import deck as model  # noqa: E402
from slides import export, importer  # noqa: E402


def make(tmp_path: Path, *ops: dict) -> tuple[Path, dict]:
    path = tmp_path / "deck.json"
    model.save(path, model.new_deck("Test"))
    return path, model.apply(path, [{"op": "add_slide", "slide_id": "s1", "title": "One"}, *ops], "user", 0)


def text(**fields) -> dict:
    return {"op": "add_element", "slide_id": "s1", "element": {"type": "text", "text": "x", "x": 0, "y": 0, "w": 9, "h": 9, **fields}}


def test_sizes_that_break_a_deck_are_refused_and_an_old_one_still_opens(tmp_path):
    path, deck = make(tmp_path, text(size=20))
    for op in (text(size=0), text(size=0.5), text(size=5000), {"op": "set_title", "title": "t" * 256}, {"op": "add_element", "slide_id": "s1", "element": {"type": []}}):
        with pytest.raises(model.DeckError):
            model.apply(path, [op], "user")
    deck["slides"][0]["elements"][0]["size"] = 0
    assert isinstance(model.warnings(deck), list)


def build(tmp_path: Path) -> Path:
    prs = Presentation()
    prs.slide_width, prs.slide_height = Emu(12192000), Emu(6858000)
    slide = prs.slides.add_slide(prs.slide_layouts[5])
    slide.shapes.title.text = "T"
    frame = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, 0, 0, Inches(1), Inches(1))
    frame.fill.background()
    themed = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, 0, 0, Inches(1), Inches(1))
    themed.fill.solid()
    themed.fill.fore_color.theme_color = MSO_THEME_COLOR.ACCENT_2
    styled = slide.shapes.add_shape(MSO_SHAPE.OVAL, 0, 0, Inches(1), Inches(1))
    styled.rotation = 30
    box = slide.shapes.add_textbox(0, 0, Inches(3), Inches(1))
    run = box.text_frame.paragraphs[0].add_run()
    run.text, run.hyperlink.address = "y" * 8000, "https://example.org"
    slide.notes_slide.notes_text_frame.text = "n" * 9000
    slide._element.set("show", "0")
    slide.background.fill.solid()
    slide.background.fill.fore_color.rgb = RGBColor(1, 2, 3)
    prs.save(tmp_path / "in.pptx")
    return tmp_path / "in.pptx"


def test_import_keeps_fills_and_reports_what_is_lost(tmp_path):
    deck, report = importer.import_pptx(build(tmp_path), tmp_path / "deck.json", "In")
    fills = [e["fill"] for e in deck["slides"][0]["elements"] if e["type"] == "shape"]
    assert fills[0] == "none" and fills[1] != "none" and fills[2] not in ("none", "#e89b2c") and fills[1] != fills[2]
    said = " ".join(report)
    for word in ("rotation", "hyperlink", "hidden slide", "text beyond 5000", "background"):
        assert word in said, word
    export.export(deck, tmp_path / "deck.json", tmp_path / "out.pptx")
    shapes = [s for s in Presentation(str(tmp_path / "out.pptx")).slides[0].shapes if s.shape_type == 1]
    assert shapes[0].fill.type == 5


def test_a_dark_deck_of_ours_stays_dark(tmp_path):
    path, deck = make(tmp_path, {"op": "set_theme", "theme": "dark"}, text(size=20))
    export.export(deck, path, tmp_path / "o.pptx")
    (tmp_path / "b").mkdir()
    again, _ = importer.import_pptx(tmp_path / "o.pptx", tmp_path / "b" / "deck.json", "x")
    assert again["theme"] == "dark" and "template" not in again


def test_phone_photos_export_and_damaged_ones_are_refused(tmp_path):
    from PIL import Image

    first, second = Image.new("RGB", (20, 10), "red"), Image.new("RGB", (20, 10), "blue")
    first.save(tmp_path / "phone.jpg", "MPO", save_all=True, append_images=[second])
    path, deck = make(tmp_path, {"op": "add_element", "slide_id": "s1", "element": {
        "type": "image", "file": str(tmp_path / "phone.jpg"), "x": 0, "y": 0, "w": 9, "h": 9}})
    export.export(deck, path, tmp_path / "o.pptx")
    out = io.BytesIO()
    first.save(out, "PNG")
    (tmp_path / "bad.png").write_bytes(out.getvalue()[:40])
    with pytest.raises(model.DeckError, match="damaged"):
        model.apply(path, [{"op": "add_element", "slide_id": "s1", "element": {
            "type": "image", "file": str(tmp_path / "bad.png"), "x": 0, "y": 0, "w": 9, "h": 9}}], "user")


def test_undo_in_a_copy_keeps_the_copy(tmp_path):
    path, deck = make(tmp_path)
    copy = tmp_path / "copy"
    copy.mkdir()
    shutil.copytree(tmp_path / "deck.json.history", copy / "deck.json.history")
    model.save(copy / "deck.json", {**deck, "deck_id": "0123456789ab"})
    assert model.undo(copy / "deck.json")["deck_id"] == "0123456789ab"


def test_a_stale_agent_cannot_change_the_look_the_order_or_the_narration(tmp_path):
    path, deck = make(tmp_path, {"op": "set_theme", "theme": "dark"}, {"op": "set_title", "title": "Mine"})
    (tmp_path / "n.mp3").write_bytes(b"ID3" + b"\0" * 20)
    for op in ({"op": "set_theme", "theme": "light"}, {"op": "set_title", "title": "x"}, {"op": "remove_template"},
               {"op": "move_slide", "slide_id": "s1", "index": 0}, {"op": "set_narration", "slide_id": "s1", "file": str(tmp_path / "n.mp3")}):
        with pytest.raises(model.DeckError, match="run show again"):
            model.apply(path, [op], "agent", 0)
    assert model.apply(path, [{"op": "set_theme", "theme": "light"}], "agent", deck["version"])["theme"] == "light"


def test_files_that_no_export_could_use_are_refused_at_once(tmp_path):
    path, _ = make(tmp_path)
    with zipfile.ZipFile(tmp_path / "t.pptx", "w") as archive:
        archive.writestr("a", "b")
    (tmp_path / "scene.json").write_text('{"layers":[{"type":"stroke_group","strokes":[{"points":[[1,"a"]]}]}]}')
    for op in ({"op": "set_template", "file": str(tmp_path / "t.pptx")}, {"op": "add_element", "slide_id": "s1", "element": {
            "type": "drawing", "file": str(tmp_path / "scene.json"), "x": 0, "y": 0, "w": 9, "h": 9}}):
        with pytest.raises(model.DeckError):
            model.apply(path, [op], "user")
