import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../AuthContext';
import { useToast } from '../ToastContext';
import {
  Lock, User, Eye, EyeOff, Loader2, ArrowRight, Mail, UserPlus,
  TrendingUp, TrendingDown, ShieldCheck, Activity, LineChart, Zap, BarChart3, CircleDot,
} from 'lucide-react';
import { LogoIcon } from '../components/QuantFluxLogo';

/**
 * Login — professional trading-terminal landing. Live candle simulator on the left,
 * glass sign-in card in the centre, live index ticker + bull/bear sentiment on the
 * right. No emojis, no decorations unrelated to markets. Every handler, every API
 * call and every form field is preserved verbatim from the previous version.
 */
export default function Login() {
  const { login } = useAuth();
  const toast = useToast();
  const [mode, setMode] = useState('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [loading, setLoading] = useState(false);
  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const handleLogin = async (e) => {
    e.preventDefault();
    if (!username || !password) return;
    setLoading(true);
    try {
      const res = await fetch('/api/auth/app-login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      const data = await res.json();
      if (!res.ok) { toast.error(data.error || 'Login failed'); return; }
      login(data.access_token, username, {
        full_name: data.user?.full_name || username,
        email: data.user?.email || '',
      });
      toast.success('Welcome back!');
    } catch { toast.error('Connection error. Is the server running?'); }
    finally { setLoading(false); }
  };

  const handleRegister = async (e) => {
    e.preventDefault();
    if (!username || !password || !email) return;
    setLoading(true);
    try {
      const res = await fetch('/api/auth/register', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password, email, full_name: fullName }),
      });
      const data = await res.json();
      if (!res.ok) { toast.error(data.detail || data.error || 'Registration failed'); return; }
      login(data.access_token, data.user?.username || username, {
        full_name: data.user?.full_name || fullName || username,
        email: data.user?.email || email,
      });
      toast.success('Account created! Welcome to QuantFlux.');
    } catch { toast.error('Connection error. Is the server running?'); }
    finally { setLoading(false); }
  };

  const handleForgot = async (e) => {
    e.preventDefault();
    if (!username || !email) return;
    setLoading(true);
    try {
      const res = await fetch('/api/auth/forgot-password', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, email }),
      });
      const data = await res.json();
      if (!res.ok) { toast.error(data.detail || data.error || 'Verification failed'); return; }
      setResetToken(data.reset_token);
      setMode('reset');
      toast.success('Identity verified! Set your new password.');
    } catch { toast.error('Connection error. Is the server running?'); }
    finally { setLoading(false); }
  };

  const handleReset = async (e) => {
    e.preventDefault();
    if (!newPassword || !confirmPassword) return;
    if (newPassword !== confirmPassword) { toast.error('Passwords do not match'); return; }
    if (newPassword.length < 6) { toast.error('Password must be at least 6 characters'); return; }
    setLoading(true);
    try {
      const res = await fetch('/api/auth/reset-password', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: resetToken, new_password: newPassword }),
      });
      const data = await res.json();
      if (!res.ok) { toast.error(data.detail || data.error || 'Reset failed'); return; }
      toast.success('Password reset! Please sign in with your new password.');
      setMode('login'); setPassword(''); setNewPassword(''); setConfirmPassword(''); setResetToken('');
    } catch { toast.error('Connection error. Is the server running?'); }
    finally { setLoading(false); }
  };

  const isLogin = mode === 'login';

  return (
    <div className="login-force-dark min-h-screen w-full relative overflow-hidden"
         style={{ background: 'radial-gradient(1400px 900px at 10% 10%, #0b1230 0%, #050816 55%, #02040c 100%)' }}>
      {/* Ambient grid + glows — deliberately subtle so the chart & panels read clean */}
      <AmbientBackdrop />

      <div className="relative z-10 min-h-screen grid grid-cols-1 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,460px)_minmax(0,320px)] gap-6 lg:gap-8 px-5 py-6 lg:px-8 lg:py-8">

        {/* ── LEFT — Brand + live candle simulator ────────────────────── */}
        <aside className="hidden lg:flex flex-col min-h-0 gap-6">
          <BrandHeader />
          <div className="flex-1 min-h-0">
            <CandleSimulator />
          </div>
          <KeyStats />
        </aside>

        {/* ── CENTER — Glass login card ───────────────────────────────── */}
        <main className="flex items-center justify-center">
          <div className="w-full max-w-md relative">
            {/* soft neon halo */}
            <div className="absolute -inset-4 rounded-[26px] blur-2xl opacity-40 pointer-events-none"
                 style={{ background: 'conic-gradient(from 180deg at 50% 50%, #2563eb, #22d3ee, #8b5cf6, #2563eb)' }} />
            <div className="glass-card relative p-6 overflow-hidden">
              <div className="lg:hidden mb-5">
                <BrandHeader compact />
              </div>

              <div className="flex items-center gap-2.5 mb-5">
                <LogoIcon size={36} className="drop-shadow-[0_0_14px_rgba(59,130,246,0.55)]" />
                <div className="text-left leading-tight">
                  <div className="text-xl font-extrabold tracking-tight"
                       style={{ background: 'linear-gradient(90deg,#60a5fa,#22d3ee 55%,#a78bfa)',
                                WebkitBackgroundClip: 'text', backgroundClip: 'text', color: 'transparent' }}>
                    Sign in to QuantFlux
                  </div>
                  <div className="text-[10.5px] tracking-[0.18em] uppercase text-gray-400">Automated Market Trading</div>
                </div>
              </div>

              {(mode === 'login' || mode === 'register') && (
                <div className="flex rounded-full bg-[rgba(255,255,255,0.05)] border border-[rgba(255,255,255,0.08)] p-1 mb-5">
                  <PillTab active={isLogin} onClick={() => setMode('login')} label="Sign In" />
                  <PillTab active={mode === 'register'} onClick={() => setMode('register')} label="Register" />
                </div>
              )}

              {mode === 'forgot' && (
                <div className="mb-5">
                  <h2 className="text-lg font-semibold text-white">Forgot Password</h2>
                  <p className="text-xs text-gray-500 mt-1">Enter your username and registered email to verify your identity.</p>
                </div>
              )}
              {mode === 'reset' && (
                <div className="mb-5">
                  <h2 className="text-lg font-semibold text-white">Set New Password</h2>
                  <p className="text-xs text-gray-500 mt-1">Choose a new password (min 6 characters).</p>
                </div>
              )}

              {(mode === 'login' || mode === 'register') && (
                <form onSubmit={isLogin ? handleLogin : handleRegister} className="space-y-3.5">
                  {!isLogin && (
                    <Field icon={<UserPlus className="w-4 h-4" />} label="Full Name">
                      <input type="text" value={fullName} onChange={(e) => setFullName(e.target.value)}
                        placeholder="John Doe" className="input-field glass-input w-full pl-10" />
                    </Field>
                  )}
                  {!isLogin && (
                    <Field icon={<Mail className="w-4 h-4" />} label="Email">
                      <input type="email" value={email} onChange={(e) => setEmail(e.target.value)}
                        placeholder="you@example.com" required={!isLogin}
                        className="input-field glass-input w-full pl-10" />
                    </Field>
                  )}
                  <Field icon={<User className="w-4 h-4" />} label="Username">
                    <input type="text" value={username} onChange={(e) => setUsername(e.target.value)}
                      placeholder={isLogin ? 'Enter username or email' : 'Choose a username'}
                      autoComplete="username" autoFocus
                      className="input-field glass-input w-full pl-10" />
                  </Field>
                  <Field icon={<Lock className="w-4 h-4" />} label="Password" right={
                    <button type="button" onClick={() => setShowPwd(!showPwd)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-white transition">
                      {showPwd ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>}>
                    <input type={showPwd ? 'text' : 'password'} value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={isLogin ? 'Enter password' : 'Min 6 characters'}
                      autoComplete={isLogin ? 'current-password' : 'new-password'}
                      className="input-field glass-input w-full pl-10 pr-10" />
                  </Field>
                  {isLogin && (
                    <div className="flex justify-end -mt-1">
                      <button type="button" onClick={() => setMode('forgot')}
                        className="text-xs font-medium text-brand-300 hover:text-white transition">
                        Forgot Password?
                      </button>
                    </div>
                  )}
                  {!isLogin && (
                    <div className="rounded-lg border border-[rgba(96,165,250,0.25)] bg-[rgba(59,130,246,0.08)] px-3 py-2">
                      <p className="text-[11.5px] text-brand-300">
                        <span className="font-semibold">Important:</span> Remember your username and email — you'll need both to reset your password.
                      </p>
                    </div>
                  )}
                  <SubmitButton loading={loading}
                    disabled={!username || !password || (!isLogin && !email)}
                    label={isLogin ? 'Sign In' : 'Create Account'} />
                </form>
              )}

              {mode === 'forgot' && (
                <form onSubmit={handleForgot} className="space-y-3.5">
                  <Field icon={<User className="w-4 h-4" />} label="Username">
                    <input type="text" value={username} onChange={(e) => setUsername(e.target.value)}
                      placeholder="Enter your username" autoFocus
                      className="input-field glass-input w-full pl-10" />
                  </Field>
                  <Field icon={<Mail className="w-4 h-4" />} label="Registered Email">
                    <input type="email" value={email} onChange={(e) => setEmail(e.target.value)}
                      placeholder="you@example.com" required
                      className="input-field glass-input w-full pl-10" />
                  </Field>
                  <SubmitButton loading={loading} disabled={!username || !email} label="Verify Identity" />
                  <button type="button" onClick={() => setMode('login')}
                    className="w-full text-xs text-gray-400 hover:text-white transition">
                    ← Back to Sign In
                  </button>
                </form>
              )}

              {mode === 'reset' && (
                <form onSubmit={handleReset} className="space-y-3.5">
                  <Field icon={<Lock className="w-4 h-4" />} label="New Password" right={
                    <button type="button" onClick={() => setShowPwd(!showPwd)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-white transition">
                      {showPwd ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>}>
                    <input type={showPwd ? 'text' : 'password'} value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder="Min 6 characters" autoComplete="new-password" autoFocus
                      className="input-field glass-input w-full pl-10 pr-10" />
                  </Field>
                  <Field icon={<Lock className="w-4 h-4" />} label="Confirm New Password">
                    <input type={showPwd ? 'text' : 'password'} value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Re-enter password" autoComplete="new-password"
                      className="input-field glass-input w-full pl-10" />
                  </Field>
                  <SubmitButton loading={loading} disabled={!newPassword || !confirmPassword} label="Reset Password" />
                </form>
              )}

              <div className="mt-5 pt-4 border-t border-white/5 text-center text-[11px] text-gray-500 flex items-center justify-center gap-1.5">
                <ShieldCheck className="w-3 h-3 text-emerald-400" />
                Secure session · Multi-user trading platform
              </div>
            </div>
          </div>
        </main>

        {/* ── RIGHT — Live indices + bull/bear sentiment ──────────────── */}
        <aside className="hidden lg:flex flex-col gap-4">
          <LiveIndicesTicker />
          <BullBearSentiment />
        </aside>

      </div>
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────── */
/*                          Shared form primitives                          */
/* ─────────────────────────────────────────────────────────────────────── */

function PillTab({ active, onClick, label }) {
  return (
    <button type="button" onClick={onClick}
      className={`flex-1 py-2 text-sm font-semibold rounded-full transition-all ${active
        ? 'text-white shadow-[0_6px_20px_rgba(37,99,235,0.45)]'
        : 'text-gray-400 hover:text-white'}`}
      style={active ? { background: 'linear-gradient(90deg,#2563eb,#22d3ee)' } : {}}>
      {label}
    </button>
  );
}

function Field({ icon, label, children, right }) {
  return (
    <div className="space-y-1.5">
      <label className="block text-[10.5px] font-semibold text-gray-400 uppercase tracking-[0.15em]">{label}</label>
      <div className="relative">
        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400">{icon}</span>
        {children}
        {right}
      </div>
    </div>
  );
}

function SubmitButton({ loading, disabled, label }) {
  return (
    <button type="submit" disabled={loading || disabled}
      className="relative w-full btn-primary glass-btn-primary rounded-lg flex items-center justify-center gap-2 py-3 text-sm font-bold uppercase tracking-wider disabled:opacity-50 disabled:cursor-not-allowed overflow-hidden group">
      <span className="relative z-10 flex items-center gap-2">
        {loading ? <Loader2 className="w-4 h-4 animate-spin" />
          : <>{label}<ArrowRight className="w-4 h-4 transition-transform group-hover:translate-x-0.5" /></>}
      </span>
      <span className="absolute inset-0 -translate-x-full group-hover:translate-x-full transition-transform duration-700 ease-out"
            style={{ background: 'linear-gradient(90deg, transparent, rgba(255,255,255,0.18), transparent)' }} />
    </button>
  );
}

/* ─────────────────────────────────────────────────────────────────────── */
/*                               Panels                                     */
/* ─────────────────────────────────────────────────────────────────────── */

function BrandHeader({ compact = false }) {
  return (
    <div className={compact ? 'text-center' : ''}>
      <div className={`flex items-center ${compact ? 'justify-center' : ''} gap-3`}>
        <LogoIcon size={compact ? 42 : 52} className="drop-shadow-[0_0_24px_rgba(59,130,246,0.45)]" />
        <div className="leading-tight">
          <div className={`${compact ? 'text-3xl' : 'text-5xl xl:text-6xl'} font-black tracking-tight`}
               style={{ background: 'linear-gradient(90deg,#60a5fa 0%,#22d3ee 55%,#a78bfa 100%)',
                        WebkitBackgroundClip: 'text', backgroundClip: 'text', color: 'transparent',
                        filter: 'drop-shadow(0 6px 20px rgba(59,130,246,0.35))' }}>
            QuantFlux
          </div>
          <div className={`${compact ? 'text-[10px]' : 'text-[11px] xl:text-[12px]'} uppercase tracking-[0.2em] text-gray-400 mt-0.5`}>
            Automated Market Trading Platform
          </div>
        </div>
      </div>
      {!compact && (
        <p className="text-sm text-gray-400 mt-3 max-w-lg leading-relaxed">
          Multi-user automated strategies on NIFTY, BANKNIFTY and SENSEX — option-chain insight,
          live risk fences, deep backtesting and paper-trading engines on one terminal.
        </p>
      )}
    </div>
  );
}

function KeyStats() {
  const stats = [
    { label: 'Instruments',   value: 'NIFTY · BNF · SENSEX', icon: BarChart3 },
    { label: 'Engines',       value: '12 live strategies',   icon: Zap },
    { label: 'Backtest span', value: '3 yrs · 1-min OHLC',   icon: LineChart },
    { label: 'Risk fence',    value: 'per-account cap',      icon: ShieldCheck },
  ];
  return (
    <div className="grid grid-cols-2 xl:grid-cols-4 gap-2.5">
      {stats.map(({ label, value, icon: Icon }) => (
        <div key={label}
          className="rounded-xl px-3 py-2.5 bg-[rgba(255,255,255,0.04)] border border-[rgba(255,255,255,0.08)] backdrop-blur-md">
          <div className="flex items-center gap-2 text-brand-300">
            <Icon className="w-3.5 h-3.5" />
            <span className="text-[9.5px] uppercase tracking-[0.18em] text-gray-400 font-semibold">{label}</span>
          </div>
          <div className="text-[12.5px] font-bold text-white mt-1">{value}</div>
        </div>
      ))}
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────── */
/*                 LIVE CANDLE SIMULATOR — the hero element                 */
/* ─────────────────────────────────────────────────────────────────────── */

const CANDLE_COUNT = 56;         // visible candles
const TICK_MS = 120;             // sub-candle tick for live wick movement
const CANDLE_MS = 1400;          // how often a new candle opens
const START_PRICE = 25920;       // NIFTY-like

function CandleSimulator() {
  // Seed with 56 candles that already exist (random walk backwards).
  const [candles, setCandles] = useState(() => seedCandles(CANDLE_COUNT, START_PRICE));
  const [tick, setTick] = useState(0);
  const candlesRef = useRef(candles);
  candlesRef.current = candles;

  // live sub-tick: nudges the last candle's close/hi/lo every TICK_MS
  useEffect(() => {
    const id = setInterval(() => {
      setCandles((cur) => {
        const next = cur.slice();
        const last = { ...next[next.length - 1] };
        const drift = (Math.random() - 0.5) * 12;
        last.c = Math.max(1, last.c + drift);
        last.h = Math.max(last.h, last.c);
        last.l = Math.min(last.l, last.c);
        next[next.length - 1] = last;
        return next;
      });
      setTick((t) => (t + 1) & 0xffff);
    }, TICK_MS);
    return () => clearInterval(id);
  }, []);

  // open a new candle every CANDLE_MS, drop the oldest
  useEffect(() => {
    const id = setInterval(() => {
      setCandles((cur) => {
        const prev = cur[cur.length - 1];
        const open = prev.c;
        const close = open + (Math.random() - 0.5) * 20;
        const high = Math.max(open, close) + Math.random() * 6;
        const low = Math.min(open, close) - Math.random() * 6;
        const vol = Math.round(50 + Math.random() * 180);
        const t = prev.t + 1;
        const next = cur.slice(-CANDLE_COUNT + 1);
        next.push({ o: open, h: high, l: low, c: close, v: vol, t });
        return next;
      });
    }, CANDLE_MS);
    return () => clearInterval(id);
  }, []);

  const last = candles[candles.length - 1];
  const first = candles[0];
  const sessionChg = last.c - first.o;
  const sessionPct = (sessionChg / first.o) * 100;
  const high = Math.max(...candles.map((c) => c.h));
  const low = Math.min(...candles.map((c) => c.l));
  const up = sessionChg >= 0;
  const greens = candles.filter((c) => c.c >= c.o).length;
  const reds = candles.length - greens;

  return (
    <div className="relative h-full rounded-2xl overflow-hidden border border-white/10
                    bg-gradient-to-br from-[#0a0f24] via-[#07091a] to-[#030617]
                    shadow-[0_20px_60px_-20px_rgba(0,0,0,0.6)] flex flex-col">
      {/* header bar — like a broker's instrument strip */}
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-white/5 bg-[rgba(255,255,255,0.02)]">
        <div className="flex items-center gap-3">
          <span className="flex items-center gap-1.5 text-[10px] font-semibold text-emerald-300">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse shadow-[0_0_8px_rgba(16,185,129,0.8)]" />
            LIVE SIMULATION
          </span>
          <span className="text-[10.5px] text-gray-500">QFX · 1m · {CANDLE_COUNT} bars</span>
        </div>
        <div className="flex items-center gap-4 mono text-[11px]">
          <span className="text-gray-400">O <span className="text-white">{last.o.toFixed(2)}</span></span>
          <span className="text-gray-400">H <span className="text-emerald-300">{high.toFixed(2)}</span></span>
          <span className="text-gray-400">L <span className="text-red-300">{low.toFixed(2)}</span></span>
          <span className="text-gray-400">C <span className={up ? 'text-emerald-300' : 'text-red-300'}>{last.c.toFixed(2)}</span></span>
        </div>
      </div>

      {/* big current price */}
      <div className="flex items-end justify-between px-4 pt-3">
        <div>
          <div className="text-[10px] uppercase tracking-[0.25em] text-gray-500">QFX Index</div>
          <div className="flex items-baseline gap-3">
            <div className={`text-3xl xl:text-4xl font-black mono tabular-nums ${up ? 'text-emerald-300' : 'text-red-300'}`}>
              {last.c.toFixed(2)}
            </div>
            <div className={`flex items-center gap-1 text-sm font-bold mono
              ${up ? 'text-emerald-300' : 'text-red-300'}`}>
              {up ? <TrendingUp className="w-4 h-4" /> : <TrendingDown className="w-4 h-4" />}
              {up ? '+' : ''}{sessionChg.toFixed(2)} ({up ? '+' : ''}{sessionPct.toFixed(2)}%)
            </div>
          </div>
        </div>
        <div className="flex gap-1.5 text-[10px]">
          <span className="px-2 py-1 rounded bg-emerald-500/15 text-emerald-300 font-semibold">{greens} GREENS</span>
          <span className="px-2 py-1 rounded bg-red-500/15 text-red-300 font-semibold">{reds} REDS</span>
        </div>
      </div>

      {/* chart */}
      <div className="flex-1 min-h-0 px-2 pb-2">
        <CandleChart candles={candles} tick={tick} />
      </div>
    </div>
  );
}

function seedCandles(n, start) {
  const out = [];
  let p = start;
  for (let i = 0; i < n; i++) {
    const open = p;
    const close = open + (Math.random() - 0.5) * 24;
    const high = Math.max(open, close) + Math.random() * 8;
    const low = Math.min(open, close) - Math.random() * 8;
    out.push({ o: open, h: high, l: low, c: close, v: Math.round(50 + Math.random() * 180), t: i });
    p = close;
  }
  return out;
}

/** Render the candles as SVG. Responsive — uses ResizeObserver to size the viewBox. */
function CandleChart({ candles, tick }) {
  const wrapRef = useRef(null);
  const [size, setSize] = useState({ w: 800, h: 380 });

  useEffect(() => {
    if (!wrapRef.current || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver((entries) => {
      const e = entries[0];
      if (!e) return;
      setSize({ w: Math.max(200, Math.floor(e.contentRect.width)),
                h: Math.max(160, Math.floor(e.contentRect.height)) });
    });
    ro.observe(wrapRef.current);
    return () => ro.disconnect();
  }, []);

  const padL = 44, padR = 60, padT = 14, padB = 44;
  const chartW = size.w - padL - padR;
  const chartH = size.h - padT - padB;
  const volH = Math.round(chartH * 0.22);
  const priceH = chartH - volH - 4;

  const vals = candles.flatMap((c) => [c.h, c.l]);
  const vMax = Math.max(...vals);
  const vMin = Math.min(...vals);
  const pad = (vMax - vMin) * 0.07;
  const hi = vMax + pad;
  const lo = vMin - pad;

  const x = (i) => padL + (i + 0.5) * (chartW / candles.length);
  const y = (v) => padT + ((hi - v) / (hi - lo)) * priceH;
  const bw = Math.max(2, chartW / candles.length - 2);

  const volMax = Math.max(...candles.map((c) => c.v));
  const vy = (v) => padT + priceH + 4 + (1 - v / volMax) * volH;

  const last = candles[candles.length - 1];

  // 20-SMA
  const smaWin = 20;
  const sma = candles.map((_, i) => {
    if (i < smaWin - 1) return null;
    let sum = 0;
    for (let j = i - smaWin + 1; j <= i; j++) sum += candles[j].c;
    return sum / smaWin;
  });
  const smaPath = sma.map((v, i) => (v == null ? '' : `${i === 0 || sma[i - 1] == null ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`)).join(' ');

  // Y-axis ticks
  const ticks = 5;
  const yTicks = Array.from({ length: ticks + 1 }, (_, i) => lo + (i * (hi - lo)) / ticks);

  return (
    <div ref={wrapRef} className="w-full h-full">
      <svg width="100%" height="100%" viewBox={`0 0 ${size.w} ${size.h}`} preserveAspectRatio="none">
        <defs>
          <linearGradient id="bgGlow" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="rgba(59,130,246,0.08)" />
            <stop offset="1" stopColor="rgba(59,130,246,0)" />
          </linearGradient>
          <filter id="candleGlow" x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur stdDeviation="1.4" result="g" />
            <feMerge><feMergeNode in="g" /><feMergeNode in="SourceGraphic" /></feMerge>
          </filter>
        </defs>

        {/* chart background */}
        <rect x={padL} y={padT} width={chartW} height={priceH} fill="url(#bgGlow)" opacity="0.5" />
        {/* horizontal gridlines + y labels */}
        {yTicks.map((v, i) => (
          <g key={i}>
            <line x1={padL} x2={padL + chartW} y1={y(v)} y2={y(v)} stroke="rgba(148,163,184,0.09)" strokeWidth="1" />
            <text x={padL - 6} y={y(v) + 3} textAnchor="end" fontSize="10" fill="#64748b">{v.toFixed(2)}</text>
          </g>
        ))}
        {/* SMA line */}
        {smaPath && <path d={smaPath} fill="none" stroke="#f59e0b" strokeWidth="1.3" opacity="0.85" />}

        {/* candles + volume */}
        {candles.map((c, i) => {
          const up = c.c >= c.o;
          const color = up ? '#10b981' : '#ef4444';
          const bodyTop = y(Math.max(c.o, c.c));
          const bodyBot = y(Math.min(c.o, c.c));
          const h = Math.max(1, bodyBot - bodyTop);
          const cx = x(i);
          return (
            <g key={i} filter={i === candles.length - 1 ? 'url(#candleGlow)' : undefined}>
              <line x1={cx} x2={cx} y1={y(c.h)} y2={y(c.l)} stroke={color} strokeWidth="1" opacity="0.9" />
              <rect x={cx - bw / 2} y={bodyTop} width={bw} height={h}
                    fill={up ? 'rgba(16,185,129,0.85)' : 'rgba(239,68,68,0.85)'}
                    stroke={color} strokeWidth="0.6" rx="0.8" />
              <rect x={cx - bw / 2} y={vy(c.v)} width={bw}
                    height={padT + priceH + 4 + volH - vy(c.v)}
                    fill={color} opacity="0.4" />
            </g>
          );
        })}

        {/* current price line */}
        <line x1={padL} x2={padL + chartW} y1={y(last.c)} y2={y(last.c)}
              stroke={last.c >= last.o ? '#10b981' : '#ef4444'} strokeWidth="0.8"
              strokeDasharray="3 3" opacity="0.65" />
        {/* current price pill on right */}
        <g transform={`translate(${padL + chartW + 4}, ${y(last.c) - 10})`}>
          <rect width="50" height="20" rx="4"
                fill={last.c >= last.o ? '#10b981' : '#ef4444'} />
          <text x="25" y="14" textAnchor="middle" fontSize="11" fontWeight="700" fill="#0b0b0b">
            {last.c.toFixed(2)}
          </text>
        </g>

        {/* volume axis label */}
        <text x={padL - 6} y={padT + priceH + 16} textAnchor="end" fontSize="9" fill="#475569">VOL</text>
        <line x1={padL} x2={padL + chartW} y1={padT + priceH + 4} y2={padT + priceH + 4}
              stroke="rgba(148,163,184,0.12)" strokeWidth="1" />
      </svg>
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────── */
/*                    Live indices ticker + sentiment                       */
/* ─────────────────────────────────────────────────────────────────────── */

function LiveIndicesTicker() {
  const base = useMemo(() => ([
    { key: 'NIFTY 50',    v: 25921.80, p: 0.79 },
    { key: 'BANKNIFTY',   v: 64552.90, p: 1.07 },
    { key: 'SENSEX',      v: 84605.19, p: 0.91 },
    { key: 'FIN NIFTY',   v: 28920.05, p: 1.39 },
    { key: 'MIDCAP SEL',  v: 14538.20, p: 0.47 },
    { key: 'INDIA VIX',   v: 12.86,    p: -3.21 },
  ]), []);
  const [rows, setRows] = useState(base);
  useEffect(() => {
    const t = setInterval(() => {
      setRows((cur) => cur.map((r, i) => {
        const drift = Math.sin(Date.now() / (4000 + i * 700)) * 0.04;
        return {
          ...r,
          v: Number((r.v * (1 + drift * 0.0002)).toFixed(2)),
          p: Number((r.p + drift * 0.04).toFixed(2)),
        };
      }));
    }, 1600);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="glass-card p-3.5 relative overflow-hidden">
      <div className="flex items-center justify-between mb-2.5">
        <div className="flex items-center gap-2">
          <Activity className="w-4 h-4 text-brand-300" />
          <span className="text-[11.5px] font-bold uppercase tracking-wider text-white">Market Snapshot</span>
        </div>
        <span className="flex items-center gap-1.5 text-[9.5px] font-semibold text-amber-300">
          <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse" />
          SAMPLE
        </span>
      </div>
      <div className="space-y-1.5">
        {rows.map((r) => {
          const up = r.p >= 0;
          return (
            <div key={r.key}
              className="flex items-center justify-between gap-3 px-2.5 py-2 rounded-lg
                         bg-[rgba(255,255,255,0.03)] border border-[rgba(255,255,255,0.06)]
                         hover:bg-[rgba(255,255,255,0.06)] transition">
              <div className="min-w-0">
                <div className="text-[10.5px] font-semibold text-gray-300 truncate tracking-wide">{r.key}</div>
                <div className="mono text-[13px] font-bold text-white tabular-nums">
                  {r.v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </div>
              </div>
              <div className={`flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-bold mono
                ${up ? 'bg-emerald-500/15 text-emerald-300' : 'bg-red-500/15 text-red-300'}`}>
                {up ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
                {up ? '+' : ''}{r.p.toFixed(2)}%
              </div>
            </div>
          );
        })}
      </div>
      <div className="text-[10px] text-gray-500 mt-2.5 pt-2 border-t border-white/5 leading-snug">
        Sample market view. Real-time quotes stream after you sign in.
      </div>
    </div>
  );
}

/** Bull/Bear sentiment meter — animated split bar with large counts */
function BullBearSentiment() {
  const [p, setP] = useState(58); // % bullish
  useEffect(() => {
    const id = setInterval(() => {
      setP((v) => {
        const drift = (Math.random() - 0.5) * 3;
        const next = Math.max(25, Math.min(80, v + drift));
        return Number(next.toFixed(1));
      });
    }, 1500);
    return () => clearInterval(id);
  }, []);
  const bear = Number((100 - p).toFixed(1));
  const bias = p >= 55 ? 'Bullish' : p <= 45 ? 'Bearish' : 'Neutral';
  const biasCls = p >= 55 ? 'text-emerald-300' : p <= 45 ? 'text-red-300' : 'text-amber-300';
  return (
    <div className="glass-card p-3.5 relative overflow-hidden">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <CircleDot className="w-4 h-4 text-brand-300" />
          <span className="text-[11.5px] font-bold uppercase tracking-wider text-white">Market Bias</span>
        </div>
        <span className={`text-[10.5px] font-bold uppercase tracking-wider ${biasCls}`}>{bias}</span>
      </div>
      {/* split bar */}
      <div className="flex rounded-md overflow-hidden h-9 border border-white/10">
        <div className="relative flex items-center justify-start px-2.5"
             style={{ width: `${p}%`, background: 'linear-gradient(90deg, #065f46, #10b981)' }}>
          <span className="text-[11px] font-bold mono text-white">{p.toFixed(1)}%</span>
        </div>
        <div className="relative flex items-center justify-end px-2.5"
             style={{ width: `${bear}%`, background: 'linear-gradient(90deg, #ef4444, #7f1d1d)' }}>
          <span className="text-[11px] font-bold mono text-white">{bear.toFixed(1)}%</span>
        </div>
      </div>
      <div className="flex justify-between text-[10px] text-gray-500 mt-1.5 px-0.5 uppercase tracking-wider">
        <span>Bulls</span><span>Bears</span>
      </div>
      <div className="text-[10.5px] text-gray-500 mt-3 pt-2.5 border-t border-white/5 leading-snug">
        Sentiment proxy — drifts every 1.5 s. Real-time OI bias is served after sign-in.
      </div>
    </div>
  );
}

/* ── ambient backdrop: subtle grid + two glows. Deliberately understated. */
function AmbientBackdrop() {
  return (
    <>
      <div className="absolute inset-0 opacity-[0.045] pointer-events-none"
        style={{ backgroundImage: 'linear-gradient(#fff 1px, transparent 1px), linear-gradient(90deg, #fff 1px, transparent 1px)',
                 backgroundSize: '56px 56px' }} />
      <div className="absolute -top-40 -left-24 w-[40rem] h-[40rem] rounded-full blur-3xl opacity-40 pointer-events-none"
        style={{ background: 'radial-gradient(closest-side, #1d4ed8 0%, transparent 70%)' }} />
      <div className="absolute -bottom-40 -right-20 w-[36rem] h-[36rem] rounded-full blur-3xl opacity-35 pointer-events-none"
        style={{ background: 'radial-gradient(closest-side, #0891b2 0%, transparent 70%)' }} />
    </>
  );
}
