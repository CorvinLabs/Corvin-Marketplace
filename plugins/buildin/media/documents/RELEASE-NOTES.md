# Release notes

## 1.2.0 (2026-12-29)

- Text with * or _ in it (5*3*2, snake_case, signature lines) stays as it is; a backslash shows a marker literally.
- Opening .docx: text boxes, fields, content controls, Word's own lists, page breaks inside a paragraph and long tables come over; what does not is named.
- Photos from phones and CMYK pictures work; damaged ones are refused at once. Numbered sub-items start over correctly.
- Very large or hostile files are refused quickly. The agent cannot change title or page setup it has not seen.

## 1.1.0 (2026-12-29)

- Tables can be linked to a Sheets range and refreshed.
- Documents live in the shared office storage.

## 1.0.0 (2026-12-29)

First release.

- Documents panel: write a Word file together with the agent.
- Headings, text, lists, tables, pictures, Paint drawings, code, page breaks, table of contents.
- Templates, themes, page setup, header, footer, page numbers, undo/redo, find and replace.
- Open `.docx`; download `.docx`, PDF or Markdown.
