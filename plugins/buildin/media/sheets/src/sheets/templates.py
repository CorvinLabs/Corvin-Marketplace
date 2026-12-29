"""Start points for a new workbook, German and English."""
from __future__ import annotations

_HEAD = {"bold": True, "fill": "#f4e8d4"}


def _sheet(rows: list, money: str | None = None, chart: dict | None = None) -> list[dict]:
    width = chr(64 + len(rows[0]))
    ops = [{"op": "set_rows", "at": "A1", "rows": rows}, {"op": "set_style", "range": f"A1:{width}1", "style": _HEAD},
           {"op": "freeze", "rows": 1}, {"op": "set_width", "column": "A", "width": 180}]
    if money:
        ops.append({"op": "set_style", "range": money, "style": {"format": "currency"}})
    if chart:
        ops.append({"op": "add_chart", **chart})
    return ops


def _budget(de: bool) -> list[dict]:
    head = ["Posten", "Plan", "Ist", "Differenz"] if de else ["Item", "Plan", "Actual", "Difference"]
    names = ["Miete", "Personal", "Marketing"] if de else ["Rent", "Staff", "Marketing"]
    rows = [head] + [[n, p, a, f"=B{i}-C{i}"] for i, (n, p, a) in
                     enumerate(zip(names, (1200, 8000, 1500), (1200, 7600, 1900)), 2)]
    rows.append(["Summe" if de else "Total", "=SUM(B2:B4)", "=SUM(C2:C4)", "=SUM(D2:D4)"])
    return _sheet(rows, "B2:D5", {"type": "bar", "range": "A1:C4", "title": "Plan / Ist" if de else "Plan / Actual"})


def _invoice(de: bool) -> list[dict]:
    head = ["Leistung", "Menge", "Einzelpreis", "Gesamt"] if de else ["Service", "Qty", "Unit price", "Total"]
    rows = [head, ["Beratung" if de else "Consulting", 2, 120, "=B2*C2"], ["", "", "", "=B3*C3"],
            ["", "", "", "=B4*C4"], ["Netto" if de else "Net", "", "", "=SUM(D2:D4)"],
            ["USt. 19 %" if de else "VAT 19 %", "", "", "=ROUND(D5*0.19,2)"],
            ["Brutto" if de else "Gross", "", "", "=D5+D6"]]
    return _sheet(rows, "C2:D7")


def _list(de: bool) -> list[dict]:
    head = ["Aufgabe", "Wer", "Bis", "Erledigt"] if de else ["Task", "Owner", "Due", "Done"]
    return _sheet([head, ["", "", "", ""]])


TEMPLATES = {
    "blank": {"label": "Blank", "ops": lambda de: []},
    "budget": {"label": "Budget", "ops": _budget},
    "invoice": {"label": "Invoice", "ops": _invoice},
    "tasks": {"label": "Task list", "ops": _list},
}


def ops(name: str, lang: str) -> list[dict]:
    from .model import WorkbookError

    template = TEMPLATES.get(name)
    if template is None:
        raise WorkbookError(f"template must be one of {', '.join(TEMPLATES)}")
    return template["ops"](lang == "de")
