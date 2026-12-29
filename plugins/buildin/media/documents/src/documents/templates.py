"""Start points: Markdown in German and English, plus page settings."""
from __future__ import annotations

TEMPLATES: dict[str, dict] = {
    "blank": {"label": "Blank", "settings": {}, "de": "", "en": ""},
    "letter": {
        "label": "Letter", "settings": {"theme": "business", "page_numbers": False},
        "de": "Vorname Name · Straße 1 · 12345 Ort\n\nEmpfänger GmbH\n\nMusterweg 2\n\n54321 Stadt\n\n"
              "Ort, den 1. Januar\n\n**Betreff: Worum es geht**\n\nSehr geehrte Damen und Herren,\n\n"
              "schreiben Sie hier Ihr Anliegen.\n\nMit freundlichen Grüßen\n\nVorname Name",
        "en": "Your Name · 1 Street · 12345 City\n\nRecipient Ltd.\n\n2 Sample Road\n\n54321 Town\n\n"
              "City, January 1\n\n**Subject: What this is about**\n\nDear Sir or Madam,\n\nWrite your request here."
              "\n\nKind regards\n\nYour Name",
    },
    "minutes": {
        "label": "Meeting minutes", "settings": {"theme": "corvin"},
        "de": "# Protokoll\n\n| Termin | |\n| --- | --- |\n| Ort | |\n| Teilnehmende | |\n| Protokoll | |\n\n"
              "## Tagesordnung\n\n1. Punkt eins\n2. Punkt zwei\n\n## Ergebnisse\n\n- Ergebnis\n\n## Aufgaben\n\n"
              "| Aufgabe | Wer | Bis |\n| --- | --- | --- |\n| | | |",
        "en": "# Meeting minutes\n\n| Date | |\n| --- | --- |\n| Place | |\n| Attendees | |\n| Minutes by | |\n\n"
              "## Agenda\n\n1. Item one\n2. Item two\n\n## Decisions\n\n- Decision\n\n## Actions\n\n"
              "| Action | Owner | Due |\n| --- | --- | --- |\n| | | |",
    },
    "report": {
        "label": "Report", "settings": {"theme": "corvin"},
        "de": "# Titel des Berichts\n\n[TOC]\n\n<!-- pagebreak -->\n\n## Zusammenfassung\n\n"
              "Die wichtigsten Ergebnisse in drei Sätzen.\n\n## Ausgangslage\n\nWorum geht es?\n\n## Ergebnisse\n\n"
              "Was wurde herausgefunden?\n\n## Nächste Schritte\n\n- Schritt",
        "en": "# Report title\n\n[TOC]\n\n<!-- pagebreak -->\n\n## Summary\n\nThe main results in three sentences."
              "\n\n## Background\n\nWhat is this about?\n\n## Findings\n\nWhat was found?\n\n## Next steps\n\n- Step",
    },
    "offer": {
        "label": "Offer", "settings": {"theme": "business"},
        "de": "# Angebot\n\nAngebot Nr. 001 für Empfänger GmbH\n\n## Leistungen\n\n"
              "| Position | Menge | Einzelpreis | Gesamt |\n| --- | --- | --- | --- |\n| Leistung | 1 | 0,00 € | 0,00 € |"
              "\n\n**Summe netto: 0,00 €** zzgl. 19 % USt.\n\n## Bedingungen\n\nGültig 30 Tage. Zahlbar innerhalb "
              "von 14 Tagen.",
        "en": "# Offer\n\nOffer no. 001 for Recipient Ltd.\n\n## Services\n\n"
              "| Item | Qty | Unit price | Total |\n| --- | --- | --- | --- |\n| Service | 1 | 0.00 | 0.00 |\n\n"
              "**Net total: 0.00** plus VAT.\n\n## Terms\n\nValid for 30 days. Payable within 14 days.",
    },
}


def ops(name: str, lang: str) -> list[dict]:
    """The ops that fill a new document from a template; empty for a blank one."""
    from .model import DocumentError

    template = TEMPLATES.get(name)
    if template is None:
        raise DocumentError(f"template must be one of {', '.join(TEMPLATES)}")
    out = []
    if template["settings"]:
        out.append({"op": "set_settings", "settings": template["settings"]})
    text = template["de" if lang == "de" else "en"]
    if text:
        out.append({"op": "add_markdown", "markdown": text})
    return out
