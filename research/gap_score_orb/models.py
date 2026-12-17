"""
Two tables, both brand-new, created on next server boot via
``Base.metadata.create_all``. No existing model is edited.

    gso_session     one row per (user, index, trading_date), regardless of
                    whether a trade happens. Holds the full audit trail
                    required by the spec: prev close, open, gap, ORH/ORL,
                    09:19 score, outcome code, state.

    gso_trade       one row only when an entry actually fills. Links back
                    to its session. Carries both the index-spot audit
                    (entry_spot, exit_spot, gross_points) and the option
                    leg (symbol, strike, entry/exit premium, ₹ P&L) so the
                    trade ledger UI can show both planes.

The paper/live split lives in one column — ``mode`` — on gso_trade; the
engine never changes it mid-flight.
"""
from __future__ import annotations

from datetime import datetime

from sqlalchemy import (
    Column, DateTime, Date, Float, Integer, String, Text, Index, UniqueConstraint,
    Boolean, ForeignKey,
)

from core.database import Base

try:
    from sqlalchemy.dialects.postgresql import JSONB
except Exception:  # pragma: no cover
    from sqlalchemy import JSON as JSONB  # type: ignore


class GsoSession(Base):
    """One session record per index per date — always written, even on skip.

    The ``state`` column drives the state machine (WAIT_SESSION →
    BUILD_OPENING_RANGE → CLASSIFY → WAIT_BREAKOUT → ENTRY_PENDING →
    POSITION_OPEN → SQUARE_OFF_PENDING → CLOSED / SKIP_* / INVALID_*).
    ``outcome`` is the terminal code (from the spec's Session Outcome
    Codes table) and is what the audit UI renders.
    """
    __tablename__ = "gso_session"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, nullable=False)
    index_key = Column(String(16), nullable=False)        # NIFTY | SENSEX | BANKNIFTY
    trading_date = Column(Date, nullable=False)
    state = Column(String(24), nullable=False, default="WAIT_FOR_SESSION")
    outcome = Column(String(24))                           # final, from spec §14

    # ── market context ──────────────────────────────────────────────
    prev_close = Column(Float)
    today_open = Column(Float)
    gap_points = Column(Float)
    gap_regime = Column(String(10))                        # GAP_UP | GAP_DOWN | FLAT

    # ── opening range + score ───────────────────────────────────────
    orh = Column(Float)
    orl = Column(Float)
    opening_bars = Column(JSONB, default=list)             # [{minute, high, low, close}, ...]
    score_minute = Column(Integer)                         # should be 9*60+19 = 559
    score_close = Column(Float)
    score_regime = Column(String(10))                      # POSITIVE | NEGATIVE | NEUTRAL

    # ── signal timing ────────────────────────────────────────────────
    direction = Column(String(2))                          # CE (long) | PE (short)
    breakout_minute = Column(Integer)
    breakout_spot = Column(Float)

    # ── audit ────────────────────────────────────────────────────────
    events = Column(JSONB, default=list)                   # [{at, what, …}]
    note = Column(Text)

    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    __table_args__ = (
        UniqueConstraint("user_id", "index_key", "trading_date",
                         name="uq_gso_session_user_index_date"),
        Index("idx_gso_session_user_date", "user_id", "trading_date"),
    )


class GsoTrade(Base):
    """One filled trade per session. Never created on a skip.

    Lifecycle on a PENDING_ENTRY → OPEN → EXIT_PENDING → CLOSED chain:
    writes the row with the Kite ``order_tag`` BEFORE the broker call, so
    a crash between create and send recovers safely by tag lookup. Exit
    flow is the same — tag is set then the market-sell goes out.
    """
    __tablename__ = "gso_trade"

    id = Column(Integer, primary_key=True, index=True)
    session_id = Column(Integer, ForeignKey("gso_session.id"), nullable=False, index=True)
    user_id = Column(Integer, nullable=False)
    index_key = Column(String(16), nullable=False)
    trading_date = Column(Date, nullable=False)

    mode = Column(String(6), nullable=False, default="paper")   # paper | live
    product = Column(String(8), nullable=False, default="option")  # option | future
    direction = Column(String(2), nullable=False)               # CE | PE
    state = Column(String(16), nullable=False, default="PENDING_ENTRY")
    # PENDING_ENTRY → OPEN → SQUARE_OFF_PENDING → CLOSED (or ENTRY_FAILED / EXIT_EXCEPTION)

    # ── signal snapshot ──────────────────────────────────────────────
    gap_regime = Column(String(10))
    score_close = Column(Float)
    orh = Column(Float)
    orl = Column(Float)
    breakout_spot = Column(Float)
    breakout_minute = Column(Integer)

    # ── broker legs ──────────────────────────────────────────────────
    exchange = Column(String(8))                                # NFO | BFO
    tradingsymbol = Column(String(40))                          # option symbol or future symbol
    strike = Column(Float)                                      # None for futures
    expiry = Column(String(12))                                 # ISO date
    lot_size = Column(Integer)
    lots = Column(Integer)
    qty = Column(Integer)

    entry_order_id = Column(String(32))
    entry_order_tag = Column(String(28))                        # idempotency key
    entry_status = Column(String(16))
    entry_fill_price = Column(Float)                            # option premium or futures price
    entry_spot = Column(Float)                                  # index spot at fill
    entry_at = Column(DateTime)

    exit_order_id = Column(String(32))
    exit_order_tag = Column(String(28))
    exit_status = Column(String(16))
    exit_fill_price = Column(Float)
    exit_spot = Column(Float)
    exit_at = Column(DateTime)
    exit_reason = Column(String(20))                            # EOD | MANUAL | KILL_SWITCH

    # ── P&L (two planes) ─────────────────────────────────────────────
    gross_spot_points = Column(Float)                           # (exit_spot - entry_spot) * dir
    gross_leg_pts = Column(Float)                               # (exit_fill - entry_fill) rupees per unit
    gross_pnl_inr = Column(Float)                               # gross_leg_pts * qty
    charges_inr = Column(Float, default=0.0)
    net_pnl_inr = Column(Float)
    result = Column(String(10))                                 # WIN | LOSS | BREAKEVEN

    config_snapshot = Column(JSONB, default=dict)               # frozen at entry
    events = Column(JSONB, default=list)                        # audit trail

    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    __table_args__ = (
        Index("idx_gso_trade_user_date", "user_id", "trading_date"),
        Index("idx_gso_trade_session", "session_id"),
        # One filled trade per (user, index, date) — enforced at the ORM layer
        # too, but the DB stops a second trade cold even if the engine races.
        UniqueConstraint("user_id", "index_key", "trading_date",
                         name="uq_gso_trade_one_per_day"),
    )
