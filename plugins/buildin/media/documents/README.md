# Documents

Write Word files together with the agent. A CorvinOS installation with this plugin shows "Documents" in the
sidebar.

## What the panel does

- A page view of the document. Click a block to edit it; new blocks come from the toolbar.
- Headings, paragraphs, quotes, code, bulleted and numbered lists (two levels), tables, pictures, drawings,
  page breaks and a table of contents.
- Inline markup in any text: `**bold**`, `*italic*`, `__underline__`, `~~strike~~`, `` `code` ``,
  `[label](https://...)`. Toolbar buttons and Ctrl+B / Ctrl+I / Ctrl+U set it.
- Templates: blank, letter, meeting minutes, report, offer (German or English text).
- Layout: A4 or Letter, portrait or landscape, margins, three themes, header, footer, page numbers.
- Outline, word count, find and replace, undo and redo (50 steps), duplicate and move blocks.
- Drawings: draw in Paint (opens over the page), insert, open again later and update. The agent can draw too.
- Chat: ask the agent to write or change the document; its changes appear within seconds. It cannot overwrite
  what you wrote without having read the latest version.
- Open `.docx` / `.dotx`; download `.docx`, PDF (needs LibreOffice on the host) or Markdown.

## Where it lives

| Part | Place |
|---|---|
| Model, export, import, drawing renderer | here, `src/documents` |
| Storage, enablement, audit | CorvinOS `core/documents` (`<tenant_home>/office/documents/<doc_id>/`) |
| HTTP routes `/v1/console/documents/*` | CorvinOS `corvin_console/routes/documents_api.py` |
| Page | CorvinOS `web-next/src/pages/documents.tsx` |
| Agent tool `assistant.document` | CorvinOS `corvin_operator/forge/forge/documents_tools.py` |

Audit events (`documents.*`) carry ids, counts, versions and the export hash, never titles, text or paths.
Nothing leaves the machine. GDPR Art. 17: CorvinOS erases every document that names the subject
(layer `L-documents`).

## Limits

- The page view is not pixel exact and does not break pages where Word will; the PDF preview does (LibreOffice).
- Importing is not lossless: comments, footnotes, tracked changes, text boxes and macros are not taken over, the
  design is replaced by the chosen theme, and merged table cells repeat their text. The panel lists what was
  left out.
- The table of contents has no page numbers until Word updates the field (right click, "Update field").
- The drawing renderer approximates shadows (not drawn) and uses DejaVu or Arial for Paint text.
- No track changes, comments or live co-editing between two people.
- Opening the files in Microsoft Word is not verified by tests; LibreOffice is.

## Tests

```bash
python -m pytest tests -q
```
