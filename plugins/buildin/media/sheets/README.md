# Sheets

Spreadsheets built together with the agent. A CorvinOS installation with this plugin shows "Sheets" in the sidebar.

## What the panel does

- A grid with a formula bar: type, navigate with the keyboard, select ranges, paste blocks from other spreadsheets.
- Formulas: arithmetic, comparison, `&`, other sheets, SUM, AVERAGE, MIN, MAX, COUNT, COUNTA, IF, IFERROR, AND, OR,
  NOT, ROUND, ABS, INT, MOD, SQRT, POWER, PRODUCT, MEDIAN, SUMIF, COUNTIF, AVERAGEIF, SUMPRODUCT, VLOOKUP, INDEX,
  MATCH, LEN, UPPER, LOWER, TRIM, LEFT, RIGHT, MID, CONCAT, TODAY.
- Bold, italic, colours, alignment, number formats; insert, delete and sort; frozen header rows; several sheets.
- Bar, line and pie charts.
- Templates: blank, budget, invoice, task list (German or English).
- Undo and redo (50 steps). The agent cannot overwrite what you wrote without having read the latest version.
- Open `.xlsx`, `.xlsm` (without macros), `.csv`, `.tsv`; download `.xlsx` (formulas and charts) or `.csv`.
- Connected to the office suite: a range becomes a linked table in a document, a range or chart becomes a picture
  in a document, slide or Paint drawing; all files are in the shared Storage.

## Where it lives

| Part | Place |
|---|---|
| Model, formulas, `.xlsx`/`.csv`, charts | here, `src/sheets` |
| Storage, enablement, audit | CorvinOS `core/sheets` (`<tenant_home>/office/sheets/<wb_id>/`) |
| HTTP routes `/v1/console/sheets/*` | CorvinOS `corvin_console/routes/sheets_api.py` |
| Page | CorvinOS `web-next/src/pages/sheets.tsx` |
| Agent tool `assistant.sheet` | CorvinOS `corvin_operator/forge/forge/sheets_tools.py` |

Audit events (`sheets.*`) carry ids, counts, versions and hashes, never names, cell contents or paths.
Nothing leaves the machine. GDPR Art. 17: CorvinOS erases every workbook that names the subject.

## Limits

- 20 sheets, 10 000 rows, 200 columns, 50 000 cells per workbook.
- Importing is not lossless: charts, pictures, comments, merged cells, pivot tables, macros and conditional
  formatting are not taken over; the panel lists what was left out.
- Only the functions above are computed here; another one shows `#NAME?` although Excel may know it.
- Opening the files in Microsoft Excel is not covered by automated tests; LibreOffice is.

## Tests

```bash
python -m pytest tests -q
```
