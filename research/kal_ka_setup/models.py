"""
Kal Ka Setup — its own tables. No existing model is edited.

    kal_setup_snapshot — one JSON blob per (trading_date, index)
    kal_setup_level    — a published level from yesterday's report
    kal_setup_poll     — daily poll question + vote tally

``Base.metadata.create_all`` creates these on next start; app.server also calls
``_ensure_columns`` so columns added later show up on an existing DB.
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
except Exception:                                   # pragma: no cover
    from sqlalchemy import JSON as JSONB  # type: ignore


class KalSetupSnapshot(Base):
    """A full day's setup as computed by snapshot.build(). One blob per index/day."""
    __tablename__ = "kal_setup_snapshot"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, nullable=False)
    index_key = Column(String(16), nullable=False)
    trading_date = Column(Date, nullable=False)    # the session THIS plan is FOR (tomorrow)
    computed_for = Column(Date, nullable=False)    # the session we PLANNED FROM (today's close)
    payload = Column(JSONB, default=dict)          # 13 sections, computed
    built_at = Column(DateTime, default=datetime.utcnow)

    __table_args__ = (
        UniqueConstraint("user_id", "index_key", "trading_date",
                         name="uq_kal_setup_snapshot"),
        Index("idx_kal_snap_user_date", "user_id", "trading_date"),
    )


class KalSetupLevel(Base):
    """One level that was published in a daily report. Evaluated against the
    next session's bars to populate the 'report card' section.
    """
    __tablename__ = "kal_setup_level"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, nullable=False)
    index_key = Column(String(16), nullable=False)
    for_date = Column(Date, nullable=False)        # the session this level is FOR
    label = Column(String(120), nullable=False)    # "Below 25,800 15-min close?"
    level = Column(Float, nullable=False)          # 25800
    direction = Column(String(10), nullable=False) # above | below | target
    kind = Column(String(16))                      # support | resistance | target | trigger
    note = Column(Text)
    created_at = Column(DateTime, default=datetime.utcnow)

    __table_args__ = (
        Index("idx_kal_level_user_date", "user_id", "index_key", "for_date"),
    )


class KalSetupPoll(Base):
    """Daily poll — stored once per (user, index, date) with a choice tally."""
    __tablename__ = "kal_setup_poll"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, nullable=False)
    index_key = Column(String(16), nullable=False)
    for_date = Column(Date, nullable=False)
    question = Column(Text, nullable=False)
    option_a = Column(String(120), nullable=False)
    option_b = Column(String(120), nullable=False)
    votes_a = Column(Integer, default=0)
    votes_b = Column(Integer, default=0)
    my_vote = Column(String(2))                    # 'A' | 'B' | null
    resolved = Column(String(2))                   # 'A' | 'B' | null
    created_at = Column(DateTime, default=datetime.utcnow)

    __table_args__ = (
        UniqueConstraint("user_id", "index_key", "for_date", name="uq_kal_poll"),
    )
