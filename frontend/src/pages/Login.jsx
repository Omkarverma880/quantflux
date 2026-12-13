import React, { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../AuthContext';
import { useToast } from '../ToastContext';
import {
  Lock, User, Eye, EyeOff, Loader2, ArrowRight, Mail, UserPlus, X,
  TrendingUp, TrendingDown, Bot, FlaskConical, LineChart, ShieldCheck, Target, Activity, Sparkles,
} from 'lucide-react';
import { LogoIcon } from '../components/QuantFluxLogo';

/**
 * Login — modern, 3D-styled, theme-proof entry page.
 *
 * All handlers (login / register / forgot / reset) and state preserved exactly.
 * Only the visual layout changed. Wrapped in ``.login-force-dark`` so the page
 * always looks premium dark regardless of the user's saved theme.
 */
export default function Login() {
  const { login } = useAuth();
  const toast = useToast();
  const [mode, setMode] = useState('login'); // 'login' | 'register' | 'forgot' | 'reset'
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [loading, setLoading] = useState(false);
  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showJanmashtami, setShowJanmashtami] = useState(false);

  const handleLogin = async (e) => {
    e.preventDefault();
    if (!username || !password) return;
    setLoading(true);
    try {
      const res = await fetch('/api/auth/app-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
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
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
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
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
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
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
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
         style={{ background: 'radial-gradient(1200px 800px at 20% 15%, #141033 0%, #0a0215 55%, #050007 100%)' }}>
      {/* 3D depth background: candle silhouettes + neon rails + floating glyphs */}
      <Candlestick3DBackground />
      <FloatingAmbient />
      <NeonRails />

      <div className="relative z-10 min-h-screen grid grid-cols-1 xl:grid-cols-[1.1fr_minmax(0,460px)_300px] gap-6 lg:gap-10 px-5 py-6 lg:px-10 lg:py-10">

        {/* ── LEFT: brand showcase ─────────────────────────────────────── */}
        <div className="hidden lg:flex flex-col justify-center gap-6 xl:gap-8">
          <JaiShriHeader onJanmashtami={() => setShowJanmashtami(true)} />
          <BrandHero />
          <FeatureChips />
          <BullBearBadge />
        </div>

        {/* ── CENTER: glass login card ────────────────────────────────── */}
        <div className="flex items-center justify-center">
          <div className="w-full max-w-md relative">
            {/* a soft neon halo behind the card */}
            <div className="absolute -inset-4 rounded-[26px] blur-2xl opacity-50 pointer-events-none"
                 style={{ background: 'conic-gradient(from 180deg at 50% 50%, #8b5cf6, #22d3ee, #ec4899, #8b5cf6)' }} />
            <div className="glass-card relative p-6 overflow-hidden">
              {/* brand mini-logo inside the card for context */}
              <div className="flex items-center justify-center gap-2.5 mb-5">
                <LogoIcon size={38} className="drop-shadow-[0_0_14px_rgba(139,92,246,0.55)]" />
                <div className="text-left leading-tight">
                  <div className="text-2xl font-extrabold tracking-tight"
                       style={{ background: 'linear-gradient(90deg,#60a5fa,#a78bfa 55%,#f472b6)',
                                WebkitBackgroundClip: 'text', backgroundClip: 'text', color: 'transparent' }}>
                    QuantFlux
                  </div>
                  <div className="text-[10.5px] tracking-[0.18em] uppercase text-gray-400">Automated Market Trading</div>
                </div>
              </div>

              {/* mode tabs */}
              {(mode === 'login' || mode === 'register') && (
                <div className="flex rounded-full bg-[rgba(255,255,255,0.05)] border border-[rgba(255,255,255,0.08)] p-1 mb-5">
                  <PillTab active={isLogin} onClick={() => setMode('login')} label="Sign In" />
                  <PillTab active={mode === 'register'} onClick={() => setMode('register')} label="Register" />
                </div>
              )}

              {mode === 'forgot' && (
                <div className="mb-5">
                  <h2 className="text-lg font-semibold text-white">Forgot Password</h2>
                  <p className="text-xs text-gray-500 mt-1">
                    Enter your username and registered email to verify your identity.
                  </p>
                </div>
              )}
              {mode === 'reset' && (
                <div className="mb-5">
                  <h2 className="text-lg font-semibold text-white">Set New Password</h2>
                  <p className="text-xs text-gray-500 mt-1">
                    Choose a new password (min 6 characters).
                  </p>
                </div>
              )}

              {/* LOGIN / REGISTER FORM */}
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
                  <Field icon={<User className="w-4 h-4" />} label={isLogin ? 'Username' : 'Username'}>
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

              {/* FORGOT */}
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
                  <SubmitButton loading={loading}
                    disabled={!username || !email} label="Verify Identity" />
                  <button type="button" onClick={() => setMode('login')}
                    className="w-full text-xs text-gray-400 hover:text-white transition">
                    ← Back to Sign In
                  </button>
                </form>
              )}

              {/* RESET */}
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
                  <SubmitButton loading={loading}
                    disabled={!newPassword || !confirmPassword} label="Reset Password" />
                </form>
              )}

              <div className="mt-5 text-center text-[11px] text-gray-500 flex items-center justify-center gap-1.5">
                <ShieldCheck className="w-3 h-3 text-emerald-400" />
                Secure session · Multi-user trading platform
              </div>
            </div>
          </div>
        </div>

        {/* ── RIGHT: live indices ticker ──────────────────────────────── */}
        <div className="hidden xl:flex flex-col justify-center">
          <LiveIndicesTicker />
        </div>

      </div>

      {/* Janmashtami modal preserved verbatim */}
      {showJanmashtami && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
             onClick={() => setShowJanmashtami(false)}>
          <div className="relative w-full max-w-[420px] h-[88vh] rounded-2xl overflow-hidden border border-amber-400/30 shadow-2xl shadow-amber-500/10 bg-white"
               onClick={(e) => e.stopPropagation()}>
            <button type="button" onClick={() => setShowJanmashtami(false)} aria-label="Close greeting"
                    className="absolute top-2 right-2 z-10 p-1.5 rounded-full bg-black/50 text-white/80 hover:bg-black/70 hover:text-white transition-colors">
              <X className="w-4 h-4" />
            </button>
            <iframe src="/happy-janmashtami.html" title="Happy Janmashtami" className="w-full h-full border-0" />
          </div>
        </div>
      )}
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────── */
/*                             Helper components                           */
/* ─────────────────────────────────────────────────────────────────────── */

function PillTab({ active, onClick, label }) {
  return (
    <button type="button" onClick={onClick}
      className={`flex-1 py-2 text-sm font-semibold rounded-full transition-all ${active
        ? 'text-white shadow-[0_6px_20px_rgba(139,92,246,0.45)]'
        : 'text-gray-400 hover:text-white'}`}
      style={active ? { background: 'linear-gradient(90deg,#3b82f6,#8b5cf6)' } : {}}>
      {label}
    </button>
  );
}

function Field({ icon, label, children, right }) {
  return (
    <div className="space-y-1.5">
      <label className="block text-[11.5px] font-medium text-gray-300 uppercase tracking-wider">{label}</label>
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
      className="relative w-full btn-primary glass-btn-primary rounded-full flex items-center justify-center gap-2 py-3 text-sm font-bold uppercase tracking-wider disabled:opacity-50 disabled:cursor-not-allowed overflow-hidden group">
      <span className="relative z-10 flex items-center gap-2">
        {loading ? <Loader2 className="w-4 h-4 animate-spin" />
          : <>{label}<ArrowRight className="w-4 h-4 transition-transform group-hover:translate-x-0.5" /></>}
      </span>
      {/* sweep shine on hover */}
      <span className="absolute inset-0 -translate-x-full group-hover:translate-x-full transition-transform duration-700 ease-out"
            style={{ background: 'linear-gradient(90deg, transparent, rgba(255,255,255,0.18), transparent)' }} />
    </button>
  );
}

function JaiShriHeader({ onJanmashtami }) {
  return (
    <div className="text-center">
      <div className="flex items-center justify-center gap-3 mb-3">
        <span className="h-px w-14 bg-gradient-to-r from-transparent to-amber-400/50" />
        <span className="text-amber-300/80 text-sm">✦</span>
        <span className="h-px w-14 bg-gradient-to-l from-transparent to-amber-400/50" />
      </div>
      <p className="text-2xl font-semibold tracking-wide qf-shimmer-text"
         style={{ background: 'linear-gradient(90deg, #fde68a, #fff7ed, #fcd34d, #fff, #fcd34d, #fde68a)',
                  WebkitBackgroundClip: 'text', backgroundClip: 'text', color: 'transparent',
                  backgroundSize: '220% 100%', filter: 'drop-shadow(0 0 14px rgba(251,191,36,0.35))' }}>
        Jai Shri Radhe Govinda
      </p>
      <div className="flex items-center justify-center gap-3 mt-3">
        <span className="h-px w-14 bg-gradient-to-r from-transparent to-amber-400/50" />
        <span className="text-amber-300/80 text-sm">✦</span>
        <span className="h-px w-14 bg-gradient-to-l from-transparent to-amber-400/50" />
      </div>
      <button type="button" onClick={onJanmashtami}
        className="inline-flex items-center gap-2 mt-4 px-4 py-1.5 rounded-full border border-amber-400/30 bg-amber-400/10 text-amber-200 text-sm font-medium hover:bg-amber-400/20 hover:text-amber-100 transition-colors">
        <Sparkles className="w-3.5 h-3.5" />Happy Janmashtami
      </button>
    </div>
  );
}

function BrandHero() {
  return (
    <div className="text-center">
      <div className="flex items-center justify-center gap-3 mb-2">
        <LogoIcon size={56} className="drop-shadow-[0_0_28px_rgba(139,92,246,0.5)]" />
        <div className="text-6xl xl:text-7xl font-black tracking-tight"
             style={{ background: 'linear-gradient(90deg,#60a5fa 0%,#a78bfa 45%,#f472b6 100%)',
                      WebkitBackgroundClip: 'text', backgroundClip: 'text', color: 'transparent',
                      filter: 'drop-shadow(0 6px 24px rgba(139,92,246,0.35))' }}>
          QuantFlux
        </div>
      </div>
      <p className="text-sm xl:text-base text-gray-400 tracking-wide">
        Automated Market Trading Platform
      </p>
    </div>
  );
}

function FeatureChips() {
  const chips = [
    { icon: Bot,          label: 'Auto Trade' },
    { icon: FlaskConical, label: 'Backtest' },
    { icon: Target,       label: 'Strategy Lab' },
    { icon: LineChart,    label: 'Analytics' },
    { icon: ShieldCheck,  label: 'Risk Control' },
  ];
  return (
    <div className="flex flex-wrap items-center justify-center gap-2.5">
      {chips.map(({ icon: Icon, label }) => (
        <div key={label}
          className="group flex flex-col items-center gap-1.5 px-3.5 py-2.5 rounded-xl
                     bg-[rgba(255,255,255,0.04)] border border-[rgba(255,255,255,0.08)]
                     backdrop-blur-md hover:bg-[rgba(255,255,255,0.08)] hover:border-[rgba(139,92,246,0.5)]
                     hover:shadow-[0_0_20px_rgba(139,92,246,0.25)] transition">
          <span className="w-8 h-8 rounded-lg flex items-center justify-center bg-gradient-to-br from-brand-500/20 to-purple-500/20 border border-white/10">
            <Icon className="w-4 h-4 text-brand-300 group-hover:text-white transition" />
          </span>
          <span className="text-[11px] text-gray-300 font-medium">{label}</span>
        </div>
      ))}
    </div>
  );
}

function BullBearBadge() {
  return (
    <div className="relative mx-auto w-full max-w-md h-44 xl:h-52">
      <div className="absolute inset-0 rounded-3xl blur-2xl opacity-40 pointer-events-none"
           style={{ background: 'radial-gradient(60% 60% at 25% 50%, #22d3ee, transparent 70%), radial-gradient(60% 60% at 75% 50%, #f472b6, transparent 70%)' }} />
      <div className="relative h-full flex items-center justify-around px-6">
        {/* Bull — glowing cyan */}
        <div className="flex flex-col items-center gap-1">
          <span className="text-7xl xl:text-8xl select-none"
                style={{ filter: 'drop-shadow(0 0 16px rgba(34,211,238,0.9)) drop-shadow(0 0 32px rgba(59,130,246,0.6))' }}>
            🐂
          </span>
          <span className="text-[10.5px] uppercase tracking-[0.25em] font-bold text-cyan-300">Bulls</span>
        </div>
        {/* vs */}
        <div className="flex flex-col items-center gap-1 -mt-4">
          <span className="text-[10px] uppercase tracking-[0.3em] text-gray-500">vs</span>
          <span className="w-px h-14 bg-gradient-to-b from-cyan-400/60 via-white/20 to-pink-400/60" />
        </div>
        {/* Bear — glowing pink */}
        <div className="flex flex-col items-center gap-1">
          <span className="text-7xl xl:text-8xl select-none"
                style={{ filter: 'drop-shadow(0 0 16px rgba(244,114,182,0.9)) drop-shadow(0 0 32px rgba(236,72,153,0.6))' }}>
            🐻
          </span>
          <span className="text-[10.5px] uppercase tracking-[0.25em] font-bold text-pink-300">Bears</span>
        </div>
      </div>
      {/* reflective floor line */}
      <div className="absolute inset-x-6 bottom-2 h-px bg-gradient-to-r from-transparent via-white/40 to-transparent" />
    </div>
  );
}

/* ── Live indices ticker ──────────────────────────────────────────────── */

function LiveIndicesTicker() {
  // Realistic last-close values for the index ticker. Values drift gently on a
  // slow timer so the panel feels alive on the login page. Marked SAMPLE — real
  // live quotes require authentication and arrive after sign-in.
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
        const drift = (Math.sin(Date.now() / (4000 + i * 700)) * 0.04);
        const newP = Number((r.p + drift * 0.04).toFixed(2));
        const newV = Number((r.v * (1 + drift * 0.0002)).toFixed(2));
        return { ...r, v: newV, p: newP };
      }));
    }, 1600);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="glass-card p-4 space-y-3 relative overflow-hidden">
      <div className="absolute inset-0 pointer-events-none opacity-30"
           style={{ background: 'radial-gradient(400px 200px at 90% 0%, rgba(236,72,153,0.25), transparent 55%)' }} />
      <div className="relative flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Activity className="w-4 h-4 text-pink-400" />
          <span className="text-[12px] font-bold uppercase tracking-wider text-white">Live Market</span>
        </div>
        <span className="flex items-center gap-1.5 text-[10px] font-semibold text-emerald-300">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse shadow-[0_0_8px_rgba(16,185,129,0.8)]" />
          SAMPLE
        </span>
      </div>
      <div className="relative space-y-2">
        {rows.map((r) => {
          const up = r.p >= 0;
          return (
            <div key={r.key}
              className="flex items-center justify-between gap-3 p-2.5 rounded-lg
                         bg-[rgba(255,255,255,0.03)] border border-[rgba(255,255,255,0.06)]
                         hover:bg-[rgba(255,255,255,0.06)] transition">
              <div className="min-w-0">
                <div className="text-[11px] font-semibold text-gray-200 truncate">{r.key}</div>
                <div className="mono text-[13px] font-bold text-white tabular-nums">
                  {r.v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </div>
              </div>
              <div className={`flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-bold mono
                ${up ? 'bg-emerald-500/15 text-emerald-300' : 'bg-red-500/15 text-red-300'}`}>
                {up ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
                {up ? '+' : ''}{r.p.toFixed(2)}%
              </div>
            </div>
          );
        })}
      </div>
      <div className="relative text-[10px] text-gray-500 border-t border-white/5 pt-2 leading-snug">
        Sample market view. Real-time quotes stream after you sign in.
      </div>
    </div>
  );
}

/* ── 3D candlestick background (SVG) ──────────────────────────────────── */

function Candlestick3DBackground() {
  // Pseudo-random but stable candle sizes seeded from index.
  const candles = useMemo(() => {
    const arr = [];
    for (let i = 0; i < 46; i++) {
      const h = 30 + ((i * 97) % 180);
      const y = 350 - h + ((i * 41) % 40);
      const isBull = ((i * 13 + 5) % 7) < 4;
      arr.push({ x: 20 + i * 42, y, h, bull: isBull });
    }
    return arr;
  }, []);
  return (
    <div className="absolute inset-0 overflow-hidden pointer-events-none"
         style={{ perspective: '1200px' }}>
      <svg viewBox="0 0 1920 420" preserveAspectRatio="none"
        className="absolute left-0 right-0 bottom-0 w-full h-[52vh]"
        style={{ transform: 'rotateX(55deg) translateY(10%)', transformOrigin: 'bottom center', opacity: 0.55 }}>
        <defs>
          <linearGradient id="bullGrad" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="#22d3ee" stopOpacity="0.95" />
            <stop offset="100%" stopColor="#0891b2" stopOpacity="0.45" />
          </linearGradient>
          <linearGradient id="bearGrad" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="#f472b6" stopOpacity="0.95" />
            <stop offset="100%" stopColor="#be185d" stopOpacity="0.45" />
          </linearGradient>
          <linearGradient id="floorGrad" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="rgba(139,92,246,0.25)" />
            <stop offset="100%" stopColor="rgba(0,0,0,0.0)" />
          </linearGradient>
          <filter id="neonCandle" x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur stdDeviation="4" result="glow" />
            <feMerge>
              <feMergeNode in="glow" /><feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>
        {/* reflective floor wash */}
        <rect x="0" y="340" width="1920" height="80" fill="url(#floorGrad)" />
        {/* grid lines */}
        {Array.from({ length: 10 }).map((_, i) => (
          <line key={i} x1="0" y1={i * 40} x2="1920" y2={i * 40}
                stroke="rgba(148,163,184,0.08)" strokeWidth="1" />
        ))}
        {candles.map((c, i) => (
          <g key={i} filter="url(#neonCandle)">
            {/* wick */}
            <line x1={c.x + 10} y1={c.y - 18} x2={c.x + 10} y2={c.y + c.h + 18}
                  stroke={c.bull ? '#22d3ee' : '#f472b6'} strokeWidth="1.2" opacity="0.65" />
            {/* body */}
            <rect x={c.x} y={c.y} width="20" height={c.h}
                  fill={c.bull ? 'url(#bullGrad)' : 'url(#bearGrad)'}
                  stroke={c.bull ? 'rgba(34,211,238,0.95)' : 'rgba(244,114,182,0.95)'}
                  strokeWidth="0.8" rx="2" />
          </g>
        ))}
      </svg>
      {/* a subtle grid wash over the whole page */}
      <div className="absolute inset-0 opacity-[0.04]"
           style={{ backgroundImage: 'linear-gradient(#fff 1px, transparent 1px), linear-gradient(90deg, #fff 1px, transparent 1px)',
                    backgroundSize: '48px 48px' }} />
      {/* top left big neon blob */}
      <div className="absolute -top-40 -left-24 w-[40rem] h-[40rem] rounded-full blur-3xl opacity-50"
           style={{ background: 'radial-gradient(closest-side, #8b5cf6 0%, transparent 70%)' }} />
      {/* top right pink blob */}
      <div className="absolute -top-10 right-0 w-[26rem] h-[26rem] rounded-full blur-3xl opacity-40"
           style={{ background: 'radial-gradient(closest-side, #ec4899 0%, transparent 70%)' }} />
    </div>
  );
}

function NeonRails() {
  // Two thin diagonal neon lines that sweep across the top for a sci-fi "rail" feel.
  return (
    <>
      <div className="absolute top-12 left-0 right-0 h-px pointer-events-none"
           style={{ background: 'linear-gradient(90deg, transparent, rgba(34,211,238,0.8), rgba(139,92,246,0.8), transparent)',
                    filter: 'blur(0.3px)' }} />
      <div className="absolute top-16 left-0 right-0 h-px pointer-events-none opacity-70"
           style={{ background: 'linear-gradient(90deg, transparent, rgba(236,72,153,0.7), transparent)',
                    filter: 'blur(0.4px)' }} />
    </>
  );
}

function FloatingAmbient() {
  const items = useMemo(() => {
    const glyphs = ['📈', '📊', '✨', '💹', '🪄', '🌠', '🔮', '💎', '⚡'];
    const arr = [];
    for (let i = 0; i < 14; i++) {
      arr.push({
        glyph: glyphs[i % glyphs.length],
        left: Math.round((i * 73) % 100),
        bottom: -10 - ((i * 37) % 40),
        size: 18 + ((i * 13) % 26),
        duration: 14 + ((i * 7) % 18),
        delay: -((i * 11) % 20),
        tilt: ((i * 19) % 24) - 12,
      });
    }
    return arr;
  }, []);
  return (
    <div className="absolute inset-0 overflow-hidden pointer-events-none z-0" aria-hidden="true">
      {items.map((it, i) => (
        <span key={i} className="qf-float"
          style={{
            left: `${it.left}%`, bottom: `${it.bottom}px`,
            fontSize: `${it.size}px`, animationDuration: `${it.duration}s`,
            animationDelay: `${it.delay}s`,
            transform: `rotate(${it.tilt}deg)`,
          }}>
          {it.glyph}
        </span>
      ))}
    </div>
  );
}
