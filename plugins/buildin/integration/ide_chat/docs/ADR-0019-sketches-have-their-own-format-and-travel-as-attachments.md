# ADR-0019: Sketches have their own format and travel as ordinary attachments

Status: accepted (2026-12-20) · plugin `integration/ide_chat` · Corvin-Knowledge CONCEPT-0150 (Amendment 2, B4), task T-0651

## Context

The operator wants to explain ideas by drawing, first in the chat and later on the idea board of a side chat (CONCEPT-0150). Nothing in
the plugin or the console let a person draw: the only canvases render data (the knowledge graph, the task graph). CorvinTV has a sketch
vocabulary (`corvintv/src/canvas.py`, Corvin-Knowledge ADR-2249), but it is made for a model to author: a 12x6 grid, at most 40 points per
freehand line, at most 40 elements - a person's hand drawing does not fit it. The operator decided on an own format.

## Decision

- **Format `corvin.drawing` v1** (`shared/webview/drawing-format.js`, one file for both IDEs' webviews and the tests): strokes with a tool
  (pen, line, arrow, rect, ellipse, text), a colour, a width and integer points in the drawing's own pixels; fixed limits; validation names
  every error and repairs nothing. Contract in `docs/PROTOCOL.md` ("Sketches").
- **Surface** (`shared/webview/drawing-canvas.js`): mounts into any container, reads and writes the format, renders the PNG from the same
  drawing code it shows (what is saved is what was seen). No network, no host access.
- **Transport: none new.** A sketch is two files - a PNG for the model and the `.drawing.json` to edit it again - handed to the host as the
  existing `attachData` (the path of a pasted image), stored by the console's existing attachments route, sent with the next message. No new
  message type, no console change (ADR-0001: thin client).
- **First place: the chat composer** (pencil button next to Files/Folder). The idea board (CONCEPT-0150, T-0656) mounts the same surface.

### Amendment 1 (2026-12-20, 0.6.32): one module, any size

- The surface is a stand-alone module: layout set by the module itself, theming by the host; `mount()` and `openDialog()` are the two
  ways to add it anywhere (the chat composer now uses `openDialog`). It is the first reusable "tool" of Corvin-Knowledge CONCEPT-0152.
- It fits its container (side bar, editor tab, full screen), keeps the drawing's proportions, never crops, re-fits on every size change
  and draws at the screen's density. The drawing's own coordinates and the PNG's size are independent of the window.
- Test: `tests/webview-sketch.test.mjs` (narrow side bar, wide tab, full screen, 2x density, a plain page with only the two scripts).

## Consequences

- The model sees a sketch as an image; it reads the JSON only when it is asked to (e.g. to redraw it as an explanatory graphic, CONCEPT-0151).
- Two files per sketch in the chat's attachments; removing the chip only drops them from the message, as for every attachment.
- Tests: `tests/drawing-format.test.mjs` (format), `tests/webview-sketch.test.mjs` (the built view in Chromium: drawing with the mouse,
  attaching, the PNG shows the ink, no CSP error), `vscode/test/sketch-suite.js` (real VS Code against a sandbox console: both files are
  stored and come back unchanged).

## Rejected

- CorvinTV's canvas vocabulary as the storage format: too coarse for a hand drawing (grid, 40 points), and it would tie a chat feature to the
  video plugin.
- SVG as the stored drawing: harder to validate, and it can carry script; a closed JSON list of strokes cannot.
- Only a PNG: the drawing could not be edited again or handed to a model as structure.
