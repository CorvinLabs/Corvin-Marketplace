# Release notes

## 1.4.1 (2026-12-29)

- Opening .pptx: shapes without fill and theme colours look right; rotation, hyperlinks, hidden slides and backgrounds that are left out are named.
- Font sizes, titles, pictures and templates that would break the file are refused at once.
- Undo in a copied presentation stays in the copy. The agent cannot change theme, order or narration it has not seen.

## 1.4.0 (2026-12-28)

First release. Slides is a standard plugin: a new CorvinOS installation has it from the first start, and it is
listed in the marketplace.

- Build a presentation together with the agent: the chat is beside the slide, both edit the same deck, undo takes
  the last change back.
- Text, shapes, drawings made with Paint, pictures, MP4 video (also finished CorvinTV videos) and audio.
- Speaker notes read aloud through the CorvinOS voice chain.
- Download a real `.pptx` for Microsoft PowerPoint or LibreOffice Impress: editable shapes, embedded media,
  notes. The narration is a speaker symbol bottom right; a click starts and stops it, nothing plays by itself.
- Open an existing `.pptx` or `.potx`; use a company file as design template; themes light, dark and paper.
- Present from the console: full screen, or presenter view with notes and clock and a window for the beamer.

Limits: opening a presentation takes over no charts, transitions or animations. Playback in Microsoft PowerPoint
and a real second display are not covered by automated tests.
