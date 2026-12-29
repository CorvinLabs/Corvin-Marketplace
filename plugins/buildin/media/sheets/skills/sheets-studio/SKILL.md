---
name: sheets-studio
description: Build and edit spreadsheets (.xlsx, .csv) together with the user, with formulas and charts. Use when the user wants a table, calculation, budget, invoice or an Excel or CSV file built or changed.
---

# Sheets Studio in chat

In CorvinOS use `assistant.sheet` and, for files across apps, `assistant.files`:

1. `list`, or `create {title, template: blank|budget|invoice|tasks, lang: de|en}`.
2. Write a whole table with one op: `{op: set_rows, at: "A1", rows: [["Item","Qty"],["Apple",3]]}`.
   Cells starting with `=` are formulas. Single cells: `{op: set_cells, cells: {"C2": "=A2*B2"}}`.
3. Style the header, freeze it, add `{op: add_chart, type, range, title}`.
4. `show` returns the computed values; fix `#...` errors before reporting done.
5. `export {format: xlsx|csv}`.
