"""
Equity X-Ray — persistent tables, isolated from every other engine.

Two new tables, both auto-created by ``Base.metadata.create_all`` on next server start:

    equity_score_watchlist
        One row per (user, symbol). The user's curated list of stocks to score.

    equity_score_tick
        Append-only per-minute score history. One row per (user, symbol, date, minute),
        enforced by a unique constraint so a race can never double-insert.

Nothing in any other module reads or writes these tables.
"""
from __future__ import annotations

from datetime import datetime

from sqlalchemy import (
    Column, DateTime, Date, Float, Integer, String, Index, UniqueConstraint, Boolean,
)

from core.database import Base

try:
    from sqlalchemy.dialects.postgresql import JSONB
except Exception:  # pragma: no cover
    from sqlalchemy import JSON as JSONB  # type: ignore


class EquityScoreWatchlist(Base):
    """One row per (user, symbol). The equity scorer only touches symbols on this list."""
    __tablename__ = "equity_score_watchlist"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, nullable=False, index=True)
    symbol = Column(String(32), nullable=False)           # NSE tradingsymbol, e.g. "RELIANCE"
    exchange = Column(String(8), nullable=False, default="NSE")
    display_name = Column(String(80))                     # optional friendly label
    enabled = Column(Boolean, default=True, nullable=False)
    created_at = Column(DateTime, default=datetime.utcnow, nullable=False)

    __table_args__ = (
        UniqueConstraint("user_id", "symbol", "exchange", name="uq_equity_watch_user_sym"),
    )


class EquityScoreTick(Base):
    """One scored tick per symbol per minute. Append-only; unique on (user, symbol, date, minute)."""
    __tablename__ = "equity_score_tick"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, nullable=False, index=True)
    symbol = Column(String(32), nullable=False, index=True)
    exchange = Column(String(8), nullable=False, default="NSE")

    trading_date = Column(Date, nullable=False)
    minute = Column(Integer, nullable=False)              # IST wall minute (hour*60 + minute)
    at = Column(DateTime, default=datetime.utcnow, nullable=False)

    score = Column(Float)                                 # -100 .. +100
    label = Column(String(20))                            # Strong Bullish / Bullish / Neutral / Bearish / Strong Bearish
    last_price = Column(Float)
    day_change_pct = Column(Float)
    components = Column(JSONB, default=dict)              # [{name, weight, value, contribution, skipped}]

    __table_args__ = (
        UniqueConstraint("user_id", "symbol", "trading_date", "minute",
                         name="uq_equity_tick_user_sym_min"),
        Index("ix_equity_tick_user_date", "user_id", "trading_date"),
    )
