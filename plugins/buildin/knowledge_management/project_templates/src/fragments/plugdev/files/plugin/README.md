# {{project.title}} - plugin and panel

What it does (two sentences, to be written): _who uses it and what they get._

## Layout

| Path | What |
|---|---|
| `plugin.yaml` | The manifest the host reads: id, type, version, what the plugin touches, its console panel. |
| `provider.py` | The plugin class: `on_load`, `on_unload`, `health_check`. |
| `panel/index.html` | The panel page: one file, inline style and script, no network. |
| `panel/surface.yaml` | Names the panel's entry file. It declares no sandbox rights - the host derives them. |
| `tests/test_provider.py` | The lifecycle test. Run `python -m pytest plugin/tests`. |

## Before you publish

1. Run `corvin plugin types` and pick the `plugin_type` that matches what the plugin does; edit `plugin.yaml` and
   `provider.py` together.
2. Make `plugin.yaml` say what the code really does: `network_egress`, `pii_risk`, `requires_consent`.
3. In Corvin-Marketplace the plugin is a folder `plugins/<tier>/<category>/<name>/` with `plugin.json` (the index entry),
   `plugin.yaml`, `provider.py`, `src/`, `tests/` and a `README.md` - the source is complete there, not here and there.
4. The panel needs all four states: empty, loading, failed, filled.
