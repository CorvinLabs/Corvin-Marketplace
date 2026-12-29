"""Child Safety - CorvinOS-loadable provider (first-party plugin).

The plugin's page ships in the console bundle (``ChildSafetyPage``), its routes in the console
(``routes/child_safety_api.py``) and its logic in ``core/child_safety``. Enabling it makes the sidebar entry and
the API appear; the Guardian layer that enforces the policy is installed by the parent's setup, not at load.
"""
from __future__ import annotations

from corvin_plugins.protocol import HealthStatus, PluginContext


class ChildSafetyProvider:
    plugin_id = "child_safety"
    plugin_type = "web_surface"
    version = "1.0.0"
    display_name = "Child Safety"

    def __init__(self) -> None:
        self._ctx: PluginContext | None = None

    def on_load(self, ctx: PluginContext) -> None:
        self._ctx = ctx

    def on_unload(self) -> None:
        self._ctx = None

    def health_check(self) -> HealthStatus:
        return HealthStatus(ok=True, message="loaded")
