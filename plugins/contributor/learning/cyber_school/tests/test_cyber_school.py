"""Cyber-School contract: manifest truth, provider shape, panel behaviour. Run: python -m pytest plugin/tests"""
from __future__ import annotations

import re
import sys
from pathlib import Path

import pytest

PLUGIN = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PLUGIN))

pytest.importorskip("corvin_plugins", reason="needs a CorvinOS environment (corvin_plugins)")

from provider import ProjectPlugin  # noqa: E402

MANIFEST = (PLUGIN / "plugin.yaml").read_text(encoding="utf-8")
PANEL = (PLUGIN / "panel" / "index.html").read_text(encoding="utf-8")


def _field(name: str) -> str:
    m = re.search(rf"^{name}:\s*(.+?)\s*(?:#.*)?$", MANIFEST, re.M)
    assert m, f"plugin.yaml has no {name}"
    return m.group(1).strip().strip('"')


def test_manifest_declares_a_panel_host_type_and_the_truth():
    assert _field("plugin_type") == "web_surface"          # context_retriever cannot host a panel
    assert _field("network_egress") == "none"              # the sandboxed panel makes no request
    assert _field("pii_risk") in {"medium", "high"}        # it holds a learner profile of a child
    assert "TODO" not in MANIFEST
    assert len(_field("description")) > 30


def test_provider_matches_the_manifest():
    assert ProjectPlugin.plugin_type == _field("plugin_type")
    assert ProjectPlugin.plugin_id == _field("plugin_id")
    assert ProjectPlugin.version == _field("version")


def test_panel_has_four_real_states_and_no_network():
    for state in ("empty", "loading", "failed", "filled"):
        assert f'id="{state}"' in PANEL
    low = PANEL.lower()
    for forbidden in ("fetch(", "xmlhttprequest", "websocket", "sendbeacon", "<base", "import(", "eval("):
        assert forbidden not in low, forbidden
    assert not re.search(r'(src|href)=["\'](https?:)?//', low)       # no external script, style, image
    assert len(PANEL.encode("utf-8")) <= 256 * 1024


def test_panel_covers_the_requested_features():
    assert 'type="file"' in PANEL and "image/*" in PANEL and "audio/*" in PANEL and "video/*" in PANEL
    assert "CorvinTV" in PANEL                              # a video request goes to CorvinTV via the chat
    for control in ("grade", "question", "interests"):
        assert f'id="{control}"' in PANEL
    assert "createObjectURL" in PANEL                       # media is previewed locally, never uploaded


def test_panel_adapts_to_every_grade_from_5_to_10():
    for grade in range(5, 11):
        assert re.search(rf"\b{grade}\s*:\s*\{{", PANEL), f"no depth profile for grade {grade}"


def test_panel_keeps_the_pupil_safe():
    low = PANEL.lower()
    assert "erwachsene" in low and "adult" in low           # safety hint in both languages


def test_panel_speaks_the_console_panel_protocol():
    assert "corvin:panel:ready" in PANEL and "corvin:host:hello" in PANEL
    assert '<h1' in PANEL                                   # the console takes the sidebar label from the title
