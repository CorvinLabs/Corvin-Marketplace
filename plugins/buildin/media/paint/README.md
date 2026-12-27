# Paint

A paint program beside a chat. You and the agent draw on the same canvas.

- Shapes, pen and eraser, fill, shadow, dashed and dotted lines, opacity, colour palette.
- Multi-line text with font, size, bold, italic, alignment and colour.
- Layers and layer groups: merge, group, duplicate, delete, move text and images. Undo and redo.
- Image import, PNG export (1920 x 1200), several named drawings, full screen.
- Strokes made while the console is away wait and are saved when it is back.
- Chat under the drawing with microphone, attachments and project choice. "Draw a house" and watch it build up.

Paint is a standard plugin: a new CorvinOS installation has it, enabled, from the first start.

## Where the parts live

| Part | Place |
|---|---|
| Paint program | `src/canvas-panel.js` (this plugin, the only source) |
| Console page | CorvinOS `web-next/src/pages/paint.tsx`, loading a copy made by `scripts/sync-canvas-panel.sh` |
| VS Code side chat | the `ide_chat` plugin reads `src/canvas-panel.js` at build time |
| Storage, audit, live updates | CorvinOS `core/canvas` and `/v1/console/canvas` |
| Agent tools | CorvinOS `corvin_operator/forge/forge/canvas_tools.py` |

## Data

A drawing is stored in the tenant's own folder on this machine and leaves it only when you export it, or when you ask the
agent about it: the agent then reads the drawing with the engine your chat uses. Every change is recorded in the audit
trail, without its content. Erasing a person's data removes the drawings of their chats; drawings of the Paint page carry no
name and have to be deleted in the program.

## Requirements

CorvinOS with the Paint page (December 2026 or later). On an older version the sidebar shows the plugin's status page instead.

## Tests

```bash
node --test tests/*.test.mjs
```

`tests/panel-browser.test.mjs` runs the program in Chromium and is skipped without Playwright; set `PLAYWRIGHT_DIR` to a
directory whose `node_modules` has it.
