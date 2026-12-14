import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../AuthContext';
import { useToast } from '../ToastContext';
import {
  Lock, User, Eye, EyeOff, Loader2, ArrowRight, Mail, UserPlus,
  TrendingUp, TrendingDown, ShieldCheck, Activity, Zap, CircleDot,
} from 'lucide-react';
import { LogoIcon } from '../components/QuantFluxLogo';

/**
 * Login — one unified trading-terminal shell.
 *
 * A single outer frame contains everything: a scrolling ticker ribbon at the top,
 * a 2-column body (brand + live candle simulator on the left, sign-in on the right)
 * separated by a single hair-line, and a bull/bear sentiment strip along the bottom.
 * No stand-alone floating cards — every panel shares the shell's chrome.
 *
 * Every handler, every API call, every form field is preserved verbatim.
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
    // On desktop (lg+): locked 2-column terminal, no page scroll.
    // On mobile: regular page scroll — the shell is a card that grows to fit.
    <div className="login-force-dark min-h-[100dvh] lg:h-screen w-full relative lg:overflow-hidden flex items-start lg:items-center justify-center py-4 lg:py-0"
         style={{ background: 'radial-gradient(1400px 900px at 10% 10%, #0b1230 0%, #050816 55%, #02040c 100%)' }}>
      <AmbientBackdrop />

      {/* ── UNIFIED TERMINAL SHELL ── */}
      <div className="relative z-10 w-full max-w-[1480px] lg:h-full lg:max-h-[94vh] mx-2 sm:mx-4 lg:mx-8
                      rounded-2xl border border-white/10
                      bg-gradient-to-br from-[#0b0f24]/90 via-[#070a1a]/90 to-[#040611]/95
                      shadow-[0_30px_120px_-30px_rgba(0,0,0,0.9)] backdrop-blur-xl
                      overflow-hidden flex flex-col">

        <TickerRibbon />

        {/* main split body — vertical on mobile, 2-col on lg+ */}
        <div className="grid lg:grid-cols-[minmax(0,1.55fr)_minmax(0,500px)] lg:flex-1 lg:min-h-0">

          {/* LEFT pane — decorative. Hidden on mobile so the form gets full focus. */}
          <section className="hidden lg:flex relative lg:border-r lg:border-white/10 p-4 lg:p-6 flex-col gap-4 min-h-0">
            <BrandBlock />
            <div className="flex-1 min-h-0">
              <CandleSimulator />
            </div>
            <KeyStatsStrip />
          </section>

          {/* RIGHT pane — the sign-in form. Also carries a compact brand on mobile. */}
          <section className="relative p-4 sm:p-5 lg:p-6 flex flex-col justify-center lg:overflow-y-auto min-h-0">
            <MobileBrand />
            <SignInPane
              mode={mode} setMode={setMode}
              isLogin={isLogin}
              username={username} setUsername={setUsername}
              password={password} setPassword={setPassword}
              email={email} setEmail={setEmail}
              fullName={fullName} setFullName={setFullName}
              showPwd={showPwd} setShowPwd={setShowPwd}
              loading={loading}
              newPassword={newPassword} setNewPassword={setNewPassword}
              confirmPassword={confirmPassword} setConfirmPassword={setConfirmPassword}
              handleLogin={handleLogin} handleRegister={handleRegister}
              handleForgot={handleForgot} handleReset={handleReset}
            />
          </section>
        </div>

        {/* ── Row 3 — bull / bear sentiment strip ────────────────────── */}
        <SentimentStrip />
      </div>
    </div>
  );
}

/**
 * MobileBrand — compact brand + tagline shown only on < lg (where the
 * left pane with the big BrandBlock and candle simulator is hidden).
 */
function MobileBrand() {
  return (
    <div className="lg:hidden flex items-center gap-2.5 mb-4 pb-3 border-b border-white/5">
      <LogoIcon size={36} className="drop-shadow-[0_0_14px_rgba(59,130,246,0.45)] shrink-0" />
      <div className="leading-tight min-w-0">
        <div className="text-2xl font-black tracking-tight"
             style={{ background: 'linear-gradient(90deg,#60a5fa 0%,#22d3ee 55%,#a78bfa 100%)',
                      WebkitBackgroundClip: 'text', backgroundClip: 'text', color: 'transparent' }}>
          QuantFlux
        </div>
        <div className="text-[9.5px] uppercase tracking-[0.2em] text-gray-400 truncate">
          Automated Market Trading
        </div>
      </div>
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────── */
/*                        Scrolling ticker ribbon                           */
/* ─────────────────────────────────────────────────────────────────────── */

function TickerRibbon() {
  // One continuous scrolling strip of indices. Duplicated inline so the CSS
  // keyframe can loop seamlessly; values drift gently to feel alive.
  const base = useMemo(() => ([
    { k: 'NIFTY 50',    v: 25921.80, p: 0.79 },
    { k: 'BANKNIFTY',   v: 64552.90, p: 1.07 },
    { k: 'SENSEX',      v: 84605.19, p: 0.91 },
    { k: 'FIN NIFTY',   v: 28920.05, p: 1.39 },
    { k: 'MIDCAP SEL',  v: 14538.20, p: 0.47 },
    { k: 'INDIA VIX',   v: 12.86,    p: -3.21 },
    { k: 'USD / INR',   v: 84.33,    p: 0.11 },
    { k: 'GOLD',        v: 76892,    p: 0.52 },
    { k: 'CRUDE',       v: 6214,     p: -0.84 },
    { k: 'BRENT',       v: 73.48,    p: -0.61 },
  ]), []);
  const [rows, setRows] = useState(base);
  useEffect(() => {
    const id = setInterval(() => {
      setRows((cur) => cur.map((r, i) => {
        const drift = Math.sin(Date.now() / (4000 + i * 700)) * 0.04;
        return { ...r, p: Number((r.p + drift * 0.04).toFixed(2)),
                       v: Number((r.v * (1 + drift * 0.0002)).toFixed(2)) };
      }));
    }, 1600);
    return () => clearInterval(id);
  }, []);
  const strip = [...rows, ...rows];
  return (
    <div className="border-b border-white/10 bg-[rgba(255,255,255,0.03)] overflow-hidden">
      <div className="flex items-center">
        <div className="flex items-center gap-2 px-2 sm:px-4 py-2 border-r border-white/10
                        bg-gradient-to-r from-brand-600/20 to-transparent whitespace-nowrap shrink-0">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse shadow-[0_0_8px_rgba(16,185,129,0.8)]" />
          <span className="text-[9.5px] sm:text-[10.5px] font-bold uppercase tracking-[0.2em] text-white">Markets</span>
        </div>
        <div className="flex-1 overflow-hidden relative min-w-0">
          <div className="flex items-center gap-6 sm:gap-8 whitespace-nowrap py-2 px-3 sm:px-6
                          animate-[tickerScroll_60s_linear_infinite] hover:[animation-play-state:paused]">
            {strip.map((r, i) => {
              const up = r.p >= 0;
              return (
                <span key={i} className="inline-flex items-center gap-2 text-[12px]">
                  <span className="text-gray-300 font-semibold tracking-wide">{r.k}</span>
                  <span className="mono font-bold text-white tabular-nums">
                    {r.v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </span>
                  <span className={`mono font-bold ${up ? 'text-emerald-300' : 'text-red-300'} inline-flex items-center gap-0.5`}>
                    {up ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
                    {up ? '+' : ''}{r.p.toFixed(2)}%
                  </span>
                  <span className="text-white/10">·</span>
                </span>
              );
            })}
          </div>
        </div>
        <div className="hidden md:flex items-center gap-1.5 px-4 py-2 border-l border-white/10 bg-amber-500/5 whitespace-nowrap">
          <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse" />
          <span className="text-[10px] font-bold uppercase tracking-[0.2em] text-amber-300">Sample</span>
        </div>
      </div>
      <style>{`
        @keyframes tickerScroll {
          from { transform: translateX(0); }
          to   { transform: translateX(-50%); }
        }
      `}</style>
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────── */
/*                             Left pane blocks                             */
/* ─────────────────────────────────────────────────────────────────────── */

function BrandBlock() {
  return (
    <div className="flex items-center gap-3">
      <LogoIcon size={48} className="drop-shadow-[0_0_20px_rgba(59,130,246,0.45)]" />
      <div className="leading-tight">
        <div className="text-4xl xl:text-5xl font-black tracking-tight"
             style={{ background: 'linear-gradient(90deg,#60a5fa 0%,#22d3ee 55%,#a78bfa 100%)',
                      WebkitBackgroundClip: 'text', backgroundClip: 'text', color: 'transparent',
                      filter: 'drop-shadow(0 6px 20px rgba(59,130,246,0.35))' }}>
          QuantFlux
        </div>
        <div className="text-[10.5px] xl:text-[11.5px] uppercase tracking-[0.22em] text-gray-400 mt-0.5">
          Automated Market Trading · One Terminal
        </div>
      </div>
    </div>
  );
}

function KeyStatsStrip() {
  const stats = [
    { label: 'Instruments',   value: 'NIFTY · BNF · SENSEX' },
    { label: 'Live engines',  value: '12 strategies' },
    { label: 'Backtest',      value: '3 yrs · 1-min OHLC' },
    { label: 'Risk fence',    value: 'per-account cap' },
  ];
  return (
    <div className="grid grid-cols-2 xl:grid-cols-4 rounded-lg border border-white/10
                    bg-[rgba(255,255,255,0.03)] divide-y xl:divide-y-0 xl:divide-x divide-white/10 overflow-hidden">
      {stats.map(({ label, value }) => (
        <div key={label} className="px-4 py-2.5">
          <div className="text-[9.5px] uppercase tracking-[0.2em] text-gray-500 font-semibold">{label}</div>
          <div className="text-[12.5px] font-bold text-white mt-0.5">{value}</div>
        </div>
      ))}
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────── */
/*                        Right pane — sign-in form                         */
/* ─────────────────────────────────────────────────────────────────────── */

function SignInPane(p) {
  const {
    mode, setMode, isLogin,
    username, setUsername, password, setPassword, email, setEmail, fullName, setFullName,
    showPwd, setShowPwd, loading,
    newPassword, setNewPassword, confirmPassword, setConfirmPassword,
    handleLogin, handleRegister, handleForgot, handleReset,
  } = p;
  return (
    <div className="mx-auto w-full max-w-sm">
      {/* small trader-style header — embedded, no card */}
      <div className="flex items-center gap-2 text-[10px] uppercase tracking-[0.25em] text-gray-500 mb-2">
        <span className="h-px flex-1 bg-gradient-to-r from-white/20 to-transparent" />
        <span>Access Terminal</span>
        <span className="h-px flex-1 bg-gradient-to-l from-white/20 to-transparent" />
      </div>
      <h1 className="text-2xl font-black text-white tracking-tight text-center mb-1">
        {mode === 'forgot' ? 'Forgot Password'
          : mode === 'reset' ? 'Set New Password'
          : isLogin ? 'Welcome back' : 'Create your account'}
      </h1>
      <p className="text-[12px] text-gray-400 text-center mb-6">
        {mode === 'forgot' ? 'Verify your identity to reset the password.'
          : mode === 'reset' ? 'Choose a new password (min 6 characters).'
          : isLogin ? 'Sign in to access your trading desk.' : 'Join QuantFlux — one terminal, every engine.'}
      </p>

      {(mode === 'login' || mode === 'register') && (
        <div className="flex rounded-full bg-[rgba(255,255,255,0.05)] border border-[rgba(255,255,255,0.08)] p-1 mb-5">
          <PillTab active={isLogin} onClick={() => setMode('login')} label="Sign In" />
          <PillTab active={mode === 'register'} onClick={() => setMode('register')} label="Register" />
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

      <div className="mt-6 pt-4 border-t border-white/5 text-center text-[11px] text-gray-500 flex items-center justify-center gap-1.5">
        <ShieldCheck className="w-3 h-3 text-emerald-400" />
        Secure session · Multi-user trading platform
      </div>
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────── */
/*                        Form primitives (shared)                          */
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
  // Punchy sign-in button. Three layers of lighting that ENHANCE the color
  // instead of washing it out:
  //   1) solid vivid gradient (electric blue → indigo → violet), NO white fade
  //   2) pulsing neon outer glow via animated drop-shadow (box-shadow halo)
  //   3) narrow bright streak that sweeps edge-to-edge, 10% wide, no blend-mode
  //      (so the surface keeps its saturation; only a thin lit column moves)
  return (
    <button type="submit" disabled={loading || disabled}
      className="qf-signin-btn relative w-full rounded-lg flex items-center justify-center gap-2 py-3 text-sm font-black uppercase tracking-[0.18em] disabled:opacity-55 disabled:cursor-not-allowed overflow-hidden group">
      {/* top glass sheen — a very thin bright arc at the top, always on */}
      <span aria-hidden="true" className="qf-sheen absolute inset-x-0 top-0 h-1/2 pointer-events-none" />
      {/* narrow streak that sweeps left → right continuously */}
      <span aria-hidden="true" className="qf-streak absolute inset-0 pointer-events-none" />
      {/* label on top of everything */}
      <span className="relative z-10 flex items-center gap-2 text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.55)]">
        {loading ? <Loader2 className="w-4 h-4 animate-spin" />
          : <>{label}<ArrowRight className="w-4 h-4 transition-transform group-hover:translate-x-0.5" /></>}
      </span>
      <style>{`
        .qf-signin-btn {
          background: linear-gradient(135deg, #22d3ee 0%, #3b82f6 28%, #6d28d9 70%, #ec4899 100%);
          background-size: 180% 180%;
          background-position: 0% 50%;
          border: 1px solid rgba(255,255,255,0.28);
          box-shadow:
            0 0 0 1px rgba(99,102,241,0.25) inset,
            inset 0 1px 0 rgba(255,255,255,0.45),
            inset 0 -1px 0 rgba(0,0,0,0.3),
            0 10px 28px -6px rgba(59,130,246,0.6),
            0 4px 12px -2px rgba(109,40,217,0.5),
            0 0 32px rgba(34,211,238,0.35);
          animation: qf-signin-breath 3.2s ease-in-out infinite;
          transition: transform 160ms ease, filter 180ms ease;
        }
        .qf-signin-btn:hover:not(:disabled) {
          transform: translateY(-1px);
          filter: brightness(1.08) saturate(1.12);
        }
        .qf-signin-btn:active:not(:disabled) { transform: translateY(0); }
        .qf-signin-btn:disabled {
          animation: none;
          box-shadow: 0 2px 8px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.15);
        }
        .qf-signin-btn:disabled .qf-streak,
        .qf-signin-btn:disabled .qf-sheen { display: none; }

        /* breathing halo: the glow pulses in intensity without touching the gradient */
        @keyframes qf-signin-breath {
          0%, 100% {
            box-shadow:
              0 0 0 1px rgba(99,102,241,0.25) inset,
              inset 0 1px 0 rgba(255,255,255,0.45),
              inset 0 -1px 0 rgba(0,0,0,0.3),
              0 10px 28px -6px rgba(59,130,246,0.6),
              0 4px 12px -2px rgba(109,40,217,0.5),
              0 0 32px rgba(34,211,238,0.35);
            background-position: 0% 50%;
          }
          50% {
            box-shadow:
              0 0 0 1px rgba(236,72,153,0.3) inset,
              inset 0 1px 0 rgba(255,255,255,0.5),
              inset 0 -1px 0 rgba(0,0,0,0.3),
              0 14px 38px -4px rgba(99,102,241,0.75),
              0 6px 16px -2px rgba(236,72,153,0.5),
              0 0 48px rgba(139,92,246,0.55);
            background-position: 100% 50%;
          }
        }

        /* thin top sheen — reads like glass */
        .qf-sheen {
          background: linear-gradient(180deg, rgba(255,255,255,0.35) 0%, rgba(255,255,255,0) 100%);
          border-top-left-radius: inherit;
          border-top-right-radius: inherit;
          opacity: 0.6;
        }

        /* narrow light streak, no blend-mode, uses pure alpha so colors stay crisp */
        .qf-streak {
          background: linear-gradient(100deg,
            rgba(255,255,255,0) 0%,
            rgba(255,255,255,0) 44%,
            rgba(255,255,255,0.75) 50%,
            rgba(255,255,255,0) 56%,
            rgba(255,255,255,0) 100%);
          background-size: 220% 100%;
          background-position: -140% 0;
          animation: qf-signin-streak 2.6s ease-in-out infinite;
          filter: blur(0.5px);
        }
        .qf-signin-btn:hover .qf-streak { animation-duration: 1.4s; }

        @keyframes qf-signin-streak {
          0%   { background-position: -140% 0; opacity: 0.9; }
          60%  { background-position: 140% 0;  opacity: 0.9; }
          100% { background-position: 140% 0;  opacity: 0; }
        }
        @media (prefers-reduced-motion: reduce) {
          .qf-signin-btn, .qf-streak { animation: none; }
        }
      `}</style>
    </button>
  );
}

/* ─────────────────────────────────────────────────────────────────────── */
/*                       Bottom sentiment strip                             */
/* ─────────────────────────────────────────────────────────────────────── */

function SentimentStrip() {
  const [p, setP] = useState(58);
  useEffect(() => {
    const id = setInterval(() => {
      setP((v) => {
        const drift = (Math.random() - 0.5) * 3;
        return Number(Math.max(25, Math.min(80, v + drift)).toFixed(1));
      });
    }, 1500);
    return () => clearInterval(id);
  }, []);
  const bear = Number((100 - p).toFixed(1));
  const bias = p >= 55 ? 'Bullish' : p <= 45 ? 'Bearish' : 'Neutral';
  const biasCls = p >= 55 ? 'text-emerald-300' : p <= 45 ? 'text-red-300' : 'text-amber-300';
  return (
    <div className="border-t border-white/10 bg-[rgba(255,255,255,0.025)]">
      <div className="flex items-center gap-2 sm:gap-4 px-3 sm:px-4 py-2 sm:py-2.5">
        <div className="hidden sm:flex items-center gap-2 shrink-0">
          <CircleDot className="w-4 h-4 text-brand-300" />
          <span className="text-[10px] font-bold uppercase tracking-[0.2em] text-white">Market Bias</span>
        </div>
        <div className="flex-1 flex items-center gap-2 sm:gap-3 min-w-0">
          <span className="text-[9.5px] sm:text-[10.5px] text-emerald-300 font-bold mono shrink-0">BULLS {p.toFixed(1)}%</span>
          <div className="flex-1 flex rounded-md overflow-hidden h-2 sm:h-2.5 border border-white/10 bg-black/30 min-w-0">
            <div className="transition-all duration-700"
                 style={{ width: `${p}%`, background: 'linear-gradient(90deg, #065f46, #10b981)' }} />
            <div className="transition-all duration-700"
                 style={{ width: `${bear}%`, background: 'linear-gradient(90deg, #ef4444, #7f1d1d)' }} />
          </div>
          <span className="text-[9.5px] sm:text-[10.5px] text-red-300 font-bold mono shrink-0">BEARS {bear.toFixed(1)}%</span>
        </div>
        <div className="shrink-0 flex items-center gap-2">
          <span className={`text-[9.5px] sm:text-[10.5px] font-bold uppercase tracking-[0.2em] ${biasCls}`}>{bias}</span>
          <span className="hidden md:inline text-[10px] text-gray-500 border-l border-white/10 pl-3">
            Sample · Real OI bias serves after sign-in
          </span>
        </div>
      </div>
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────── */
/*              LIVE CANDLE SIMULATOR (unchanged behaviour)                 */
/* ─────────────────────────────────────────────────────────────────────── */

const CANDLE_COUNT = 56;
const TICK_MS = 120;
const CANDLE_MS = 1400;
const START_PRICE = 25920;

function CandleSimulator() {
  const [candles, setCandles] = useState(() => seedCandles(CANDLE_COUNT, START_PRICE));
  const [tick, setTick] = useState(0);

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

  useEffect(() => {
    const id = setInterval(() => {
      setCandles((cur) => {
        const prev = cur[cur.length - 1];
        const open = prev.c;
        const close = open + (Math.random() - 0.5) * 20;
        const high = Math.max(open, close) + Math.random() * 6;
        const low = Math.min(open, close) - Math.random() * 6;
        const next = cur.slice(-CANDLE_COUNT + 1);
        next.push({ o: open, h: high, l: low, c: close, v: Math.round(50 + Math.random() * 180), t: prev.t + 1 });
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
    <div className="h-full flex flex-col rounded-lg border border-white/10
                    bg-gradient-to-br from-[#070b1c] via-[#050817] to-[#030510]
                    overflow-hidden">
      {/* instrument strip */}
      <div className="flex items-center justify-between gap-4 px-3.5 py-2 border-b border-white/10 bg-[rgba(255,255,255,0.03)]">
        <div className="flex items-center gap-3">
          <span className="flex items-center gap-1.5 text-[10px] font-bold text-emerald-300">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse shadow-[0_0_8px_rgba(16,185,129,0.8)]" />
            LIVE SIM
          </span>
          <span className="text-[10.5px] text-gray-500 font-semibold">QFX · 1m · {CANDLE_COUNT} bars</span>
        </div>
        <div className="hidden sm:flex items-center gap-3 mono text-[11px]">
          <span className="text-gray-500">O <span className="text-white">{last.o.toFixed(2)}</span></span>
          <span className="text-gray-500">H <span className="text-emerald-300">{high.toFixed(2)}</span></span>
          <span className="text-gray-500">L <span className="text-red-300">{low.toFixed(2)}</span></span>
          <span className="text-gray-500">C <span className={up ? 'text-emerald-300' : 'text-red-300'}>{last.c.toFixed(2)}</span></span>
        </div>
      </div>
      {/* big price */}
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
  const out = []; let p = start;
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

function CandleChart({ candles }) {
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

  const padL = 44, padR = 60, padT = 14, padB = 20;
  const chartW = size.w - padL - padR;
  const chartH = size.h - padT - padB;
  const volH = Math.round(chartH * 0.20);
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

  const smaWin = 20;
  const sma = candles.map((_, i) => {
    if (i < smaWin - 1) return null;
    let sum = 0;
    for (let j = i - smaWin + 1; j <= i; j++) sum += candles[j].c;
    return sum / smaWin;
  });
  const smaPath = sma.map((v, i) => (v == null ? '' : `${i === 0 || sma[i - 1] == null ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`)).join(' ');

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
        <rect x={padL} y={padT} width={chartW} height={priceH} fill="url(#bgGlow)" opacity="0.5" />
        {yTicks.map((v, i) => (
          <g key={i}>
            <line x1={padL} x2={padL + chartW} y1={y(v)} y2={y(v)} stroke="rgba(148,163,184,0.09)" strokeWidth="1" />
            <text x={padL - 6} y={y(v) + 3} textAnchor="end" fontSize="10" fill="#64748b">{v.toFixed(2)}</text>
          </g>
        ))}
        {smaPath && <path d={smaPath} fill="none" stroke="#f59e0b" strokeWidth="1.3" opacity="0.85" />}

        {candles.map((c, i) => {
          const upc = c.c >= c.o;
          const color = upc ? '#10b981' : '#ef4444';
          const bodyTop = y(Math.max(c.o, c.c));
          const bodyBot = y(Math.min(c.o, c.c));
          const h = Math.max(1, bodyBot - bodyTop);
          const cx = x(i);
          return (
            <g key={i} filter={i === candles.length - 1 ? 'url(#candleGlow)' : undefined}>
              <line x1={cx} x2={cx} y1={y(c.h)} y2={y(c.l)} stroke={color} strokeWidth="1" opacity="0.9" />
              <rect x={cx - bw / 2} y={bodyTop} width={bw} height={h}
                    fill={upc ? 'rgba(16,185,129,0.85)' : 'rgba(239,68,68,0.85)'}
                    stroke={color} strokeWidth="0.6" rx="0.8" />
              <rect x={cx - bw / 2} y={vy(c.v)} width={bw}
                    height={padT + priceH + 4 + volH - vy(c.v)}
                    fill={color} opacity="0.4" />
            </g>
          );
        })}
        <line x1={padL} x2={padL + chartW} y1={y(last.c)} y2={y(last.c)}
              stroke={last.c >= last.o ? '#10b981' : '#ef4444'} strokeWidth="0.8"
              strokeDasharray="3 3" opacity="0.65" />
        <g transform={`translate(${padL + chartW + 4}, ${y(last.c) - 10})`}>
          <rect width="50" height="20" rx="4" fill={last.c >= last.o ? '#10b981' : '#ef4444'} />
          <text x="25" y="14" textAnchor="middle" fontSize="11" fontWeight="700" fill="#0b0b0b">
            {last.c.toFixed(2)}
          </text>
        </g>
        <line x1={padL} x2={padL + chartW} y1={padT + priceH + 4} y2={padT + priceH + 4}
              stroke="rgba(148,163,184,0.12)" strokeWidth="1" />
      </svg>
    </div>
  );
}

/* ── subtle backdrop — kept but very understated now ─────────────────── */
function AmbientBackdrop() {
  return (
    <>
      <div className="absolute inset-0 opacity-[0.04] pointer-events-none"
        style={{ backgroundImage: 'linear-gradient(#fff 1px, transparent 1px), linear-gradient(90deg, #fff 1px, transparent 1px)',
                 backgroundSize: '56px 56px' }} />
      <div className="absolute -top-40 -left-24 w-[40rem] h-[40rem] rounded-full blur-3xl opacity-40 pointer-events-none"
        style={{ background: 'radial-gradient(closest-side, #1d4ed8 0%, transparent 70%)' }} />
      <div className="absolute -bottom-40 -right-20 w-[36rem] h-[36rem] rounded-full blur-3xl opacity-35 pointer-events-none"
        style={{ background: 'radial-gradient(closest-side, #0891b2 0%, transparent 70%)' }} />
    </>
  );
}
