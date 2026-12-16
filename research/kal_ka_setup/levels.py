"""
Level persistence + evaluator.

Publish levels for tomorrow's session:
    levels.publish(db, user_id, for_date, index, [{label, level, direction, kind, note}, ...])

Evaluate yesterday's levels against today's bars:
    levels.evaluate(db, user_id, today, index, bars) → [
        {label, level, direction, held: bool, hit_minute, hit_time}
    ]
"""
from __future__ import annotations

from datetime import date, datetime
from typing import Iterable, Optional

from research.kal_ka_setup.models import KalSetupLevel


def _hhmm(m: int) -> str:
    try:
        n = int(m)
    except Exception:
        return "—"
    return f"{n // 60:02d}:{n % 60:02d}"


def list_for(db, user_id: int, for_date: date, index: str) -> list[dict]:
    rows = (db.query(KalSetupLevel)
              .filter(KalSetupLevel.user_id == user_id,
                      KalSetupLevel.index_key == index.upper(),
                      KalSetupLevel.for_date == for_date)
              .order_by(KalSetupLevel.id.asc()).all())
    return [{"id": r.id, "label": r.label, "level": r.level,
             "direction": r.direction, "kind": r.kind, "note": r.note}
            for r in rows]


def publish(db, user_id: int, for_date: date, index: str,
            items: Iterable[dict]) -> list[dict]:
    """Replace the level set for a given (user, index, date). Idempotent."""
    index = index.upper()
    (db.query(KalSetupLevel)
       .filter(KalSetupLevel.user_id == user_id,
               KalSetupLevel.index_key == index,
               KalSetupLevel.for_date == for_date).delete(synchronize_session=False))
    added = []
    for raw in items or []:
        try:
            lvl = float(raw.get("level"))
        except Exception:
            continue
        direction = str(raw.get("direction") or "above").lower()
        if direction not in ("above", "below", "target"):
            direction = "above"
        row = KalSetupLevel(
            user_id=user_id, index_key=index, for_date=for_date,
            label=str(raw.get("label") or "")[:120],
            level=lvl, direction=direction,
            kind=str(raw.get("kind") or "trigger")[:16],
            note=(raw.get("note") or None),
        )
        db.add(row)
        added.append(raw)
    db.commit()
    return list_for(db, user_id, for_date, index)


def evaluate(db, user_id: int, today: date, index: str,
             bars: list[dict]) -> dict:
    """Score the levels published FOR ``today`` against the day's 5-min bars.

    Each bar: ``{minute, open, high, low, close}``. Returns:
        {present: bool, items: [{label, level, direction, held, hit_minute, hit_time}]}
    "Held" means the level was NOT crossed in its stated direction; a level with
    ``direction=above`` is CROSSED when any bar's high >= level AND the close goes
    above. ``below`` is CROSSED when any bar's low <= level AND close goes below.
    ``target`` is HIT when any bar touches the level in any direction.
    """
    levels = list_for(db, user_id, today, index)
    if not levels or not bars:
        return {"present": False, "items": []}
    out = []
    for lv in levels:
        hit_minute: Optional[int] = None
        for b in bars:
            lo = float(b.get("low") or b.get("spot_low") or b.get("close") or 0)
            hi = float(b.get("high") or b.get("spot_high") or b.get("close") or 0)
            cl = float(b.get("close") or b.get("spot") or 0)
            if lv["direction"] == "above" and hi >= lv["level"] and cl >= lv["level"]:
                hit_minute = int(b.get("minute") or b.get("m") or 0); break
            if lv["direction"] == "below" and lo <= lv["level"] and cl <= lv["level"]:
                hit_minute = int(b.get("minute") or b.get("m") or 0); break
            if lv["direction"] == "target" and (lo <= lv["level"] <= hi):
                hit_minute = int(b.get("minute") or b.get("m") or 0); break
        out.append({
            **lv,
            "held": hit_minute is None,
            "hit_minute": hit_minute,
            "hit_time": _hhmm(hit_minute) if hit_minute is not None else None,
        })
    scored = sum(1 for x in out if not x["held"]) if out else 0
    return {"present": True, "items": out,
            "hit_count": scored, "total": len(out),
            "score_pct": round(100.0 * scored / len(out), 1) if out else 0.0}
