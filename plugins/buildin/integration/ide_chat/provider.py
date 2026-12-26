"""IDE Chat - CorvinOS-loadable provider (first-party plugin).

Shape required by the CorvinOS loader: class attributes ``plugin_id``/``plugin_type``/``version``/
``display_name`` and the ``on_load``/``on_unload``/``health_check`` lifecycle.

``plugin_type`` is ``context_retriever`` only as a TAXONOMY label (the closest surface in
``KNOWN_PLUGIN_TYPES``, same as project_templates); ``on_load`` takes NO provider slot and registers
nothing. What this plugin contributes are two IDE packages under ``dist/`` (a VS Code ``.vsix`` and a
JetBrains plugin ZIP) and their source. The IDE clients talk to the console's existing chat and voice
routes from the user's machine; no code of this plugin runs inside the CorvinOS process.
"""
from __future__ import annotations

from pathlib import Path

from corvin_plugins.protocol import HealthStatus, PluginContext

_DIST = Path(__file__).resolve().parent / "dist"


class IdeChatProvider:
    plugin_id = "ide_chat"
    plugin_type = "context_retriever"
    version = "0.6.109"
    display_name = "IDE Chat (VS Code and PyCharm)"

    def __init__(self) -> None:
        self._ctx: PluginContext | None = None

    def on_load(self, ctx: PluginContext) -> None:
        self._ctx = ctx

    def on_unload(self) -> None:
        self._ctx = None

    def health_check(self) -> HealthStatus:
        packages = sorted(p.name for p in _DIST.glob("corvinos-chat*")) if _DIST.is_dir() else []
        if not packages:
            return HealthStatus(ok=False, message="IDE packages missing in dist/")
        return HealthStatus(ok=True, message="IDE packages: " + ", ".join(packages))
