"""Daily Start - CorvinOS-loadable provider (first-party plugin, buildin tier).

Shape required by the CorvinOS loader: class attributes ``plugin_id``/``plugin_type``/``version``/
``display_name`` and the ``on_load``/``on_unload``/``health_check`` lifecycle.

``plugin_type`` is ``web_surface``: what this plugin contributes is a console panel
(``console_panel`` in plugin.yaml - the sidebar entry "Daily Start" appears on enable and leaves on
disable/uninstall). The behaviour lives in ``src/daily_start_core`` and is driven through the
console's ``/v1/console/daily-start`` routes, which load that package from this directory and
answer 404 while the plugin is not installed and enabled for the tenant. ``on_load`` takes NO
provider slot and starts nothing.
"""
from __future__ import annotations

from pathlib import Path

from corvin_plugins.protocol import HealthStatus, PluginContext


class DailyStartPlugin:
    plugin_id = "daily_start"
    plugin_type = "web_surface"
    version = "1.2.2"
    display_name = "Daily Start"

    def __init__(self) -> None:
        self._ctx: PluginContext | None = None

    def on_load(self, ctx: PluginContext) -> None:
        self._ctx = ctx

    def on_unload(self) -> None:
        self._ctx = None

    def health_check(self) -> HealthStatus:
        here = Path(__file__).resolve().parent
        if not (here / "src" / "daily_start_core" / "service.py").is_file():
            return HealthStatus(ok=False, message="daily_start_core is missing from the plugin directory")
        if not (here / "assets" / "daily-start-intro.mp4").is_file():
            return HealthStatus(ok=True, message="loaded (bundled welcome video missing; the chat shows an error instead)")
        return HealthStatus(ok=True, message="loaded")
