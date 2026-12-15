"""Cyber-School - a CorvinOS web_surface plugin: the learning panel for one pupil.

The host loads a plugin through this shape: class attributes ``plugin_id`` / ``plugin_type`` / ``version`` /
``display_name`` and the lifecycle ``on_load`` / ``on_unload`` / ``health_check``. Keep them equal to ``plugin.yaml``.

The plugin itself holds no data and makes no request: the panel (``panel/index.html``) runs sandboxed, keeps the learner
profile in the browser only, and turns a question into a prompt for the chat, where the helper and CorvinTV run.
The host records plugin events itself; this module never writes the audit chain.
"""
from __future__ import annotations

from corvin_plugins.protocol import HealthStatus, PluginContext


class ProjectPlugin:
    plugin_id = "cyber-school"
    plugin_type = "web_surface"
    version = "0.1.0"
    display_name = "Cyber-School"

    def __init__(self) -> None:
        self._ctx: PluginContext | None = None

    def on_load(self, ctx: PluginContext) -> None:
        self._ctx = ctx

    def on_unload(self) -> None:
        self._ctx = None

    def health_check(self) -> HealthStatus:
        return HealthStatus(ok=self._ctx is not None, message="loaded" if self._ctx is not None else "not loaded")
