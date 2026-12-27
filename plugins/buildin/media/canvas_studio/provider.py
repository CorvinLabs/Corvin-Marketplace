"""Canvas Studio - CorvinOS-loadable provider (first-party plugin, buildin tier).

``plugin_type`` is ``web_surface``: the contribution is a console panel (``console_panel`` in
plugin.yaml - the sidebar entry "Canvas Studio" appears on enable and leaves on disable/uninstall).
The paint program is ``src/canvas-panel.js``; drawings are stored and audited by CorvinOS's canvas
routes (``/v1/console/canvas``). ``on_load`` takes no provider slot and starts nothing.
"""
from __future__ import annotations

from pathlib import Path

from corvin_plugins.protocol import HealthStatus, PluginContext


class CanvasStudioPlugin:
    plugin_id = "canvas_studio"
    plugin_type = "web_surface"
    version = "1.0.0"
    display_name = "Canvas Studio"

    def __init__(self) -> None:
        self._ctx: PluginContext | None = None

    def on_load(self, ctx: PluginContext) -> None:
        self._ctx = ctx

    def on_unload(self) -> None:
        self._ctx = None

    def health_check(self) -> HealthStatus:
        if not (Path(__file__).resolve().parent / "src" / "canvas-panel.js").is_file():
            return HealthStatus(ok=False, message="src/canvas-panel.js is missing from the plugin directory")
        return HealthStatus(ok=True, message="loaded")
