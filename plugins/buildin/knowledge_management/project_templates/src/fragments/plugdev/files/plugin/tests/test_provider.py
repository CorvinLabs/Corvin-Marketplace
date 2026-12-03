"""The plugin lifecycle: loads, reports healthy, unloads. Run: python -m pytest plugin/tests"""
from __future__ import annotations

import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

pytest.importorskip("corvin_plugins", reason="needs a CorvinOS environment (corvin_plugins)")

from provider import ProjectPlugin  # noqa: E402


def test_the_plugin_loads_is_healthy_and_unloads():
    plugin = ProjectPlugin()
    assert not plugin.health_check().ok          # not loaded yet: honest, not a fabricated "ok"
    plugin.on_load(SimpleNamespace())
    assert plugin.health_check().ok
    plugin.on_unload()
    assert not plugin.health_check().ok


def test_the_panel_is_self_contained():
    html = (Path(__file__).resolve().parents[1] / "panel" / "index.html").read_text(encoding="utf-8")
    assert "<base" not in html.lower()
    assert 'src="http' not in html.lower() and "src='http" not in html.lower() and 'src="//' not in html
    assert len(html.encode("utf-8")) <= 256 * 1024
    for state in ("empty", "loading", "failed", "filled"):
        assert f'id="{state}"' in html
