---
name: documents-studio
description: Write and edit Word (.docx) documents together with the user, with tables and Paint-style drawings. Use when the user wants a document, letter, report, minutes, offer or a .docx built or changed.
---

# Documents Studio in chat

In CorvinOS use the tool `assistant.document` (Documents panel):

1. `list`, or `create {title, template: blank|letter|minutes|report|offer, lang: de|en}`.
2. Write with one `apply` call: `{op: add_markdown, markdown}` takes headings, lists, tables, quotes,
   code, `[TOC]` and `<!-- pagebreak -->`.
3. Change with `show` first (block ids, version), then `update_block` / `convert_block` / `remove_block`.
4. Pictures: a `drawing` block takes Paint layers on a 960x600 sheet; an `image` block takes a PNG or JPEG file
   inside the workspace.
5. `export {format: docx|pdf}` and report the warnings.
