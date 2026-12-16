"""
Editable economic calendar. One JSON file per machine, stored under DATA_DIR
so Railway's volume keeps it across deploys.

Record shape:
    {"id": str, "when": ISO-8601 datetime IST,
     "label": str, "note": str, "impact": "high|med|low", "region": "IN|US|EU|GB|JP|GLOBAL"}
"""
from __future__ import annotations

import json
import os
import threading
import uuid
from datetime import datetime
from pathlib import Path
from typing import Optional

from config import settings

_lock = threading.Lock()


def _path() -> Path:
    root = Path(os.environ.get("KAL_SETUP_DIR") or Path(settings.DATA_DIR) / "kal_ka_setup")
    root.mkdir(parents=True, exist_ok=True)
    return root / "economic_calendar.json"


def read() -> list[dict]:
    p = _path()
    if not p.exists():
        return _seed()
    try:
        with p.open("r", encoding="utf-8") as fh:
            data = json.load(fh)
        return data if isinstance(data, list) else []
    except Exception:
        return []


def write(items: list[dict]) -> list[dict]:
    """Full replace. Each item is normalised + given an id if missing."""
    norm = []
    for raw in items or []:
        try:
            when = str(raw.get("when") or "")
            datetime.fromisoformat(when.replace("Z", "+00:00"))
        except Exception:
            continue
        norm.append({
            "id": str(raw.get("id") or uuid.uuid4().hex[:10]),
            "when": when,
            "label": str(raw.get("label") or "")[:160],
            "note": str(raw.get("note") or "")[:400],
            "impact": (raw.get("impact") or "med").lower(),
            "region": (raw.get("region") or "GLOBAL").upper(),
        })
    with _lock:
        p = _path()
        tmp = p.with_suffix(".tmp")
        with tmp.open("w", encoding="utf-8") as fh:
            json.dump(norm, fh, indent=2)
        tmp.replace(p)
    return norm


def upcoming(hours: int = 48) -> list[dict]:
    """The next ``hours`` worth of events, in chronological order."""
    now = datetime.now()
    out = []
    for it in read():
        try:
            when = datetime.fromisoformat(it["when"].replace("Z", "+00:00"))
            if when.tzinfo is not None:
                when = when.replace(tzinfo=None)
            delta = (when - now).total_seconds()
            if 0 <= delta <= hours * 3600:
                out.append({**it, "in_hours": round(delta / 3600, 1)})
        except Exception:
            continue
    return sorted(out, key=lambda x: x["when"])


def _seed() -> list[dict]:
    """A lean starter list so the UI isn't empty on first boot."""
    today = datetime.now().replace(minute=0, second=0, microsecond=0)
    return [
        {"id": "seed_us_cpi", "when": today.replace(hour=19).isoformat(),
         "label": "US CPI data", "note": "Watch for market reaction after 7 PM IST",
         "impact": "high", "region": "US"},
        {"id": "seed_expiry", "when": today.replace(hour=15, minute=30).isoformat(),
         "label": "Weekly expiry — index options",
         "note": "Elevated gamma into close", "impact": "high", "region": "IN"},
    ]
