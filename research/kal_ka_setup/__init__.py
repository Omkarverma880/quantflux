"""
Kal Ka Trading Setup — next-session pre-market report for NIFTY and SENSEX.

Isolated package: reads from market_store, oi_lab, index_straddle, market_pulse,
oi_autotrade.contracts, institutional_flow — writes only to its OWN tables
(``kal_setup_level``, ``kal_setup_snapshot``, ``kal_setup_poll``). Nothing in
the OI Lab, OI X-Ray 1 or 2 engines, Scalper, Auto Trade or any existing
module is mutated by this package.

Public surface (what the route and the UI call):

    snapshot.build(db, broker, day, index)   → dict
    snapshot.load(db, day, index)            → dict | None
    snapshot.save(db, day, index, payload)   → None
    levels.publish(db, user_id, day, index, items) → list
    levels.evaluate(db, user_id, day, index, bars) → dict
    calendar.read()                          → list
    calendar.write(items)                    → list
    pattern_scan.run(index, rule, years)     → dict
"""
from __future__ import annotations

INDICES = ("NIFTY", "SENSEX")

__all__ = ["INDICES"]
