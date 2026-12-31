"""Mail & Calendar - CorvinOS-loadable provider.

``plugin_type`` is ``web_surface``: the contribution is the sidebar page "Mail & Calendar". The protocols (IMAP,
SMTP, MIME, iCalendar) are ``src/mail``; CorvinOS loads them for its ``/v1/console/mail`` routes and the agent tool,
only for a tenant that enabled the plugin. ``on_load`` takes no provider slot and starts nothing.
"""
from __future__ import annotations

from pathlib import Path

from corvin_plugins.protocol import HealthStatus, PluginContext


class MailPlugin:
    plugin_id = "mail"
    plugin_type = "web_surface"
    version = "1.0.0"
    display_name = "Mail & Calendar"

    def __init__(self) -> None:
        self._ctx: PluginContext | None = None

    def on_load(self, ctx: PluginContext) -> None:
        self._ctx = ctx

    def on_unload(self) -> None:
        self._ctx = None

    def health_check(self) -> HealthStatus:
        if not (Path(__file__).resolve().parent / "src" / "mail" / "transport.py").is_file():
            return HealthStatus(ok=False, message="src/mail is missing from the plugin directory")
        return HealthStatus(ok=True, message="loaded")
