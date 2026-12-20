# Sketch an idea (a shared IDE window)

An IDE window for VS Code (shown by the `ide_chat` extension) that puts the sketch tool next to your code: draw what you
mean, add a question, and press **Ask about this sketch**. The window fills a chat message - a short description of the
drawing plus your question - that you can still edit before you send it. Rate the answer to teach the window's learning
loop what helps.

## What this plugin is

A **surface plugin** (Corvin-Knowledge CONCEPT-0152, ADR-2365, ADR-2366): data only, no code.

- `plugin.yaml` - `plugin_type: surface`, `surface_file: sketch_window.corvin-surface.json`
- `sketch_window.corvin-surface.json` - the window in the `corvin.surface` v1 format: a heading, a short text, the
  host tool `sketch`, a question field and one `chat_prompt` action; `integrity.sha256` over the canonical file

Installing it from the Marketplace runs the same checker as importing the file by hand
(`POST /v1/console/ide/surfaces/import`, preview then confirm). The window needs the `sketch` host tool version 2 or
newer (ide_chat 0.6.32+).

## Share or change it

Export any installed window with `GET /v1/console/ide/surfaces/<plugin_id>/export` (or "Share window" in the IDE) and
send the file. To change this one, edit the JSON and seal it again: the hash covers the whole file without its
`integrity` block, so an edited file without a new hash is refused.

## Tests

CorvinOS `core/console/tests/test_ide_surface_sketch_e2e.py` (import, export to disk, import on a second install,
invoke, audit before the learning run, rating) and `core/console/tests/test_surface_marketplace_install_e2e.py`
(installing this directory).
