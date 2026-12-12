"""
Scalper — intraday score-based scalping engine (OI Lab → Scalper tool).

Consumes the score already recorded by the OI Lab bias tape (OIBiasTick). Does NOT compute
a new score of its own and does NOT alter any OI Lab logic. Runs paper simulations on live
scores, replays history as a backtest, keeps a per-user trade ledger, and exports it.

    config.py       validated per-index settings (entry/exit scores, SL on/off, max hold,
                    daily trade cap, directions, costs, timing). Stored per user.
    models.py       scalper_trade — one row per simulated trade. Auto-created by create_all.
    signals.py      two-candle confirmation on completed one-minute score candles.
    engine.py       the paper desk: runs minute by minute from the bias tape; manages open
                    simulated positions; writes the ledger.
    backtest.py     chronological replay of the same rules over OIBiasTick history.

Isolated from every other OI Lab tool: nothing in oi_lab, oi_autotrade, or anywhere else is
mutated by this module. Paper-only — no broker order path exists here, on purpose.
"""
from research.scalper import models as _models  # noqa: F401 — registers scalper_trade
