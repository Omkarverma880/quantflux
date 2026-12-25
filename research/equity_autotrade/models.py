"""
Equity Auto Trade — isolated ORM tables.

Three new tables, auto-created by ``Base.metadata.create_all`` on next server start:

    equity_auto_symbol_pref
        One row per (user, symbol). Per-stock trading flags — paper_enabled and
        live_enabled. Default: paper OFF, live OFF (user opts in explicitly).

    equity_auto_position
        One row per trade. Lifecycle: PENDING → OPEN → CLOSED (or FAILED).
        Carries entry / exit prices, P&L, mode, reason, auditable events.

    equity_auto_trade_event
        Per-position audit trail — every state transition is logged here with a
        timestamp and payload. Kept separate from the position row so the row
        stays narrow and the events keep a full history.
"""
from __future__ import annotations

from datetime import datetime

from sqlalchemy import (
    Column, DateTime, Date, Float, Integer, String, Index, UniqueConstraint, Boolean,
    ForeignKey,
)

from core.database import Base

try:
    from sqlalchemy.dialects.postgresql import JSONB
except Exception:  # pragma: no cover
    from sqlalchemy import JSON as JSONB  # type: ignore


class EquityAutoSymbolPref(Base):
    """Per-user, per-symbol trading flags. Both default to False.

    paper_enabled   when True, the engine will open PAPER positions for this symbol
    live_enabled    when True AND broker is connected AND app is not in paper-only
                    mode, the engine will place REAL orders. live_enabled + broker
                    is a stricter gate than paper_enabled.
    """
    __tablename__ = "equity_auto_symbol_pref"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, nullable=False, index=True)
    symbol = Column(String(32), nullable=False)
    exchange = Column(String(8), nullable=False, default="NSE")
    paper_enabled = Column(Boolean, default=False, nullable=False)
    live_enabled = Column(Boolean, default=False, nullable=False)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    __table_args__ = (
        UniqueConstraint("user_id", "symbol", "exchange", name="uq_eat_pref_user_sym"),
    )


class EquityAutoPosition(Base):
    """One position (paper or live). Lifecycle:

        PENDING   → engine decided to enter; order placed / about to place
        OPEN      → confirmed filled / paper opened
        CLOSED    → exited (target/stop/score/EOD/manual)
        FAILED    → something went wrong before OPEN; row is informative only
    """
    __tablename__ = "equity_auto_position"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, nullable=False, index=True)
    symbol = Column(String(32), nullable=False, index=True)
    exchange = Column(String(8), nullable=False, default="NSE")
    side = Column(String(4), nullable=False, default="BUY")       # BUY only in v1 (cash)

    mode = Column(String(6), nullable=False, default="paper")      # paper | live
    state = Column(String(12), nullable=False, default="PENDING")

    signal_date = Column(Date, nullable=False)
    signal_minute = Column(Integer, nullable=False)
    signal_score = Column(Float)
    signal_label = Column(String(20))

    entry_price = Column(Float)
    entry_qty = Column(Integer)
    entry_capital = Column(Float)             # ₹ actually deployed (qty × entry_price)
    entry_at = Column(DateTime)
    entry_order_id = Column(String(48))
    entry_tag = Column(String(32))

    target_price = Column(Float)
    stop_price = Column(Float)

    exit_price = Column(Float)
    exit_at = Column(DateTime)
    exit_reason = Column(String(20))          # TARGET | STOP | SCORE | EOD | MANUAL | FAILED
    exit_order_id = Column(String(48))
    exit_tag = Column(String(32))

    pnl_gross = Column(Float)                 # (exit - entry) × qty
    pnl_charges = Column(Float, default=0.0)  # charges estimate (configurable)
    pnl_net = Column(Float)
    pnl_pct = Column(Float)                   # on deployed capital

    note = Column(String(300))                # free-form, e.g. failure reason
    config_snapshot = Column(JSONB, default=dict)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    __table_args__ = (
        Index("ix_eat_pos_user_date_state", "user_id", "signal_date", "state"),
        Index("ix_eat_pos_user_symbol_date", "user_id", "symbol", "signal_date"),
    )


class EquityAutoEvent(Base):
    """Per-position audit trail."""
    __tablename__ = "equity_auto_trade_event"

    id = Column(Integer, primary_key=True, index=True)
    position_id = Column(Integer, ForeignKey("equity_auto_position.id", ondelete="CASCADE"),
                         nullable=False, index=True)
    at = Column(DateTime, default=datetime.utcnow, nullable=False)
    what = Column(String(24), nullable=False)
    detail = Column(JSONB, default=dict)
