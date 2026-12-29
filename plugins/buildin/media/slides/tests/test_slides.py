"""The CLI entry point in-process with the real python-pptx. Media are header-only fixtures: playback and
rendering are checked outside pytest (LibreOffice on a real deck)."""
from __future__ import annotations

import io
import json
import sys
import zipfile
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
pytest.importorskip("pptx")

from slides.__main__ import main  # noqa: E402


@pytest.fixture()
def run(tmp_path, capsys, monkeypatch):
    monkeypatch.chdir(tmp_path)

    def call(*args: str, ops: list | None = None) -> tuple[int, dict]:
        if ops is not None:
            monkeypatch.setattr(sys, "stdin", io.StringIO(json.dumps(ops)))
        code = main(list(args))
        out = capsys.readouterr()
        return code, json.loads(out.out or out.err)

    assert call("new", "d.json", "--title", "Test")[0] == 0
    assert call("apply", "d.json", "-", ops=[{"op": "add_slide", "slide_id": "s1", "title": "One",
                                              "notes": "Hello"}])[0] == 0
    return call


def box(**extra) -> dict:
    return {"x": 100, "y": 150, "w": 300, "h": 100, **extra}


def test_full_deck_has_native_shapes_and_embedded_media(run, tmp_path) -> None:
    (tmp_path / "v.mp4").write_bytes(b"\x00\x00\x00\x18ftypmp42" + b"0" * 64)
    (tmp_path / "a.mp3").write_bytes(b"ID3\x04" + b"0" * 64)
    canvas = {"layers": [
        {"type": "stroke_group", "strokes": [
            {"shape": "star", "points": [[10, 10], [110, 110]], "color": "#112233", "width": 2, "fill": True},
            {"shape": "arrow", "points": [[120, 60], [220, 60]], "color": "#112233", "width": 2, "dash": "dashed"},
            {"points": [[10, 200], [50, 220], [90, 200]], "color": "#112233", "width": 3, "opacity": 0.5}]},
        {"type": "text", "x": 20, "y": 240, "text": "drawn", "style": {"size": 24}}]}
    (tmp_path / "canvas.json").write_text(json.dumps(canvas))
    elements = [box(type="text", text="a\nb", bullets=True), box(type="shape", shape="diamond", text="d"),
                box(type="video", file="v.mp4"), box(type="audio", file="a.mp3"),
                box(type="drawing", file="canvas.json")]
    ops = [{"op": "add_element", "slide_id": "s1", "element": e} for e in elements]
    code, result = run("apply", "d.json", "-", ops=ops + [{"op": "set_narration", "slide_id": "s1", "file": "a.mp3"}])
    assert code == 0, result
    code, first = run("export", "d.json", "one.pptx")
    assert code == 0, first
    assert run("export", "d.json", "two.pptx")[1]["sha256"] == first["sha256"]
    with zipfile.ZipFile(tmp_path / "one.pptx") as archive:
        names = archive.namelist()
        xml = archive.read("ppt/slides/slide1.xml").decode()
    assert any(n.endswith(".mp4") for n in names) and any(n.endswith(".mp3") for n in names)
    for expected in ('prst="star5"', 'prst="diamond"', "a:custGeom", "a:audioFile", "a:videoFile", 'type="triangle"',
                     'val="dash"', 'a:alpha val="50000"', ">drawn<"):
        assert expected in xml, expected


def test_agent_with_a_stale_view_cannot_touch_the_users_work(run) -> None:
    add = [{"op": "add_element", "slide_id": "s1", "element": box(type="text", text="mine")}]
    _, state = run("apply", "d.json", "-", "--actor", "user", ops=add)
    element = state["slides"][0]["elements"][0]["element_id"]
    change = [{"op": "update_element", "element_id": element, "fields": {"text": "overwritten"}}]
    code, error = run("apply", "d.json", "-", "--base-version", "1", ops=change)
    assert code == 2 and "run show again" in error["error"]
    assert run("apply", "d.json", "-", ops=[{"op": "add_slide", "title": "agent adds freely"}])[0] == 0
    code, state = run("apply", "d.json", "-", "--base-version", "3", ops=change)
    assert code == 0 and state["slides"][0]["elements"][0]["text"] == "overwritten"


def test_a_bad_op_changes_nothing(run, tmp_path) -> None:
    before = (tmp_path / "d.json").read_text()
    ops = [{"op": "add_slide", "title": "ok"}, {"op": "remove_slide", "slide_id": "nope"}]
    assert run("apply", "d.json", "-", ops=ops)[0] == 2
    assert (tmp_path / "d.json").read_text() == before
    fake = [{"op": "add_element", "slide_id": "s1", "element": box(type="video", file="d.json")}]
    assert "MP4" in run("apply", "d.json", "-", ops=fake)[1]["error"]
