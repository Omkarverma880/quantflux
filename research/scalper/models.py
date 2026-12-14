"""
Scalper's own trade ledger. One row per simulated trade (paper or backtest), per user.

Stored in its OWN table, isolated from every other engine: no existing model is edited,
no existing column is reused. ``Base.metadata.create_all`` creates this table on next
server start; nothing else is touched.

Duplicate protection: ``(user_id, source, index_key, direction, signal_date, signal_minute)``
is unique. That is how the engine keeps a single continuous signal from opening two trades.

Audit fields mirror the exact column order the user asked for:
    Date | Sig | Entry | Exit | Dir | Sc | EntSpot | IdxPnL | MaxFav | MaxAdv | Result
and the engine writes them verbatim into the export.
"""
from __future__ import annotations

from datetime import datetime

from sqlalchemy import (
    Column, DateTime, Date, Float, Integer, String, Text, Index, UniqueConstraint,
    Boolean,
)

from core.database import Base

try:
    from sqlalchemy.dialects.postgresql import JSONB
except Exception:  # pragma: no cover
    from sqlalchemy import JSON as JSONB  # type: ignore


class ScalperTrade(Base):
    """One simulated scalper trade — paper or backtest — on a single index.

    The engine writes PENDING_EXIT on entry; an exit minute (score reversal, SL, TGT, max
    hold or EOD square-off) flips it to CLOSED with the exit fields filled. A page refresh
    or server restart re-reads this row and carries on; nothing lives only in memory.
    """
    __tablename__ = "scalper_trade"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, nullable=False)
    source = Column(String(10), nullable=False, default="paper")     # paper | backtest
    run_id = Column(String(24))                                      # backtest batch id
    index_key = Column(String(16), nullable=False)                   # NIFTY | SENSEX | BANKNIFTY
    direction = Column(String(2), nullable=False)                    # CE (long) | PE (short)
    state = Column(String(16), nullable=False, default="OPEN")       # OPEN | CLOSED

    signal_date = Column(Date, nullable=False)
    signal_minute = Column(Integer, nullable=False)                  # minute of the SECOND confirmation candle
    signal_score = Column(Float)                                     # score at confirmation
    signal_spot = Column(Float)                                      # index price at confirmation

    entry_minute = Column(Integer)                                   # minute of the executed entry (signal + 1)
    entry_spot = Column(Float)                                       # index price at entry — labelled as INDEX price in UI
    entry_at = Column(DateTime)

    exit_minute = Column(Integer)
    exit_spot = Column(Float)
    exit_score = Column(Float)
    exit_at = Column(DateTime)
    exit_reason = Column(String(20))                                 # SCORE | STOP | TARGET | MAX_HOLD | EOD | SIGNAL_REVERSE

    gross_points = Column(Float)                                     # exit_spot - entry_spot (sign-adjusted) — INDEX points
    costs_points = Column(Float)                                     # brokerage + slippage, in index points
    net_points = Column(Float)                                       # INDEX net (audit only)
    max_fav = Column(Float)                                          # peak favourable INDEX excursion (audit only)
    max_adv = Column(Float)                                          # peak adverse INDEX excursion (audit only)
    result = Column(String(10))                                      # WIN | LOSS | BREAKEVEN — judged on OPTION P&L
    ambiguous = Column(Boolean, default=False)                       # stop and target both hit in same candle

    # ── OPTION leg — what actually trades ─────────────────────────────────
    # The user never trades the index; they buy an ATM/ITM option. These columns
    # record that option's lifecycle: which contract, premium in, premium out,
    # ₹ P&L. For paper trades we take the premium from the broker's live quote
    # (today) or from market_store (backtest / past days). For live trades the
    # premium is the broker's fill, read the same way.
    option_symbol = Column(String(40))                               # e.g. "NIFTY25DEC25800CE"
    option_exchange = Column(String(8))                              # NFO | BFO
    option_strike = Column(Float)
    option_type = Column(String(2))                                  # CE | PE  (same as direction)
    option_expiry = Column(String(12))                               # ISO date
    option_moneyness = Column(String(10))                            # ATM | ITM 100
    option_lot_size = Column(Integer)
    option_qty = Column(Integer)                                     # lot_size * lots
    option_entry_premium = Column(Float)                             # rupees per unit (last_price at entry)
    option_exit_premium = Column(Float)                              # rupees per unit (last_price at exit)
    option_gross_pts = Column(Float)                                 # exit - entry (buyer side) in rupees
    option_cost_pts = Column(Float)                                  # brokerage + slippage in rupees per unit
    option_net_pts = Column(Float)                                   # gross - cost
    option_pnl_inr = Column(Float)                                   # option_net_pts * option_qty
    option_max_fav_pts = Column(Float)                               # peak favourable premium excursion (pts)
    option_max_adv_pts = Column(Float)                               # peak adverse premium excursion (pts, positive)
    option_source = Column(String(16))                               # broker_quote | store | broker_order | unavailable

    config_snapshot = Column(JSONB, default=dict)                    # frozen at entry: thresholds, SL, TGT, hold, costs
    events = Column(JSONB, default=list)                             # audit trail of minute-by-minute decisions

    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    __table_args__ = (
        UniqueConstraint("user_id", "source", "index_key", "direction", "signal_date",
                         "signal_minute", name="uq_scalper_trade_signal"),
        Index("idx_scalper_user_day", "user_id", "signal_date"),
        Index("idx_scalper_run", "run_id"),
    )


class ScalperSkippedSignal(Base):
    """Signals the engine saw but rejected, with reason.

    Separate from the ledger so the main table stays clean for export. The UI shows these
    under a "Rejected signals" audit tab so nothing is silently hidden.
    """
    __tablename__ = "scalper_skipped"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, nullable=False)
    source = Column(String(10), nullable=False, default="paper")
    run_id = Column(String(24))
    index_key = Column(String(16), nullable=False)
    direction = Column(String(2))
    signal_date = Column(Date, nullable=False)
    signal_minute = Column(Integer, nullable=False)
    signal_score = Column(Float)
    reason = Column(String(40))                                      # CAP_HIT | DUPLICATE | OPEN_POSITION | DIR_DISABLED | STALE | OUTSIDE_WINDOW
    detail = Column(Text)
    created_at = Column(DateTime, default=datetime.utcnow)

    __table_args__ = (
        Index("idx_scalper_skip_user_day", "user_id", "signal_date"),
    )
