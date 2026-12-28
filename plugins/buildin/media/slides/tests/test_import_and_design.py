"""Opening existing presentations, themes, templates and the media timing, with the real python-pptx."""
from __future__ import annotations

import sys
import zipfile
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
pptx = pytest.importorskip("pptx")

from pptx.util import Inches  # noqa: E402

from slides import deck as model  # noqa: E402
from slides.export import export  # noqa: E402
from slides.importer import import_pptx  # noqa: E402


def _deck(tmp_path: Path, *ops) -> tuple[Path, dict]:
    path = tmp_path / "d.json"
    model.save(path, model.new_deck("T"))
    slide = {"op": "add_slide", "slide_id": "s1", "title": "Title", "notes": "say this"}
    return path, model.apply(path, [slide, *ops], "user")


def _xml(path: Path, name: str = "ppt/slides/slide1.xml") -> str:
    with zipfile.ZipFile(path) as archive:
        return archive.read(name).decode()


def test_audio_is_audio_in_the_timing_and_nothing_starts_by_itself(tmp_path: Path) -> None:
    (tmp_path / "a.mp3").write_bytes(b"ID3\x04" + b"0" * 64)
    (tmp_path / "v.mp4").write_bytes(b"\x00\x00\x00\x18ftypmp42" + b"0" * 64)
    video = {"type": "video", "file": str(tmp_path / "v.mp4"), "x": 0, "y": 0, "w": 100, "h": 60}
    path, deck = _deck(tmp_path, {"op": "add_element", "slide_id": "s1", "element": video},
                       {"op": "set_narration", "slide_id": "s1", "file": str(tmp_path / "a.mp3")})
    export(deck, path, tmp_path / "o.pptx")
    xml = _xml(tmp_path / "o.pptx")
    assert xml.count("<p:video>") == 1 and xml.count("<p:audio>") == 1
    assert "playFrom" not in xml  # neither the narration nor the video starts by itself
    entry = xml.split('nodeType="mainSeq"')[1].split("</p:seq>")[0]
    assert entry.count('cmd="stop"') == 2 and "togglePause" not in entry  # LibreOffice would autoplay without it


def test_audio_is_linked_as_audio_and_shows_a_speaker(tmp_path: Path) -> None:
    (tmp_path / "a.mp3").write_bytes(b"ID3\x04" + b"0" * 64)
    path, deck = _deck(tmp_path, {"op": "set_narration", "slide_id": "s1", "file": str(tmp_path / "a.mp3")})
    export(deck, path, tmp_path / "o.pptx")
    rels = _xml(tmp_path / "o.pptx", "ppt/slides/_rels/slide1.xml.rels")
    assert "relationships/audio" in rels and "relationships/video" not in rels
    xml = _xml(tmp_path / "o.pptx")
    assert 'name="Narration"' in xml and "a:audioFile" in xml
    picture = next(s for s in pptx.Presentation(str(tmp_path / "o.pptx")).slides[0].shapes if s.name == "Narration")
    assert picture.width == 48 * 12700
    with zipfile.ZipFile(tmp_path / "o.pptx") as archive:
        posters = [archive.read(n) for n in archive.namelist() if n.startswith("ppt/media/") and n.endswith(".png")]
    assert len(posters) == 1 and posters[0][16:24] == (256).to_bytes(4, "big") * 2


def test_the_narration_is_one_speaker_symbol_and_never_plays_by_itself(tmp_path: Path) -> None:
    (tmp_path / "a.mp3").write_bytes(b"ID3\x04" + b"0" * 64)
    path, deck = _deck(tmp_path, {"op": "set_narration", "slide_id": "s1", "file": str(tmp_path / "a.mp3")})
    export(deck, path, tmp_path / "o.pptx")
    shapes = pptx.Presentation(str(tmp_path / "o.pptx")).slides[0].shapes
    narration = next(s for s in shapes if s.name == "Narration")
    assert [s.name for s in shapes if s.name.startswith("Player")] == []  # no extra buttons
    assert (narration.width, narration.height) == (48 * 12700, 48 * 12700)
    assert (narration.left, narration.top) == (896 * 12700, 456 * 12700)  # bottom right
    xml = _xml(tmp_path / "o.pptx")
    assert "playFrom" not in xml and 'cmd="stop"' in xml  # nothing runs without a click
    trigger, = xml.split('nodeType="interactiveSeq"')[1:]
    assert trigger.count(f'spid="{narration.shape_id}"') >= 2 and 'cmd="togglePause"' in trigger
    again, report = import_pptx(tmp_path / "o.pptx", tmp_path / "i.json", "x")
    assert report == [] and again["slides"][0]["elements"] == [] and again["slides"][0]["narration"].endswith(".mp3")


def test_notes_without_audio_are_reported(tmp_path: Path) -> None:
    _, deck = _deck(tmp_path)
    assert any("no spoken audio" in w for w in model.warnings(deck))


def test_theme_colours_reach_the_file(tmp_path: Path) -> None:
    path, deck = _deck(tmp_path, {"op": "set_theme", "theme": "dark"})
    export(deck, path, tmp_path / "o.pptx")
    xml = _xml(tmp_path / "o.pptx")
    assert "14182A" in xml and "F4F5F8" in xml
    with pytest.raises(model.DeckError):
        model.apply(path, [{"op": "set_theme", "theme": "neon"}], "user")


def test_an_existing_presentation_opens_keeps_its_design_and_says_what_was_lost(tmp_path: Path) -> None:
    from pptx.chart.data import CategoryChartData
    from pptx.enum.chart import XL_CHART_TYPE

    source = pptx.Presentation()
    source.slide_width, source.slide_height = 12192000, 6858000
    slide = source.slides.add_slide(source.slide_layouts[1])
    slide.shapes.title.text = "Quarter"
    slide.placeholders[1].text = "one\ntwo"
    slide.shapes.add_textbox(Inches(1), Inches(5), Inches(4), Inches(1)).text_frame.text = "free text"
    data = CategoryChartData()
    data.categories = ["a"]
    data.add_series("s", [1])
    slide.shapes.add_chart(XL_CHART_TYPE.BAR_CLUSTERED, 0, 0, Inches(2), Inches(2), data)
    slide.notes_slide.notes_text_frame.text = "note"
    source.save(tmp_path / "in.pptx")

    path = tmp_path / "i.json"
    deck, report = import_pptx(tmp_path / "in.pptx", path, "Imported")
    got = deck["slides"][0]
    assert (got["title"], got["notes"]) == ("Quarter", "note")
    assert [e["text"] for e in got["elements"]] == ["one\ntwo", "free text"]
    assert got["elements"][0]["bullets"] is True
    assert report == ["1× chart"]
    assert deck["template"].endswith(".pptx")
    export(deck, path, tmp_path / "o.pptx")
    reopened = pptx.Presentation(str(tmp_path / "o.pptx"))
    assert len(reopened.slides) == 1 and reopened.slides[0].shapes.title.text == "Quarter"


def test_a_pen_stroke_survives_export_and_import(tmp_path: Path) -> None:
    (tmp_path / "c.json").write_text('{"layers": [{"type": "stroke_group", "strokes": [{"points": '
                                     '[[0, 0], [50, 40], [100, 0]], "color": "#c0392b", "width": 4}]}]}')
    drawing = {"type": "drawing", "file": str(tmp_path / "c.json"), "x": 100, "y": 100, "w": 200, "h": 80}
    path, deck = _deck(tmp_path, {"op": "add_element", "slide_id": "s1", "element": drawing})
    export(deck, path, tmp_path / "o.pptx")
    again, report = import_pptx(tmp_path / "o.pptx", tmp_path / "i.json", "again")
    element = again["slides"][0]["elements"][0]
    stroke = element["layers"][0]["strokes"][0]
    assert report == [] and element["type"] == "drawing" and stroke["color"] == "#c0392b"
    assert len(stroke["points"]) == 3 and stroke["points"][1][1] == pytest.approx(element["h"], abs=1)


def test_a_file_that_is_not_a_presentation_is_refused(tmp_path: Path) -> None:
    (tmp_path / "x.pptx").write_bytes(b"not a zip")
    with pytest.raises(model.DeckError):
        import_pptx(tmp_path / "x.pptx", tmp_path / "i.json", "x")
