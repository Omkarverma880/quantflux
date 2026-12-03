"""
SQLAlchemy ORM models for all QuantFlux database tables.
Maps to the PostgreSQL tables in quantflux_db.
"""
from datetime import datetime, date, timezone
from sqlalchemy import (
    Column, Integer, BigInteger, String, Boolean, Float, Date, DateTime,
    Text, Numeric, ForeignKey, UniqueConstraint, Index, LargeBinary,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import relationship
from core.database import Base


class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True, index=True)
    username = Column(String(50), unique=True, nullable=False)
    email = Column(String(255), unique=True, nullable=False)
    password_hash = Column(String(255), nullable=False)
    full_name = Column(String(100))
    is_active = Column(Boolean, default=True)
    is_onboarded = Column(Boolean, default=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc))

    # Relationships
    settings = relationship("UserSettings", uselist=False, back_populates="user", cascade="all, delete-orphan")
    zerodha_sessions = relationship("ZerodhaSession", back_populates="user", cascade="all, delete-orphan")
    strategy_configs = relationship("StrategyConfig", back_populates="user", cascade="all, delete-orphan")
    strategy_states = relationship("StrategyState", back_populates="user", cascade="all, delete-orphan")
    trade_logs = relationship("TradeLog", back_populates="user", cascade="all, delete-orphan")
    order_history = relationship("OrderHistory", back_populates="user", cascade="all, delete-orphan")


class UserSettings(Base):
    __tablename__ = "user_settings"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), unique=True, nullable=False)
    kite_api_key = Column(String(255))
    kite_api_secret = Column(Text)  # Fernet-encrypted
    kite_redirect_url = Column(String(500), default="")
    trading_enabled = Column(Boolean, default=False)
    paper_trade = Column(Boolean, default=True)
    max_loss_per_day = Column(Numeric(12, 2), default=5000)
    max_trades_per_day = Column(Integer, default=20)
    max_position_size = Column(Numeric(12, 2), default=100000)
    max_single_order_value = Column(Numeric(12, 2), default=50000)
    active_strategies = Column(Text, default="strategy1_gann_cv,strategy3_cv_vwap_ema_adx")
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc))

    user = relationship("User", back_populates="settings")


class ZerodhaSession(Base):
    __tablename__ = "zerodha_sessions"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    access_token = Column(Text, nullable=False)  # Fernet-encrypted
    login_date = Column(Date, nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    __table_args__ = (UniqueConstraint("user_id", "login_date"),)

    user = relationship("User", back_populates="zerodha_sessions")


class StrategyConfig(Base):
    __tablename__ = "strategy_configs"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    strategy_name = Column(String(100), nullable=False)
    config = Column(JSONB, nullable=False, default={})
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc))

    __table_args__ = (UniqueConstraint("user_id", "strategy_name"),)

    user = relationship("User", back_populates="strategy_configs")


class StrategyState(Base):
    __tablename__ = "strategy_states"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    strategy_name = Column(String(100), nullable=False)
    state = Column(JSONB, nullable=False, default={})
    trading_date = Column(Date)
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc))

    __table_args__ = (UniqueConstraint("user_id", "strategy_name"),)

    user = relationship("User", back_populates="strategy_states")


class TradeLog(Base):
    __tablename__ = "trade_logs"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    strategy_name = Column(String(100), nullable=False)
    trade_date = Column(Date, nullable=False)
    signal = Column(String(10))
    option_symbol = Column(String(100))
    atm_strike = Column(Integer)
    entry_price = Column(Numeric(12, 2))
    exit_price = Column(Numeric(12, 2))
    exit_type = Column(String(50))
    exit_time = Column(String(20))
    lot_size = Column(Integer)
    pnl = Column(Numeric(12, 2))
    extra = Column(JSONB, default={})
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    __table_args__ = (Index("idx_trade_logs_user_date", "user_id", "trade_date"),)

    user = relationship("User", back_populates="trade_logs")


class InstitutionalDailySummary(Base):
    """One completed trading session's aggregate FII/DII cash-market flow.

    This is the only institutional number NSE publishes, so it is stored exactly as published:
    buy, sell and net in ₹ crore, against the date NSE stamped it with — not the date we read
    it. ``is_final`` says whether the session had closed when it was captured, and ``source``
    keeps the provenance with the row so a number can never be shown without saying where it
    came from. Auto-created via ``create_all``.
    """
    __tablename__ = "institutional_daily_summary"

    id = Column(Integer, primary_key=True, index=True)
    trading_date = Column(Date, nullable=False, unique=True, index=True)
    fii_buy = Column(Numeric(16, 2))
    fii_sell = Column(Numeric(16, 2))
    fii_net = Column(Numeric(16, 2))
    dii_buy = Column(Numeric(16, 2))
    dii_sell = Column(Numeric(16, 2))
    dii_net = Column(Numeric(16, 2))
    market_status = Column(String(16))                 # LIVE | CLOSED when captured
    data_type = Column(String(32), default="aggregate_cash_flow")
    source = Column(String(160))
    source_url = Column(String(300))
    is_final = Column(Boolean, default=False)
    retrieved_at = Column(DateTime)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc),
                        onupdate=lambda: datetime.now(timezone.utc))

    __table_args__ = (Index("idx_inst_daily_date", "trading_date"),)


class InstitutionalStockActivity(Base):
    """Per-stock market data for a session, with institutional attribution when it exists.

    ``activity_type`` is deliberately explicit about what the number means — a shareholding
    change is not a day's buying, and the two must never be collapsed into one column. Rows
    written from price and volume alone carry institution ``NONE`` and say so.
    """
    __tablename__ = "institutional_stock_activity"

    id = Column(Integer, primary_key=True, index=True)
    trading_date = Column(Date, nullable=False, index=True)
    symbol = Column(String(32), nullable=False, index=True)
    institution = Column(String(8))                    # FII | DII | NONE
    activity_type = Column(String(32))                 # shareholding_increase | ... | price_volume_only
    company = Column(String(120))                      # as the source names it
    activity_value = Column(Numeric(16, 2))            # rupees — NULL for a shareholding change
    activity_percentage = Column(Numeric(10, 4))       # the change, in percentage points
    holding_pct = Column(Numeric(10, 4))               # holding after the change, if reported
    price = Column(Numeric(14, 2))
    price_change_pct = Column(Numeric(10, 4))
    volume = Column(BigInteger)
    average_volume = Column(BigInteger)
    relative_volume = Column(Numeric(10, 3))
    confirmation = Column(String(32))
    source = Column(String(160))
    retrieved_at = Column(DateTime)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    __table_args__ = (
        Index("idx_inst_stock_date_sym", "trading_date", "symbol"),
    )


class Strategy11Leg(Base):
    """One row per option leg for Strategy 11 (positional VWAP/prev-VWAP).

    Authoritative, browseable store of every CE/PE leg — open and closed — so
    positions survive app restarts/redeploys and are fully visible in pgAdmin
    (e.g. ``SELECT * FROM strategy11_legs WHERE state='OPEN'``). A CE+PE entry
    shares one ``pair_id``.
    """
    __tablename__ = "strategy11_legs"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    pair_id = Column(String(40), nullable=False)         # groups the CE + PE of one entry
    trade_date = Column(Date, nullable=False)
    entry_time = Column(String(10))
    signal = Column(String(10))                          # BULL / BEAR
    expiry_type = Column(String(10))                     # weekly / monthly
    expiry = Column(Date)
    spot = Column(Numeric(12, 2))
    option_type = Column(String(2), nullable=False)      # CE / PE
    strike = Column(Integer)
    symbol = Column(String(100), nullable=False)
    token = Column(Integer)
    qty = Column(Integer)
    entry_price = Column(Numeric(12, 2))
    target_price = Column(Numeric(12, 2))
    ltp = Column(Numeric(12, 2))
    state = Column(String(20), default="OPEN")           # OPEN/TARGET/LEG2_EXIT/EXPIRY/MANUAL_EXIT
    leg2_armed = Column(Boolean, default=False)
    broke_out = Column(Boolean, default=False)
    leg2_level = Column(Numeric(12, 2))
    target_gtt = Column(String(40))
    leg2_gtt = Column(String(40))
    exit_price = Column(Numeric(12, 2))
    exit_time = Column(String(10))
    exit_date = Column(Date)
    pnl = Column(Numeric(12, 2))
    exit_reason = Column(String(20))
    paper = Column(Boolean, default=True)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc))

    __table_args__ = (
        UniqueConstraint("user_id", "pair_id", "option_type", name="uq_s11_leg"),
        Index("idx_s11_user_state", "user_id", "state"),
    )


class ResearchConfig(Base):
    """Durable per-user config for research modules (e.g. the Sentiment
    Analyzer). UI edits land here so they survive restarts/redeploys — the
    JSON file in the repo is only the seed/default."""
    __tablename__ = "research_config"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    name = Column(String(50), nullable=False)          # e.g. "sentiment"
    config = Column(JSONB, nullable=False, default={})
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc),
                        onupdate=lambda: datetime.now(timezone.utc))

    __table_args__ = (UniqueConstraint("user_id", "name", name="uq_research_config"),)


class OrderHistory(Base):
    __tablename__ = "order_history"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    order_date = Column(Date, nullable=False)
    order_time = Column(DateTime)
    tradingsymbol = Column(String(100), nullable=False)
    exchange = Column(String(10), default="NFO")
    transaction_type = Column(String(10), nullable=False)
    quantity = Column(Integer, nullable=False)
    price = Column(Numeric(12, 2))
    average_price = Column(Numeric(12, 2))
    status = Column(String(30))
    order_id = Column(String(50))
    tag = Column(String(50))
    order_type = Column(String(20))
    product = Column(String(10))
    extra = Column(JSONB, default={})
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    __table_args__ = (Index("idx_order_history_user_date", "user_id", "order_date"),)

    user = relationship("User", back_populates="order_history")


# ── Portfolio Analytics (independent module) ─────────────────────────
# These tables back the Portfolio Analytics page. They are completely
# isolated from strategy/intraday execution paths — read & write only
# happens via /api/portfolio/* routes.

class Watchlist(Base):
    __tablename__ = "watchlists"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    name = Column(String(80), nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc))

    items = relationship("WatchlistItem", back_populates="watchlist", cascade="all, delete-orphan")

    __table_args__ = (UniqueConstraint("user_id", "name", name="uq_watchlist_user_name"),)


class WatchlistItem(Base):
    __tablename__ = "watchlist_items"

    id = Column(Integer, primary_key=True, index=True)
    watchlist_id = Column(Integer, ForeignKey("watchlists.id", ondelete="CASCADE"), nullable=False, index=True)
    tradingsymbol = Column(String(60), nullable=False)
    exchange = Column(String(10), default="NSE")
    note = Column(String(255), default="")
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    watchlist = relationship("Watchlist", back_populates="items")

    __table_args__ = (UniqueConstraint("watchlist_id", "tradingsymbol", "exchange", name="uq_watchlist_item"),)


class ResearchEntry(Base):
    """Manual research idea — purely for tracking, never executed."""
    __tablename__ = "research_entries"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    tradingsymbol = Column(String(60), nullable=False)
    exchange = Column(String(10), default="NSE")
    entry_level = Column(Numeric(14, 4), nullable=False)
    target_level = Column(Numeric(14, 4), nullable=False)
    stop_level = Column(Numeric(14, 4))            # optional
    proximity_pct = Column(Numeric(6, 3), default=1.0)  # alert window in %
    note = Column(String(500), default="")
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc))


class HoldingExitLevel(Base):
    """Optional user-defined exit price for a Zerodha holding.

    Holdings themselves are NOT stored in the DB — they are always pulled
    fresh from Kite. This table only stores the user's exit-level overlay.
    """
    __tablename__ = "holding_exit_levels"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    tradingsymbol = Column(String(60), nullable=False)
    exchange = Column(String(10), default="NSE")
    exit_level = Column(Numeric(14, 4), nullable=False)
    proximity_pct = Column(Numeric(6, 3), default=1.0)
    note = Column(String(255), default="")
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc))

    __table_args__ = (
        UniqueConstraint("user_id", "tradingsymbol", "exchange", name="uq_holding_exit_user_sym"),
    )


class SectorOverride(Base):
    """User-assigned sector for a symbol (overrides the static SECTOR_MAP).

    Zerodha does not return sector data, so users can manually classify
    each ticker. Scoped per-user so different users can have their own
    classification preferences.
    """
    __tablename__ = "sector_overrides"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    tradingsymbol = Column(String(60), nullable=False)
    sector = Column(String(60), nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc))

    __table_args__ = (
        UniqueConstraint("user_id", "tradingsymbol", name="uq_sector_override_user_sym"),
    )


class Strategy10StockList(Base):
    """Uploaded equity stock list for Strategy 10 (Equity Intraday).

    Global / shared across the platform — the most recently uploaded row is
    the *active* list. Keeping every upload gives an audit trail and the
    "if not re-uploaded today, use the previous list" behaviour for free
    (the strategy always loads the latest row).

    `symbols` is a JSON list of {"symbol": str, "exchange": str} objects.
    """
    __tablename__ = "strategy10_stock_lists"

    id = Column(Integer, primary_key=True, index=True)
    filename = Column(String(255))
    symbols = Column(JSONB, nullable=False, default=list)
    stock_count = Column(Integer, default=0)
    uploaded_by = Column(Integer)  # user_id (audit only; list is global)
    uploaded_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), index=True)


class PMVwapStraddleTrade(Base):
    """Append-only research log for the Prev-Month-VWAP Straddle Research.

    One row per simulated straddle signal (never overwritten). Grouped by
    ``run_id`` so backtest runs can be compared side-by-side and the live-day
    scan simply keeps appending. Purely virtual — no order is ever placed.
    Auto-created at startup via ``Base.metadata.create_all`` (no migration).
    """
    __tablename__ = "pmvwap_straddle_trades"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    run_id = Column(String(40), nullable=False)          # groups one backtest/live run
    mode = Column(String(10))                            # single | multi | live
    trade_date = Column(Date, nullable=False)
    signal_time = Column(String(10))
    underlying = Column(String(40), nullable=False)
    atm_strike = Column(Numeric(12, 2))
    ce_symbol = Column(String(100))
    pe_symbol = Column(String(100))
    lot_size = Column(Integer)
    combined_premium = Column(Numeric(12, 2))
    target_premium = Column(Numeric(12, 2))
    combined_mtm = Column(Numeric(14, 2))
    targets_hit = Column(Integer, default=0)
    status = Column(String(20), default="FULL EXIT")
    data = Column(JSONB, nullable=False, default=dict)   # full research-log row
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    __table_args__ = (
        Index("idx_pmvwap_user_run", "user_id", "run_id"),
        Index("idx_pmvwap_user_date", "user_id", "trade_date"),
    )


class PMVwapEquityTrade(Base):
    """Append-only research log for the Prev-Month-VWAP Equity-Holding Research.

    One row per simulated equity holding (never overwritten), grouped by
    ``run_id`` for run comparison and live-day appends. Purely virtual — no
    order is ever placed. Auto-created at startup via ``create_all``.
    """
    __tablename__ = "pmvwap_equity_trades"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    run_id = Column(String(40), nullable=False)
    mode = Column(String(10))                            # single | multi | live
    trade_date = Column(Date, nullable=False)
    signal_time = Column(String(10))
    underlying = Column(String(40), nullable=False)
    entry_price = Column(Numeric(12, 2))
    exit_price = Column(Numeric(12, 2))
    mtm = Column(Numeric(14, 2))
    return_pct = Column(Numeric(8, 2))
    status = Column(String(20), default="CLOSED")
    data = Column(JSONB, nullable=False, default=dict)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

    __table_args__ = (
        Index("idx_pmveq_user_run", "user_id", "run_id"),
        Index("idx_pmveq_user_date", "user_id", "trade_date"),
    )


class ResearchWatchlist(Base):
    """User-defined watchlist for the research modules (shared across them).

    A named list of equity symbols the user can backtest instead of the whole
    F&O universe. Editable from the UI or via file upload/download, and stored
    durably so it survives restarts. Auto-created at startup via ``create_all``.
    """
    __tablename__ = "research_watchlists"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    name = Column(String(80), nullable=False)
    symbols = Column(JSONB, nullable=False, default=list)     # list[str] of tradingsymbols
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc),
                        onupdate=lambda: datetime.now(timezone.utc))

    __table_args__ = (
        UniqueConstraint("user_id", "name", name="uq_research_watchlist"),
        Index("idx_research_watchlist_user", "user_id"),
    )


class EquityHoldingPosition(Base):
    """Live/paper position for the Equity Prev-Month-VWAP Holding strategy.

    Authoritative, browseable store of every holding — open and closed — so the
    strategy survives restarts / daily token refresh (positions carry across
    days). One row per stock entry. GTT ids link to the server-side exit
    triggers. Auto-created at startup via ``create_all``.
    """
    __tablename__ = "equity_holding_positions"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    trade_date = Column(Date, nullable=False)
    entry_time = Column(String(10))
    underlying = Column(String(40), nullable=False)
    exchange = Column(String(6), default="NSE")
    token = Column(Integer)
    qty = Column(Integer)
    entry_price = Column(Numeric(12, 2))
    capital = Column(Numeric(14, 2))
    target_price = Column(Numeric(12, 2))
    stop_price = Column(Numeric(12, 2))
    prev_month_vwap = Column(Numeric(12, 2))
    prev_week_vwap = Column(Numeric(12, 2))
    ltp = Column(Numeric(12, 2))
    state = Column(String(20), default="OPEN")          # OPEN | CLOSED
    target_gtt = Column(String(40))
    stop_gtt = Column(String(40))
    exit_price = Column(Numeric(12, 2))
    exit_time = Column(String(10))
    exit_date = Column(Date)
    hold_days = Column(Integer)
    pnl = Column(Numeric(14, 2))
    exit_reason = Column(String(30))
    paper = Column(Boolean, default=True)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc))

    __table_args__ = (
        Index("idx_eqhold_user_state", "user_id", "state"),
        Index("idx_eqhold_user_date", "user_id", "trade_date"),
    )


class OPEIRecommendation(Base):
    """Logged premium entry recommendation from the OPEI research engine.

    Every institutional-grade (or activated) recommendation is stored with its
    outcome fields (triggered / target / SL / MFE / MAE) for later win-rate and
    CSV analysis. Research-only — no orders. Auto-created via ``create_all``.
    """
    __tablename__ = "opei_recommendations"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    trade_date = Column(Date, nullable=False)
    signal_time = Column(String(12))
    side = Column(String(2))                    # CE | PE
    symbol = Column(String(100))
    strike = Column(Integer)
    premium = Column(Numeric(12, 2))
    level = Column(Numeric(12, 2))
    confidence = Column(Numeric(6, 2))
    band = Column(String(30))
    sl = Column(Numeric(12, 2))
    target1 = Column(Numeric(12, 2))
    reasons = Column(JSONB, default=list)
    # outcome (updated by the tracker)
    triggered = Column(Boolean, default=False)
    succeeded = Column(Boolean)
    target_hit = Column(Boolean, default=False)
    sl_hit = Column(Boolean, default=False)
    duration_min = Column(Integer)
    mfe = Column(Numeric(12, 2))                 # max favourable excursion
    mae = Column(Numeric(12, 2))                 # max adverse excursion
    data = Column(JSONB, default=dict)

    __table_args__ = (
        Index("idx_opei_user_date", "user_id", "trade_date"),
    )


class QMIESnapshot(Base):
    """Immutable ranked-scan snapshot for Research-10 (QMIE) reproducibility.

    Append-only: every scan persists its full ranked result + provenance
    (as-of, config/ruleset versions, benchmark, counts, market context). Research
    only — no orders. Auto-created via ``create_all``.
    """
    __tablename__ = "qmie_snapshots"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    snapshot_id = Column(String(40), index=True)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    as_of = Column(String(40))
    horizon = Column(String(20))
    config_version = Column(String(60))
    ruleset_version = Column(String(60))
    benchmark = Column(String(40))
    counts = Column(JSONB, default=dict)
    config = Column(JSONB, default=dict)
    results = Column(JSONB, default=list)
    restricted = Column(JSONB, default=list)
    market_context = Column(JSONB, default=dict)

    __table_args__ = (
        Index("idx_qmie_user_created", "user_id", "created_at"),
    )


class DataDataset(Base):
    """Research → Data Downloader dataset metadata + download-job state.

    One row per download request. Historical candles are stored on disk
    (Parquet/CSV under the data directory); PostgreSQL holds only metadata,
    status, per-chunk resume state, quality and the file path. Read-only w.r.t.
    the market — never places orders. Auto-created via ``create_all``.
    """
    __tablename__ = "data_datasets"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc),
                        onupdate=lambda: datetime.now(timezone.utc))
    # instrument
    symbol = Column(String(120))
    exchange = Column(String(12))
    segment = Column(String(20))
    instrument_type = Column(String(20))
    instrument_token = Column(Integer)
    expiry = Column(String(12))
    strike = Column(Numeric(12, 2))
    option_type = Column(String(2))
    # request
    interval = Column(String(12))
    from_date = Column(Date)
    to_date = Column(Date)
    timezone = Column(String(32), default="Asia/Kolkata")
    include_oi = Column(Boolean, default=True)
    fmt = Column(String(10), default="parquet")
    normalize = Column(Boolean, default=True)
    # job / status
    status = Column(String(16), default="queued", index=True)
    progress = Column(Integer, default=0)
    rows = Column(Integer, default=0)
    chunks_total = Column(Integer, default=0)
    chunks_completed = Column(Integer, default=0)
    chunks = Column(JSONB, default=list)
    error = Column(Text)
    # file
    file_path = Column(String(500))
    file_format = Column(String(10))
    checksum = Column(String(64))
    size_bytes = Column(Integer)
    quality = Column(JSONB, default=dict)

    __table_args__ = (
        Index("idx_dataset_user_created", "user_id", "created_at"),
    )


class OPEIPaperPosition(Base):
    """OPEI (Research-9) paper position for testing the first recommended label.

    Two sections per side per day: Section 1 (no SL/target, 15:15 square-off) and
    Section 2 (highest target + SL, optional re-entry). PAPER ONLY — never places
    an order. Auto-created via ``create_all``.
    """
    __tablename__ = "opei_paper_positions"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc),
                        onupdate=lambda: datetime.now(timezone.utc))
    trade_date = Column(Date, nullable=False)
    section = Column(Integer)                 # 1 = no-SL/TGT square-off, 2 = TGT+SL(+reentry)
    side = Column(String(2))                  # CE | PE
    symbol = Column(String(100))
    strike = Column(Integer)
    qty = Column(Integer)
    entry_price = Column(Numeric(12, 2))
    entry_time = Column(String(12))
    target = Column(Numeric(12, 2))
    sl = Column(Numeric(12, 2))
    ltp = Column(Numeric(12, 2))
    mfe = Column(Numeric(12, 2), default=0)
    mae = Column(Numeric(12, 2), default=0)
    pnl = Column(Numeric(12, 2), default=0)
    status = Column(String(12), default="OPEN")   # OPEN | TARGET | SL | SQUAREOFF
    exit_price = Column(Numeric(12, 2))
    exit_time = Column(String(12))
    exit_reason = Column(String(12))

    __table_args__ = (
        Index("idx_opei_pos_user_date", "user_id", "trade_date"),
    )


class AppSetting(Base):
    """Global (app-wide, not per-user) key-value settings persisted in PostgreSQL.

    Used for values that must survive redeploys on an ephemeral filesystem — e.g.
    the universal Telegram bot token / chat id. Value is JSONB. Auto-created via
    ``create_all``.
    """
    __tablename__ = "app_settings"

    id = Column(Integer, primary_key=True, index=True)
    key = Column(String(64), unique=True, index=True, nullable=False)
    value = Column(JSONB, default=dict)
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc),
                        onupdate=lambda: datetime.now(timezone.utc))


class FourthCandlePosition(Base):
    """Paper/live position for the 4th-Candle Strategy (Equity Strategy #2).

    Buys an ATM CE/PE of an F&O stock on a 4th-candle breakout; positional (NRML)
    with target/SL on the option premium. Real orders only when paper_trade is
    off AND the global trading gate is on. Auto-created via ``create_all``.
    """
    __tablename__ = "fourth_candle_positions"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    trade_date = Column(Date, nullable=False)
    underlying = Column(String(40))
    opt_type = Column(String(2))            # CE | PE
    symbol = Column(String(100))
    strike = Column(Numeric(12, 2))
    expiry = Column(String(12))
    token = Column(Integer)
    qty = Column(Integer)
    lot = Column(Integer)
    entry_price = Column(Numeric(12, 2))
    entry_time = Column(String(12))
    target = Column(Numeric(12, 2))
    sl = Column(Numeric(12, 2))
    ltp = Column(Numeric(12, 2))
    mtm = Column(Numeric(14, 2), default=0)
    mfe = Column(Numeric(14, 2), default=0)         # max profit
    mae = Column(Numeric(14, 2), default=0)         # max loss
    status = Column(String(12), default="OPEN")     # OPEN | TARGET | STOP | SQUAREOFF
    exit_price = Column(Numeric(12, 2))
    exit_time = Column(String(12))
    exit_reason = Column(String(12))
    product = Column(String(8), default="NRML")
    paper = Column(Boolean, default=True)
    hold_days = Column(Integer)

    __table_args__ = (
        Index("idx_fourthc_user_date", "user_id", "trade_date"),
    )


class FourthCandleEquityPosition(Base):
    """Paper/live position for the 4th-Candle CASH-EQUITY Strategy (Equity #3).

    Same 4th-candle setup but trades the STOCK directly — LONG (buy) on a CALL
    bias, SHORT (sell) on a PUT bias — as MIS intraday or CNC holding, with
    target/SL on the stock price. Real orders only when paper_trade is off AND
    the global trading gate is on. Auto-created via ``create_all``.
    """
    __tablename__ = "fourth_candle_equity_positions"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    trade_date = Column(Date, nullable=False)
    underlying = Column(String(40))
    direction = Column(String(5))           # LONG | SHORT
    symbol = Column(String(60))             # NSE tradingsymbol (same as underlying)
    exchange = Column(String(8), default="NSE")
    token = Column(Integer)
    qty = Column(Integer)
    entry_price = Column(Numeric(12, 2))
    entry_time = Column(String(12))
    target = Column(Numeric(12, 2))
    sl = Column(Numeric(12, 2))
    ltp = Column(Numeric(12, 2))
    mtm = Column(Numeric(14, 2), default=0)
    mfe = Column(Numeric(14, 2), default=0)         # max profit
    mae = Column(Numeric(14, 2), default=0)         # max loss
    status = Column(String(12), default="OPEN")     # OPEN | TARGET | STOP | SQUAREOFF
    exit_price = Column(Numeric(12, 2))
    exit_time = Column(String(12))
    exit_reason = Column(String(12))
    product = Column(String(8), default="MIS")      # MIS | CNC
    paper = Column(Boolean, default=True)
    hold_days = Column(Integer)

    __table_args__ = (
        Index("idx_fourthc_eq_user_date", "user_id", "trade_date"),
    )


class HammerBreakoutPosition(Base):
    """Paper/live position for the Hammer-at-3/6-Month-Low Breakout Strategy
    (Equity #4).

    Daily positional swing, LONG only: the previous daily candle is a hammer at
    a 3/6-month low and the current day trades above its high. Real orders only
    when paper_trade is off AND the global trading gate is on. Positions carry
    across days (CNC). Auto-created via ``create_all``.
    """
    __tablename__ = "hammer_breakout_positions"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    trade_date = Column(Date, nullable=False)       # breakout / entry day
    signal_date = Column(Date)                      # the hammer candle's day
    underlying = Column(String(40))
    direction = Column(String(5), default="LONG")
    symbol = Column(String(60))                     # NSE tradingsymbol (same as underlying)
    exchange = Column(String(8), default="NSE")
    token = Column(Integer)
    qty = Column(Integer)
    trigger = Column(Numeric(12, 2))                # signal-candle high
    signal_low = Column(Numeric(12, 2))             # hammer low (the natural stop)
    entry_price = Column(Numeric(12, 2))
    entry_time = Column(String(12))
    target = Column(Numeric(12, 2))
    sl = Column(Numeric(12, 2))
    ltp = Column(Numeric(12, 2))
    mtm = Column(Numeric(14, 2), default=0)
    mfe = Column(Numeric(14, 2), default=0)         # max profit
    mae = Column(Numeric(14, 2), default=0)         # max loss
    status = Column(String(12), default="OPEN")     # OPEN | TARGET | STOP | SQUAREOFF
    exit_price = Column(Numeric(12, 2))
    exit_time = Column(String(12))
    exit_date = Column(Date)
    exit_reason = Column(String(12))
    product = Column(String(8), default="CNC")      # CNC | MIS
    paper = Column(Boolean, default=True)
    hold_days = Column(Integer)

    __table_args__ = (
        Index("idx_hammer_bo_user_date", "user_id", "trade_date"),
    )


class NiftyOpenReversionPosition(Base):
    """Paper/live position for the NIFTY opening-price mean-reversion strategy.

    One row per leg. ``instrument_mode`` records whether the leg was tracked on
    the index itself (paper signal tracking) or traded as an option contract.
    Real orders only when paper_trade is off AND the global trading gate is on.
    Auto-created via ``create_all``.
    """
    __tablename__ = "nifty_open_reversion_positions"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    trade_date = Column(Date, nullable=False)
    side = Column(String(5))                        # BUY | SELL  (the index signal)
    daily_open = Column(Numeric(12, 2))
    trigger_level = Column(Numeric(12, 2))          # the ±offset level that fired
    # ── the traded instrument ──
    instrument_mode = Column(String(16), default="spot")   # spot | option_buy | option_sell
    tradingsymbol = Column(String(60))
    exchange = Column(String(8), default="NFO")
    token = Column(Integer)
    opt_type = Column(String(4))                    # CE | PE
    strike = Column(Numeric(12, 2))
    expiry = Column(Date)
    action = Column(String(5))                      # BUY | SELL on the contract
    lots = Column(Integer, default=1)
    qty = Column(Integer)
    # ── prices ──
    entry_price = Column(Numeric(12, 2))            # premium, or index level for spot
    entry_time = Column(String(12))
    index_entry = Column(Numeric(12, 2))
    stop_loss = Column(Numeric(12, 2))              # on the index
    target = Column(Numeric(12, 2))
    ltp = Column(Numeric(12, 2))
    exit_price = Column(Numeric(12, 2))
    exit_time = Column(String(12))
    index_exit = Column(Numeric(12, 2))
    exit_reason = Column(String(12))                # TARGET | SL | EOD
    # ── result ──
    points = Column(Numeric(12, 2))
    mtm = Column(Numeric(14, 2), default=0)
    mfe = Column(Numeric(14, 2), default=0)
    mae = Column(Numeric(14, 2), default=0)
    status = Column(String(12), default="OPEN")
    paper = Column(Boolean, default=True)

    __table_args__ = (
        Index("idx_nor_user_date", "user_id", "trade_date"),
    )


class QMREPaperPosition(Base):
    """Paper position for Research #13 (QMRE). SIMULATION ONLY — no real order is
    ever placed. Auto-created via ``create_all``."""
    __tablename__ = "qmre_paper_positions"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    trade_date = Column(Date, nullable=False)
    symbol = Column(String(40))
    direction = Column(String(5), default="LONG")     # LONG | SHORT
    mode = Column(String(10), default="intraday")     # intraday | swing
    qty = Column(Integer)
    entry_price = Column(Numeric(12, 2))
    entry_time = Column(String(20))
    sl = Column(Numeric(12, 2))
    target = Column(Numeric(12, 2))
    ltp = Column(Numeric(12, 2))
    mtm = Column(Numeric(14, 2), default=0)
    mfe = Column(Numeric(14, 2), default=0)
    mae = Column(Numeric(14, 2), default=0)
    status = Column(String(12), default="OPEN")       # OPEN | TARGET | STOP | SQUAREOFF | MANUAL
    exit_price = Column(Numeric(12, 2))
    exit_time = Column(String(20))
    exit_reason = Column(String(12))
    score = Column(Numeric(6, 1))
    signal_class = Column(String(6))
    strategy_version = Column(String(16))
    source = Column(String(10), default="manual")     # manual | auto
    note = Column(Text)

    __table_args__ = (Index("idx_qmre_pos_user_date", "user_id", "trade_date"),)


class QMREBacktestRun(Base):
    """Stored QMRE backtest summary (reproducibility + audit). Full trades kept as
    JSONB so a run can be reopened exactly as produced."""
    __tablename__ = "qmre_backtest_runs"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    label = Column(String(120))
    start_date = Column(Date)
    end_date = Column(Date)
    strategy_version = Column(String(16))
    config = Column(JSONB)
    stats = Column(JSONB)
    trades = Column(JSONB)

    __table_args__ = (Index("idx_qmre_bt_user", "user_id", "created_at"),)


class VWAPOptionsPosition(Base):
    """Paper/live position for the VWAP Options Engine (NIFTY index options).

    Paper by default; a real order is only ever sent when the strategy's
    ``paper_trade`` is off AND the global trading gate is on. Auto-created via
    ``create_all``.
    """
    __tablename__ = "vwap_options_positions"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    trade_date = Column(Date, nullable=False)
    rule = Column(String(120))                      # line · event → action
    line = Column(String(40))
    event = Column(String(20))
    opt_type = Column(String(2))                    # CE | PE
    symbol = Column(String(100))
    strike = Column(Numeric(12, 2))
    expiry = Column(String(12))
    offset_steps = Column(Integer)
    token = Column(Integer)
    qty = Column(Integer)
    lot = Column(Integer)
    index_price = Column(Numeric(12, 2))
    vwap_level = Column(Numeric(12, 2))
    entry_price = Column(Numeric(12, 2))
    entry_time = Column(String(12))
    target = Column(Numeric(12, 2))
    sl = Column(Numeric(12, 2))
    ltp = Column(Numeric(12, 2))
    mtm = Column(Numeric(14, 2), default=0)
    mfe = Column(Numeric(14, 2), default=0)
    mae = Column(Numeric(14, 2), default=0)
    status = Column(String(12), default="OPEN")     # OPEN | TARGET | STOP | SQUAREOFF | MANUAL
    exit_price = Column(Numeric(12, 2))
    exit_time = Column(String(12))
    exit_reason = Column(String(12))
    paper = Column(Boolean, default=True)
    engine_version = Column(String(16))

    __table_args__ = (Index("idx_vwapopt_user_date", "user_id", "trade_date"),)


class VWAPOptionsBacktestRun(Base):
    """Stored VWAP-options backtest (reproducibility + audit)."""
    __tablename__ = "vwap_options_backtest_runs"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    label = Column(String(120))
    start_date = Column(Date)
    end_date = Column(Date)
    engine_version = Column(String(16))
    config = Column(JSONB)
    stats = Column(JSONB)
    by_source = Column(JSONB)
    trades = Column(JSONB)
    skipped = Column(JSONB)

    __table_args__ = (Index("idx_vwapopt_bt_user", "user_id", "created_at"),)


class IndexStraddlePosition(Base):
    """Paper/live leg for the Index Straddle Engine.

    One row per LEG (a straddle writes two: CE and PE), linked by ``group_id`` so
    the pair can be closed and reported together. ``direction`` records whether
    the structure was sold or bought. Real orders only when paper_trade is off
    AND the global trading gate is on. Auto-created via ``create_all``.
    """
    __tablename__ = "index_straddle_positions"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    trade_date = Column(Date, nullable=False)
    group_id = Column(String(40), index=True)       # ties the two legs together
    # ── the structure ──
    direction = Column(String(6), default="short")  # short | long
    structure = Column(String(10), default="straddle")
    dte = Column(Integer)
    # ── the traded contract ──
    tradingsymbol = Column(String(60))
    exchange = Column(String(8), default="NFO")
    token = Column(Integer)
    opt_type = Column(String(4))                    # CE | PE
    strike = Column(Numeric(12, 2))
    expiry = Column(Date)
    action = Column(String(5))                      # BUY | SELL on the contract
    lots = Column(Integer, default=1)
    qty = Column(Integer)
    # ── prices ──
    entry_price = Column(Numeric(12, 2))            # premium per unit
    entry_time = Column(String(12))
    spot_entry = Column(Numeric(12, 2))
    exit_price = Column(Numeric(12, 2))
    exit_time = Column(String(12))
    spot_exit = Column(Numeric(12, 2))
    exit_reason = Column(String(16))                # SL | TARGET | EOD | MANUAL
    ltp = Column(Numeric(12, 2))
    # ── result ──
    mtm = Column(Numeric(14, 2))                    # rupees, this leg
    combined_entry = Column(Numeric(12, 2))         # both legs at entry
    combined_ltp = Column(Numeric(12, 2))
    status = Column(String(10), default="OPEN")     # OPEN | CLOSED
    paper = Column(Boolean, default=True)


class MarketStorePartition(Base):
    """Catalog of the Market Store — one row per (kind, underlying, month).

    Candles live on disk as zstd Parquet (see research/market_store); this table
    is the index of what exists, so the UI and every backtest can answer "what
    data do we have?" without opening a file. Shared market data, not per user.
    Auto-created via ``create_all``.
    """
    __tablename__ = "market_store_partitions"

    id = Column(Integer, primary_key=True, index=True)
    kind = Column(String(12), nullable=False)          # spot | options
    underlying = Column(String(20), nullable=False)
    year = Column(Integer, nullable=False)
    month = Column(Integer, nullable=False)
    path = Column(String(500))
    rows = Column(Integer, default=0)
    bytes = Column(Integer, default=0)
    checksum = Column(String(64))
    first_ts = Column(DateTime)
    last_ts = Column(DateTime)
    sessions = Column(Integer, default=0)
    contracts = Column(Integer)
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc),
                        onupdate=lambda: datetime.now(timezone.utc))

    __table_args__ = (
        Index("uq_mstore_partition", "kind", "underlying", "year", "month", unique=True),
    )


class MarketStoreIngest(Base):
    """Audit log of every upload into the Market Store — who, what, and what the
    normaliser changed (bad rows dropped, rolling-series duplicates merged)."""
    __tablename__ = "market_store_ingests"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    filename = Column(String(300))
    kind = Column(String(12))
    underlying = Column(String(20))
    status = Column(String(16), default="completed")
    rows_in = Column(Integer, default=0)
    rows_added = Column(Integer, default=0)
    report = Column(JSONB, default=dict)
    error = Column(Text)

    __table_args__ = (Index("idx_mstore_ingest_user", "user_id", "created_at"),)


class MarketStoreBlob(Base):
    """Durable copy of each Market Store partition file (zstd Parquet bytes).

    Local disk is a cache that backtests scan; on hosts whose disk is wiped on deploy
    the cache is restored from here (research/market_store/durable.py). One row per
    (kind, underlying, month), a few MB each. Auto-created via ``create_all``.
    """
    __tablename__ = "market_store_blobs"

    id = Column(Integer, primary_key=True, index=True)
    kind = Column(String(12), nullable=False)
    underlying = Column(String(20), nullable=False)
    year = Column(Integer, nullable=False)
    month = Column(Integer, nullable=False)
    checksum = Column(String(64), nullable=False)
    rows = Column(Integer, default=0)
    bytes = Column(Integer, default=0)
    data = Column(LargeBinary, nullable=False)
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc),
                        onupdate=lambda: datetime.now(timezone.utc))

    __table_args__ = (
        Index("uq_mstore_blob", "kind", "underlying", "year", "month", unique=True),
    )


class OILabSignal(Base):
    """OI Lab signal desk — every Gann × OI signal fired live (NIFTY / SENSEX).

    Market-wide, not per user: one row per (day, underlying, bar, setup, level). Paper
    positions reference it. Auto-created via ``create_all``.
    """
    __tablename__ = "oi_lab_signals"

    id = Column(Integer, primary_key=True, index=True)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    trade_date = Column(Date, nullable=False)
    underlying = Column(String(20), nullable=False)
    bar_time = Column(String(5))                    # 5-min close the decision was made on (HH:MM)
    setup = Column(String(24))
    side = Column(String(2))                        # CE | PE
    level = Column(Numeric(12, 2))                  # the Gann level
    spot = Column(Numeric(12, 2))
    spot_target = Column(Numeric(12, 2))
    invalidation = Column(Numeric(12, 2))
    strike = Column(Numeric(12, 2))
    tradingsymbol = Column(String(60))
    token = Column(Integer)
    exchange = Column(String(8))
    expiry = Column(Date)
    lot_size = Column(Integer)
    premium = Column(Numeric(12, 2))                # contract LTP when the signal fired
    plans = Column(JSONB, default=dict)             # SWING / SCALP plan
    reasons = Column(JSONB, default=list)
    context = Column(JSONB, default=dict)           # walls, writing balance, wall-hold odds, straddle
    backtest = Column(JSONB, default=dict)          # holdout record of this setup at the time

    __table_args__ = (
        Index("uq_oi_lab_signal", "trade_date", "underlying", "bar_time", "setup", "level", unique=True),
    )


class OILabPaperPosition(Base):
    """OI Lab paper position — a Gann × OI signal traded on paper with live prices.

    PAPER ONLY: never places an order. Opened automatically (auto-paper on) or by hand from the
    signal desk; managed by the background loop (targets, stops, exit alerts, 15:15 square-off).
    Auto-created via ``create_all``.
    """
    __tablename__ = "oi_lab_paper_positions"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc),
                        onupdate=lambda: datetime.now(timezone.utc))
    trade_date = Column(Date, nullable=False)
    signal_id = Column(Integer, ForeignKey("oi_lab_signals.id", ondelete="SET NULL"))
    source = Column(String(8), default="AUTO")      # AUTO | MANUAL
    mode = Column(String(6), default="SWING")       # SWING | SCALP
    underlying = Column(String(20))
    setup = Column(String(24))
    side = Column(String(2))
    tradingsymbol = Column(String(60))
    token = Column(Integer)
    exchange = Column(String(8))
    strike = Column(Numeric(12, 2))
    expiry = Column(Date)
    lots = Column(Integer, default=1)
    qty = Column(Integer)
    # entry and plan
    entry_time = Column(String(8))
    entry_price = Column(Numeric(12, 2))
    spot_entry = Column(Numeric(12, 2))
    level = Column(Numeric(12, 2))
    spot_target = Column(Numeric(12, 2))
    invalidation = Column(Numeric(12, 2))
    premium_stop = Column(Numeric(12, 2))
    premium_target = Column(Numeric(12, 2))
    trail_after = Column(Numeric(12, 2))
    entry_doi_bal = Column(Float)
    adverse_streak = Column(Integer, default=0)
    # live
    ltp = Column(Numeric(12, 2))
    spot_ltp = Column(Numeric(12, 2))
    mtm = Column(Numeric(14, 2))
    max_favourable = Column(Numeric(12, 2), default=0)
    max_adverse = Column(Numeric(12, 2), default=0)
    alerts = Column(JSONB, default=list)
    # exit
    status = Column(String(8), default="OPEN")      # OPEN | CLOSED
    exit_time = Column(String(8))
    exit_price = Column(Numeric(12, 2))
    spot_exit = Column(Numeric(12, 2))
    exit_reason = Column(String(32))
    pnl_points = Column(Numeric(12, 2))
    charges = Column(Numeric(12, 2))
    pnl = Column(Numeric(14, 2))                    # rupees, after statutory charges

    __table_args__ = (
        Index("idx_oi_lab_paper_user_date", "user_id", "trade_date"),
        Index("idx_oi_lab_paper_status", "status"),
    )


class MyEquityStock(Base):
    """A stock the user is researching in My Equity Workspace.

    One row per (user, symbol): the day it was added, the research entry levels to watch
    (the row blinks when price touches one) and a free-text note. Research only — nothing
    here places an order. Auto-created via ``create_all``.
    """
    __tablename__ = "my_equity_stocks"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc),
                        onupdate=lambda: datetime.now(timezone.utc))
    symbol = Column(String(32), nullable=False)
    exchange = Column(String(8), default="NSE")
    token = Column(Integer)
    company = Column(String(120))                   # from the instrument dump, used for news search
    added_on = Column(Date)                         # the day the research was done, not the day it was typed in
    levels = Column(JSONB, default=list)            # [{"price": 3100, "track": true}, …]
    category = Column(String(12), default="SWING")  # INVESTMENT | SWING
    sector = Column(String(60))
    industry = Column(String(90))
    sector_source = Column(String(8))               # auto (looked up) | manual (you edited it)
    note = Column(Text)
    touch_pct = Column(Float, default=0.25)         # how close counts as "touched", in %
    archived = Column(Boolean, default=False)
    alerts_on = Column(Boolean, default=True)       # send Telegram alerts for this stock
    alert_state = Column(JSONB, default=dict)       # {alert key: date sent} — one alert per day
    auto_fno = Column(Boolean, default=False)       # buy 1 ATM call when a level triggers (opt-in)
    last_touch_at = Column(DateTime)                # last time price touched one of the levels
    last_touch_level = Column(Numeric(12, 2))

    __table_args__ = (
        Index("uq_my_equity_stock", "user_id", "symbol", "exchange", unique=True),
    )


class FluxLabRun(Base):
    """One Flux Lab backtest / research run — the reproducibility record.

    Everything needed to repeat a run exactly is stored: the full configuration, a hash of it,
    the engine version and the data range actually covered. Results live in ``flux_lab_trades``
    so the ledger stays queryable; this row carries the headline statistics only.
    Auto-created via ``create_all``.
    """
    __tablename__ = "flux_lab_runs"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    label = Column(String(120))
    kind = Column(String(16), default="backtest")     # backtest | walkforward | sweep | robustness
    underlying = Column(String(20), default="NIFTY")
    strategy_name = Column(String(120))
    start_date = Column(Date)
    end_date = Column(Date)
    timeframe = Column(Integer, default=5)
    config = Column(JSONB, default=dict)              # the exact RunConfig that produced this
    config_hash = Column(String(16), index=True)      # same hash = same run, byte for byte
    engine_version = Column(String(16))
    status = Column(String(12), default="ok")         # ok | error | running
    message = Column(Text)
    sessions = Column(Integer, default=0)
    signals_count = Column(Integer, default=0)
    trades_count = Column(Integer, default=0)
    seconds = Column(Float, default=0)
    summary = Column(JSONB, default=dict)             # headline stats, breakdowns, skips, warnings

    __table_args__ = (Index("idx_flux_run_user", "user_id", "created_at"),)


class FluxLabTrade(Base):
    """One simulated (or paper) trade, with the reasoning that produced it.

    Index points and option rupees are stored in separate columns and never summed — the whole
    point of the lab is that they are different things. Auto-created via ``create_all``.
    """
    __tablename__ = "flux_lab_trades"

    id = Column(Integer, primary_key=True, index=True)
    run_id = Column(Integer, ForeignKey("flux_lab_runs.id", ondelete="CASCADE"), index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    mode = Column(String(10), default="BACKTEST")     # BACKTEST | REPLAY | PAPER
    trade_no = Column(Integer)
    trade_date = Column(Date)
    signal_time = Column(String(5))
    entry_time = Column(String(5))
    exit_time = Column(String(5))
    side = Column(String(2))                          # CE | PE
    contract = Column(String(60))
    strike = Column(Numeric(12, 2))
    expiry = Column(Date)
    dte = Column(Integer)
    lots = Column(Integer)
    qty = Column(Integer)
    option_entry = Column(Numeric(12, 2))
    option_exit = Column(Numeric(12, 2))
    spot_entry = Column(Numeric(12, 2))
    spot_exit = Column(Numeric(12, 2))
    spot_move_pts = Column(Numeric(12, 2))            # index points — NOT P&L
    spot_mfe_pts = Column(Numeric(12, 2))
    spot_mae_pts = Column(Numeric(12, 2))
    option_mfe_pct = Column(Numeric(12, 2))
    option_mae_pct = Column(Numeric(12, 2))
    gross_pts = Column(Numeric(12, 2))                # option premium points
    charges = Column(Numeric(12, 2))
    pnl = Column(Numeric(14, 2))                      # rupees, after charges
    exit_reason = Column(String(12))
    held_min = Column(Integer)
    bucket = Column(String(16))
    dow = Column(Integer)
    month = Column(String(8))
    year = Column(Integer)
    regime = Column(JSONB, default=dict)
    reasons = Column(JSONB, default=list)             # every condition and its value at entry
    indicators = Column(JSONB, default=dict)
    ladder = Column(JSONB, default=dict)              # bars taken to reach each point milestone
    status = Column(String(8), default="CLOSED")      # OPEN (live paper) | CLOSED

    __table_args__ = (Index("idx_flux_trade_run", "run_id", "trade_no"),
                      Index("idx_flux_trade_user_mode", "user_id", "mode", "trade_date"))


class FluxLabSignal(Base):
    """Live/paper signal audit — every decision the engine made in real time, taken or not.

    This is what makes a backtest-versus-paper discrepancy debuggable instead of mysterious.
    Auto-created via ``create_all``.
    """
    __tablename__ = "flux_lab_signals"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    mode = Column(String(10), default="PAPER")
    trade_date = Column(Date)
    bar_time = Column(String(5))
    strategy_name = Column(String(120))
    side = Column(String(2))
    spot = Column(Numeric(12, 2))
    fired = Column(Boolean, default=False)
    acted = Column(Boolean, default=False)
    skip_reason = Column(String(120))
    reasons = Column(JSONB, default=list)
    indicators = Column(JSONB, default=dict)
    regime = Column(JSONB, default=dict)
    trade_id = Column(Integer, ForeignKey("flux_lab_trades.id", ondelete="SET NULL"))

    __table_args__ = (Index("idx_flux_signal_user_date", "user_id", "trade_date"),)


class OIBiasTick(Base):
    """One minute's reading of the OI Lab's "who is in control" score.

    The score the X-Ray shows is computed from the live chain and then thrown away — refresh
    and the previous reading is gone. This table keeps it, one row per index per minute, so
    the day can be replayed afterwards and the score lined up against what price actually did.

    Stored at one-minute resolution only. The 5, 15, 30 and 60-minute views the UI offers are
    aggregated from these rows on read rather than written separately: a bucket is just a
    bucket, and keeping one copy means the coarse views can never drift from the fine one.

    ``(index_key, trading_date, minute)`` is unique, so the recorder is idempotent — writing
    the same minute twice updates it instead of duplicating, which is what makes autosaving
    safe to run from a loop that may tick more than once in a minute. Auto-created via
    ``create_all``.
    """
    __tablename__ = "oi_bias_tick"

    id = Column(Integer, primary_key=True, index=True)
    index_key = Column(String(16), nullable=False)      # NIFTY | SENSEX | BANKNIFTY | …
    trading_date = Column(Date, nullable=False)
    minute = Column(Integer, nullable=False)            # minutes from midnight, IST
    captured_at = Column(DateTime, default=datetime.utcnow)

    score = Column(Float)                               # the bias score, -100..+100
    label = Column(String(24))                          # Strong bullish … Strong bearish
    spot = Column(Float)                                # the index at that minute
    spot_change_pct = Column(Float)
    pcr_oi = Column(Float)
    max_pain = Column(Float)
    straddle = Column(Float)
    atm_iv = Column(Float)
    expiry = Column(Date)
    dte = Column(Integer)
    # the weighted parts behind the score, so a past reading can be explained and not just
    # plotted — without them a stored number is a claim with no working shown
    components = Column(JSONB, default=list)

    __table_args__ = (
        UniqueConstraint("index_key", "trading_date", "minute", name="uq_oi_bias_tick_slot"),
        Index("idx_oi_bias_tick_lookup", "index_key", "trading_date", "minute"),
    )


class OIAutoPosition(Base):
    """One automatic option position opened from the OI Lab bias score.

    Positions are held across days (BTST until the target fills or the contract expires), so
    every piece of state lives here rather than in memory: a restart, a reconnect or a crash
    re-reads this table and carries on exactly where it stopped.

    ``(user_id, index_key, side, signal_date)`` is unique. That is the rule "one call and one
    put per index per day" enforced by the database itself, so no amount of loop re-entry or
    duplicate ticks can open a second position for the same side on the same day. A failed or
    rejected attempt reuses the same row and counts in ``entry_attempts``.

    ``mode`` is frozen at entry. Switching the desk from paper to live does not turn earlier
    paper positions into live ones — they keep being managed as paper until they close.

    ``events`` is an append-only audit trail: every order id, every GTT id, every status the
    broker reported and every decision taken, with the time it happened.
    """
    __tablename__ = "oi_auto_position"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, nullable=False)
    index_key = Column(String(16), nullable=False)          # NIFTY | SENSEX
    side = Column(String(2), nullable=False)                # CE | PE
    signal_date = Column(Date, nullable=False)
    mode = Column(String(8), nullable=False, default="paper")
    # PENDING_ENTRY → OPEN → (EXIT_PENDING) → CLOSED, or FAILED if no fill ever happened
    state = Column(String(20), nullable=False, default="PENDING_ENTRY")

    signal_minute = Column(Integer)
    signal_score = Column(Float)
    signal_spot = Column(Float)

    tradingsymbol = Column(String(40))
    exchange = Column(String(8))
    instrument_token = Column(BigInteger)
    strike = Column(Float)
    expiry = Column(Date)
    lot_size = Column(Integer)
    lots = Column(Integer)
    qty = Column(Integer)

    entry_tag = Column(String(20))                          # Kite order tag, for recovery
    entry_order_id = Column(String(40))
    entry_attempts = Column(Integer, default=0)
    entry_placed_at = Column(DateTime)
    entry_price = Column(Float)                             # average FILL price, never LTP
    entry_time = Column(DateTime)

    target_multiple = Column(Float)
    target_price = Column(Float)
    stop_price = Column(Float)                              # None = no stop loss
    # the target / stop rule in force when the position was opened, so a later settings
    # change never moves the exits of a position that is already open
    exit_spec = Column(JSONB)
    gtt_id = Column(String(40))
    gtt_status = Column(String(20))

    exit_order_id = Column(String(40))
    exit_placed_at = Column(DateTime)
    exit_price = Column(Float)
    exit_time = Column(DateTime)
    exit_reason = Column(String(24))                        # TARGET | STOP | EXPIRY | MANUAL | EXTERNAL | EXPIRED

    realised_pnl = Column(Float)
    ltp = Column(Float)
    ltp_at = Column(DateTime)
    peak_price = Column(Float)                              # highest premium seen since entry

    needs_attention = Column(Boolean, default=False)
    attention = Column(Text)
    events = Column(JSONB, default=list)

    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    __table_args__ = (
        UniqueConstraint("user_id", "index_key", "side", "signal_date",
                         name="uq_oi_auto_one_side_per_day"),
        Index("idx_oi_auto_user_state", "user_id", "state"),
    )
