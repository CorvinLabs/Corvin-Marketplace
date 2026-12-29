"""Documents - CorvinOS-loadable provider (first-party plugin, buildin tier).

``plugin_type`` is ``web_surface``: the contribution is the sidebar page "Documents" (``console_panel`` in
plugin.yaml). The document model, export and import are ``src/documents``; CorvinOS loads them from here for
its ``/v1/console/documents`` routes and the agent tool, only for a tenant that enabled the plugin.
``on_load`` takes no provider slot and starts nothing.
"""
from __future__ import annotations

import importlib.util
from pathlib import Path

from corvin_plugins.protocol import HealthStatus, PluginContext


class DocumentsPlugin:
    plugin_id = "documents"
    plugin_type = "web_surface"
    version = "1.2.0"
    display_name = "Documents"

    def __init__(self) -> None:
        self._ctx: PluginContext | None = None

    def on_load(self, ctx: PluginContext) -> None:
        self._ctx = ctx

    def on_unload(self) -> None:
        self._ctx = None

    def health_check(self) -> HealthStatus:
        if not (Path(__file__).resolve().parent / "src" / "documents" / "model.py").is_file():
            return HealthStatus(ok=False, message="src/documents is missing from the plugin directory")
        if importlib.util.find_spec("docx") is None:
            return HealthStatus(ok=False, message="python-docx is not installed; export is unavailable")
        return HealthStatus(ok=True, message="loaded")
