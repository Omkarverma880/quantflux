"""
Snapshot orchestrator — composes every section into one JSON payload and
caches it in ``kal_setup_snapshot``.

    build(db, broker, day, index, user_id)   # computes fresh, writes cache
    load(db, user_id, day, index)            # reads cache, computes if missing
    rebuild(db, broker, user_id, day, index) # force refresh
"""
from __future__ import annotations

from datetime import date, datetime, timedelta
from typing import Optional

from core.logger import get_logger
from research.kal_ka_setup import report as RP
from research.kal_ka_setup.models import KalSetupSnapshot

logger = get_logger("research.kal_ka_setup.snapshot")


def _normalise_date(d) -> date:
    if isinstance(d, date):
        return d
    if isinstance(d, str) and d:
        return date.fromisoformat(d[:10])
    raise ValueError("date is required")


def build(db, broker, user_id: int, computed_for: date, index: str) -> dict:
    """Compute a full snapshot and write it to the cache.

    ``computed_for`` is the session whose close we read (today's close).
    ``trading_date`` of the row is tomorrow — the session the plan is FOR.
    """
    index = index.upper()
    computed_for = _normalise_date(computed_for)
    tomorrow = computed_for + timedelta(days=1)
    sections: dict = {}

    # Each section computed in a try/except so one failure doesn't take the page down
    def _safe(key, fn, *a, **kw):
        try:
            sections[key] = fn(*a, **kw)
        except Exception as exc:
            logger.warning("section %s failed: %s", key, exc)
            sections[key] = {"ok": False, "why": f"{type(exc).__name__}: {exc}"[:200]}

    _safe("cover",       RP.section_cover,        index, computed_for)
    _safe("report_card", RP.section_report_card,  db, user_id, index, computed_for)
    _safe("day_story",   RP.section_day_story,    index, computed_for)
    _safe("globals",     RP.section_global,       index, computed_for)
    _safe("technicals",  RP.section_technicals,   index, computed_for)
    _safe("smart_money", RP.section_smart_money,  index, computed_for)
    _safe("chain",       RP.section_option_chain, broker, index)
    _safe("historical",  RP.section_historical,   index, computed_for)
    _safe("risk_radar",  RP.section_risk_radar)
    _safe("levels",      RP.section_levels,       index, computed_for, sections.get("chain"))
    _safe("expiry_rules", RP.section_expiry_rules)
    _safe("poll_default", RP.section_poll_default, index, sections.get("levels"))

    payload = {
        "version": 1,
        "index": index,
        "computed_for": computed_for.isoformat(),
        "trading_date": tomorrow.isoformat(),
        "built_at": datetime.utcnow().isoformat(),
        "sections": sections,
    }
    save(db, user_id, tomorrow, index, computed_for, payload)
    return payload


def save(db, user_id: int, trading_date: date, index: str,
         computed_for: date, payload: dict) -> None:
    row = (db.query(KalSetupSnapshot)
             .filter(KalSetupSnapshot.user_id == user_id,
                     KalSetupSnapshot.index_key == index.upper(),
                     KalSetupSnapshot.trading_date == trading_date).first())
    if row is None:
        row = KalSetupSnapshot(user_id=user_id, index_key=index.upper(),
                                trading_date=trading_date,
                                computed_for=computed_for, payload=payload)
        db.add(row)
    else:
        row.computed_for = computed_for
        row.payload = payload
        row.built_at = datetime.utcnow()
    db.commit()


def load(db, user_id: int, trading_date: date, index: str) -> Optional[dict]:
    row = (db.query(KalSetupSnapshot)
             .filter(KalSetupSnapshot.user_id == user_id,
                     KalSetupSnapshot.index_key == index.upper(),
                     KalSetupSnapshot.trading_date == trading_date).first())
    if row is None:
        return None
    return row.payload


def latest(db, user_id: int, index: str) -> Optional[dict]:
    row = (db.query(KalSetupSnapshot)
             .filter(KalSetupSnapshot.user_id == user_id,
                     KalSetupSnapshot.index_key == index.upper())
             .order_by(KalSetupSnapshot.trading_date.desc()).first())
    return row.payload if row else None
