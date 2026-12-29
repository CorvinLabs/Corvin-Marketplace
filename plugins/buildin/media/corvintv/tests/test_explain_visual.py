"""explain_visual.py (Corvin-Knowledge CONCEPT-0151, T-0650): a canvas spec becomes one PNG of the finished drawing.

The end-to-end path through CorvinOS (seeded MCP server, a console turn's --mcp-config, the artifact scan) is tested in
CorvinOS: core/console/tests/test_explain_visual_artifact_e2e.py. Here: the renderer's own contract.
"""
import asyncio
import struct

import pytest

import explain_visual as ev

SPEC = {"title": "Two boxes", "elements": [
    {"type": "box", "id": "a", "text": "Input", "at": {"col": 1, "row": 2, "w": 3, "h": 2}},
    {"type": "box", "id": "b", "text": "Output", "at": {"col": 8, "row": 2, "w": 3, "h": 2}},
    {"type": "arrow", "from": "a", "to": "b", "text": "transform"},
]}


def test_an_invalid_spec_writes_nothing_and_lists_every_error(tmp_path):
    res = asyncio.run(ev.render({"elements": [{"type": "rocket"}]}, tmp_path))
    assert res["ok"] is False
    joined = " | ".join(res["errors"])
    assert "title is required" in joined and "unknown type 'rocket'" in joined
    assert list(tmp_path.iterdir()) == []


def test_an_unknown_theme_is_refused(tmp_path):
    assert asyncio.run(ev.render(SPEC, tmp_path, theme="neon"))["errors"] == ["theme must be one of light, dark"]


def test_a_valid_spec_becomes_a_full_hd_png(tmp_path):
    pytest.importorskip("playwright")
    res = asyncio.run(ev.render(SPEC, tmp_path, name="two boxes!"))
    if res.get("unavailable"):
        pytest.skip(res["unavailable"])
    assert res["ok"], res
    png = (tmp_path / "two-boxes-.png").read_bytes()
    assert png[:8] == b"\x89PNG\r\n\x1a\n"
    assert struct.unpack(">II", png[16:24]) == (1920, 1080)
    assert [p.name for p in tmp_path.iterdir()] == ["two-boxes-.png"], "no temp file left"
