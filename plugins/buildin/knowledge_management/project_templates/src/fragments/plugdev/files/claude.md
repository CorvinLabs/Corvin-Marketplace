## Plugin and panel
- The plugin lives in `plugin/`. Its complete source belongs in the Corvin-Marketplace repository when it is published: a
  `plugin.json` alone is not a plugin, and CorvinOS does not keep a copy of a plugin's source.
- `plugin/plugin.yaml` is a declaration the host reads: say what the code really does (network, personal data). A field that
  promises a guarantee the code cannot keep is worse than an absent field. Never put a secret or a personal value in it - a
  manifest is public.
- A plugin you write yourself is `community` origin when it is installed, whatever its manifest claims, and enabling it needs
  your consent. Do not add code that tries to change that.
- The panel (`plugin/panel/`) is one self-contained HTML file with inline style and script. It runs in a sandboxed frame
  without network access: no external script, no `<base>` tag, no request to another host, at most 256 KiB. Show an empty,
  a loading, a failed and a filled state.
- Do not declare `element_kind: iframe` in `console_panel` until the console can mount a sandboxed custom panel; until
  then the plugin appears in the sidebar as the generic plugin inspector.
- `plugin_type` must be one of the types `corvin plugin types` lists - run it before writing code, because some types
  register and are never called. For a typed scaffold start from `corvin plugin new`.
- A plugin never weakens an audit, consent or house-rules mechanism and never writes the audit chain itself.
- Write the failing test first (`plugin/tests/`), then the change.
