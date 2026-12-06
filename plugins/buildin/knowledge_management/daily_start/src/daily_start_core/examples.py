"""The starter entries a new Daily Start shows, so the panel is never an empty page.

Every one is CLEARLY an example: its title starts with "Example:" (in the panel, the
knowledge base and the chat alike) and it carries ``example: true``, so "Remove examples"
deletes exactly these and nothing a person wrote. Each has a stable key; seeding twice never
creates a second copy (``service.seed_examples``).
"""
from __future__ import annotations

from datetime import datetime, time, timedelta
from typing import List, Optional, Tuple

PREFIX = "Example: "

# (key, kind, title without prefix, hour of the reminder or None)
EXAMPLES: List[Tuple[str, str, str, Optional[int]]] = [
    ("goal-air", "goal", "Get 20 minutes of fresh air", None),
    ("goal-three", "goal", "Write down the three most important things for today", None),
    ("shop-oatmilk", "shopping", "Oat milk", None),
    ("shop-apples", "shopping", "Apples", None),
    ("rem-water", "reminder", "Drink a glass of water", 15),
    ("note-weekend", "note", "Collect ideas for the weekend", None),
]


def due_for(hour: Optional[int], now: datetime) -> Optional[datetime]:
    if hour is None:
        return None
    cand = datetime.combine(now.date(), time(hour, 0), tzinfo=now.tzinfo)
    return cand if cand > now else cand + timedelta(days=1)
