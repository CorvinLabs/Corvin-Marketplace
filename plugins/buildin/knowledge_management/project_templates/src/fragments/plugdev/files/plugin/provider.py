"""{{project.title}} - a CorvinOS plugin (scaffold).

The host loads a plugin through this shape: class attributes ``plugin_id`` / ``plugin_type`` / ``version`` /
``display_name`` and the lifecycle ``on_load`` / ``on_unload`` / ``health_check``. Keep ``plugin_id`` and ``plugin_type``
equal to ``plugin.yaml``.

``plugin_type`` is a taxonomy label taken from ``corvin_plugins.KNOWN_PLUGIN_TYPES``. Some types register successfully and
are never called by anything, so check with ``corvin plugin types`` that the one you choose has a caller before you invest
work. Do not write the audit chain from here: the host records plugin events itself.
"""
from __future__ import annotations

from corvin_plugins.protocol import HealthStatus, PluginContext


class ProjectPlugin:
    plugin_id = "{{project.id}}"
    plugin_type = "context_retriever"
    version = "0.1.0"
    display_name = "{{project.title}}"

    def __init__(self) -> None:
        self._ctx: PluginContext | None = None

    def on_load(self, ctx: PluginContext) -> None:
        self._ctx = ctx

    def on_unload(self) -> None:
        self._ctx = None

    def health_check(self) -> HealthStatus:
        return HealthStatus(ok=self._ctx is not None, message="loaded" if self._ctx is not None else "not loaded")
