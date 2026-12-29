"""Slides - CorvinOS-loadable provider (first-party plugin, buildin tier).

``plugin_type`` is ``web_surface``: the contribution is the sidebar page "Slides" (``console_panel`` in
plugin.yaml). The deck model and the .pptx export are ``src/slides``; CorvinOS loads them from here for its
``/v1/console/slides`` routes and the agent tool, only for a tenant that enabled the plugin. ``on_load``
takes no provider slot and starts nothing.
"""
from __future__ import annotations

import importlib.util
from pathlib import Path

from corvin_plugins.protocol import HealthStatus, PluginContext


class SlidesPlugin:
    plugin_id = "slides"
    plugin_type = "web_surface"
    version = "1.4.1"
    display_name = "Slides"

    def __init__(self) -> None:
        self._ctx: PluginContext | None = None

    def on_load(self, ctx: PluginContext) -> None:
        self._ctx = ctx

    def on_unload(self) -> None:
        self._ctx = None

    def health_check(self) -> HealthStatus:
        if not (Path(__file__).resolve().parent / "src" / "slides" / "deck.py").is_file():
            return HealthStatus(ok=False, message="src/slides is missing from the plugin directory")
        if importlib.util.find_spec("pptx") is None:
            return HealthStatus(ok=False, message="python-pptx is not installed; export is unavailable")
        return HealthStatus(ok=True, message="loaded")
