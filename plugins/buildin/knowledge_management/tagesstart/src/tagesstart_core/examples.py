"""The starter entries a new Tagesstart shows, so the panel is never an empty page.

Every one is CLEARLY an example: its title starts with "Beispiel:" (in the panel, the
knowledge base and the chat alike) and it carries ``example: true``, so "Remove examples"
deletes exactly these and nothing a person wrote. Each has a stable key; seeding twice never
creates a second copy (``service.seed_examples``).
"""
from __future__ import annotations

from datetime import datetime, time, timedelta
from typing import List, Optional, Tuple

PREFIX = "Beispiel: "

# (key, kind, title without prefix, hour of the reminder or None)
EXAMPLES: List[Tuple[str, str, str, Optional[int]]] = [
    ("goal-air", "goal", "20 Minuten an die frische Luft", None),
    ("goal-three", "goal", "Die drei wichtigsten Dinge für heute aufschreiben", None),
    ("shop-oatmilk", "shopping", "Hafermilch", None),
    ("shop-apples", "shopping", "Äpfel", None),
    ("rem-water", "reminder", "Ein Glas Wasser trinken", 15),
    ("note-weekend", "note", "Ideen für das Wochenende sammeln", None),
]


def due_for(hour: Optional[int], now: datetime) -> Optional[datetime]:
    if hour is None:
        return None
    cand = datetime.combine(now.date(), time(hour, 0), tzinfo=now.tzinfo)
    return cand if cand > now else cand + timedelta(days=1)
