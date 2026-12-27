# Canvas Studio

A paint program in the CorvinOS console sidebar.

- Shapes, pen and eraser, fill, shadow, dashed and dotted lines, opacity, colour palette.
- Multi-line text with font, size, bold, italic, alignment and colour.
- Layers and layer groups: merge, group, duplicate, delete, undo, move text and images.
- Image import, PNG export, several drawings, full screen.

## Where it lives

| Part | Place |
|---|---|
| Paint program | `src/canvas-panel.js` (this plugin, the only source) |
| Console page | CorvinOS `web-next/src/pages/canvas-studio.tsx`, loading a copy made by `scripts/sync-canvas-panel.sh` |
| VS Code side chat | the `ide_chat` plugin reads `src/canvas-panel.js` at build time |
| Storage, audit, live updates | CorvinOS `core/canvas` and `/v1/console/canvas` |

The page on the sidebar has no chat. To draw together with the agent, open the canvas in a console chat or the VS Code side chat.

## Tests

```bash
node --test tests/*.test.mjs
```
