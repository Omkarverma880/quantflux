import React, { useState, useEffect, useCallback } from 'react';
import { api } from '../api';
import { useToast } from '../ToastContext';
import {
  Settings as SettingsIcon,
  Shield,
  Key,
  Monitor,
  Save,
  AlertTriangle,
  CheckCircle,
  Copy,
  Eye,
  EyeOff,
  Loader2,
  DollarSign,
  ToggleLeft,
  ToggleRight,
  RefreshCw,
  Layers,
  Lock,
  Send,
} from 'lucide-react';

/* ── Change Password card ─────────────────────────── */
function ChangePasswordCard() {
  const toast = useToast();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNext, setShowNext] = useState(false);
  const [saving, setSaving] = useState(false);

  const strengthLabel = (() => {
    if (!next) return null;
    if (next.length < 6) return { txt: 'Too short', cls: 'text-red-400' };
    let score = 0;
    if (/[a-z]/.test(next)) score++;
    if (/[A-Z]/.test(next)) score++;
    if (/\d/.test(next)) score++;
    if (/[^A-Za-z0-9]/.test(next)) score++;
    if (next.length >= 12) score++;
    if (score <= 1) return { txt: 'Weak', cls: 'text-red-400' };
    if (score === 2) return { txt: 'Fair', cls: 'text-yellow-400' };
    if (score === 3) return { txt: 'Good', cls: 'text-blue-400' };
    return { txt: 'Strong', cls: 'text-green-400' };
  })();

  const handleSubmit = async (e) => {
    e?.preventDefault?.();
    if (!current || !next || !confirm) {
      toast.error('Fill all password fields');
      return;
    }
    if (next.length < 6) {
      toast.error('New password must be at least 6 characters');
      return;
    }
    if (next !== confirm) {
      toast.error('New passwords do not match');
      return;
    }
    if (current === next) {
      toast.error('New password must be different from current');
      return;
    }
    setSaving(true);
    try {
      await api.changePassword(current, next);
      toast.success('Password updated');
      setCurrent('');
      setNext('');
      setConfirm('');
    } catch (err) {
      toast.error(err?.message || 'Could not change password');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="card space-y-4">
      <div className="flex items-center gap-2 pb-2 border-b border-surface-3/60">
        <Lock className="w-5 h-5 text-brand-400" />
        <h3 className="font-semibold text-white">Change Password</h3>
      </div>
      <p className="text-xs text-gray-500">
        Update your QuantFlux account password. Your Zerodha credentials are not affected.
      </p>

      <div className="space-y-3">
        {/* Current */}
        <div>
          <label className="block text-sm font-medium text-gray-300 mb-1.5">Current password</label>
          <div className="relative">
            <input
              type={showCurrent ? 'text' : 'password'}
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
              autoComplete="current-password"
              className="input-field w-full pr-10"
              placeholder="Enter current password"
            />
            <button
              type="button"
              onClick={() => setShowCurrent((v) => !v)}
              className="absolute right-3 top-1/2 -translate-y-1/2 p-1 rounded text-gray-400 hover:text-white hover:bg-surface-3 transition-colors"
              tabIndex={-1}
            >
              {showCurrent ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
        </div>

        {/* New + Confirm */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-sm font-medium text-gray-300 mb-1.5">New password</label>
            <div className="relative">
              <input
                type={showNext ? 'text' : 'password'}
                value={next}
                onChange={(e) => setNext(e.target.value)}
                autoComplete="new-password"
                className="input-field w-full pr-10"
                placeholder="Minimum 6 characters"
              />
              <button
                type="button"
                onClick={() => setShowNext((v) => !v)}
                className="absolute right-3 top-1/2 -translate-y-1/2 p-1 rounded text-gray-400 hover:text-white hover:bg-surface-3 transition-colors"
                tabIndex={-1}
              >
                {showNext ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
            {strengthLabel && (
              <p className={`text-[11px] mt-1 ${strengthLabel.cls}`}>Strength: {strengthLabel.txt}</p>
            )}
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-300 mb-1.5">Confirm new password</label>
            <input
              type={showNext ? 'text' : 'password'}
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              autoComplete="new-password"
              className="input-field w-full"
              placeholder="Re-enter new password"
            />
            {confirm && next !== confirm && (
              <p className="text-[11px] mt-1 text-red-400">Passwords do not match</p>
            )}
          </div>
        </div>
      </div>

      <div className="flex items-center justify-end pt-1">
        <button
          type="submit"
          disabled={saving}
          className="btn-primary text-sm flex items-center gap-2 disabled:opacity-50"
        >
          {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Lock className="w-4 h-4" />}
          {saving ? 'Updating...' : 'Update Password'}
        </button>
      </div>
    </form>
  );
}

export default function Settings() {
  const [auth, setAuth] = useState({ authenticated: false, profile: null });
  const [cfg, setCfg] = useState(null);
  const [dirty, setDirty] = useState({});
  const [saving, setSaving] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [showSecret, setShowSecret] = useState(false);
  const [copied, setCopied] = useState(false);
  const toast = useToast();

  const load = useCallback(async () => {
    try {
      const [a, s] = await Promise.all([api.getAuthStatus(), api.getSettings()]);
      setAuth(a);
      setCfg(s);
      setDirty({});
    } catch (e) {
      console.error(e);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  /* Listen for login-success from the Zerodha popup */
  useEffect(() => {
    const onMessage = (e) => {
      if (e.data?.type === 'zerodha_login_success') {
        load();               // re-fetch auth + settings
        toast.success('Logged in successfully');
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [load]);

  /* Also poll auth status while popup might be open (fallback) */
  useEffect(() => {
    if (auth.authenticated) return;
    const id = setInterval(() => {
      api.getAuthStatus().then((a) => {
        if (a.authenticated) {
          setAuth(a);
          toast.success('Logged in successfully');
          clearInterval(id);
        }
      }).catch(() => {});
    }, 3000);
    return () => clearInterval(id);
  }, [auth.authenticated]);

  const handleLogin = async () => {
    try {
      const { login_url } = await api.getLoginUrl();
      window.open(login_url, '_blank', 'width=600,height=700');
    } catch (e) {
      console.error(e);
    }
  };

  /* update local state for a field */
  const set = (field, value) => {
    setCfg((prev) => ({ ...prev, [field]: value }));
    setDirty((prev) => ({ ...prev, [field]: true }));
  };

  /* save only changed fields */
  const handleSave = async () => {
    const payload = {};
    for (const key of Object.keys(dirty)) {
      payload[key] = cfg[key];
    }
    if (Object.keys(payload).length === 0) return;
    setSaving(true);
    try {
      await api.updateSettings(payload);
      setDirty({});
      toast.success('Settings saved successfully');
      // Re-fetch to confirm persisted values
      const fresh = await api.getSettings();
      setCfg(fresh);
    } catch (e) {
      toast.error(e.message || 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const REDIRECT_URL = 'https://quantflux-production.up.railway.app/api/auth/callback';

  const copyRedirect = async () => {
    const text = cfg?.kite_redirect_url || REDIRECT_URL;
    let ok = false;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        ok = true;
      } else {
        // Fallback for non-secure contexts / older browsers
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        ok = document.execCommand('copy');
        document.body.removeChild(ta);
      }
    } catch {
      ok = false;
    }
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } else {
      window.prompt('Copy this URL (Ctrl+C, Enter):', text);
    }
  };

  if (!cfg) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="w-6 h-6 text-brand-400 animate-spin" />
      </div>
    );
  }

  const hasDirty = Object.keys(dirty).length > 0;

  return (
    <div className="p-3 sm:p-6 space-y-4 sm:space-y-6 max-w-[1000px] mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-white">Settings</h1>
          <p className="text-xs sm:text-sm text-gray-500 mt-0.5">
            System configuration &mdash; changes are saved to .env and applied instantly
          </p>
        </div>
        <button
          onClick={handleSave}
          disabled={!hasDirty || saving}
          className={`btn-primary flex items-center gap-2 text-sm ${
            !hasDirty ? 'opacity-40 cursor-not-allowed' : ''
          }`}
        >
          {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
          Save Changes
        </button>
      </div>

      {/* ── Zerodha Connection ────────────────── */}
      <div className="card space-y-4">
        <div className="flex items-center gap-2">
          <Key className="w-5 h-5 text-brand-400" />
          <h3 className="font-semibold text-white">Zerodha Connection</h3>
        </div>

        {auth.authenticated ? (
          <div className="p-4 rounded-lg bg-green-500/5 border border-green-500/20">
            <div className="flex items-center gap-2 mb-3">
              <CheckCircle className="w-5 h-5 text-green-400" />
              <span className="font-medium text-green-400">Connected</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
              <div>
                <span className="text-gray-500">Name:</span>
                <span className="text-white ml-2">{auth.profile?.name}</span>
              </div>
              <div>
                <span className="text-gray-500">User ID:</span>
                <span className="mono text-white ml-2">{auth.profile?.user_id}</span>
              </div>
              <div>
                <span className="text-gray-500">Email:</span>
                <span className="text-white ml-2">{auth.profile?.email}</span>
              </div>
              <div>
                <span className="text-gray-500">Broker:</span>
                <span className="text-white ml-2">{auth.profile?.broker}</span>
              </div>
            </div>
          </div>
        ) : (
          <div className="p-4 rounded-lg bg-yellow-500/5 border border-yellow-500/20">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-5 h-5 text-yellow-400" />
                <span className="text-yellow-400 font-medium">Not connected</span>
              </div>
              <button onClick={handleLogin} className="btn-primary text-sm">
                Login to Zerodha
              </button>
            </div>
            <p className="text-xs text-gray-500 mt-2">
              Login is required once per trading day. Token is automatically reused.
            </p>
          </div>
        )}
      </div>

      {/* ── API Credentials ──────────────────── */}
      <div className="card space-y-5">
        <div className="flex items-center gap-2 pb-2 border-b border-surface-3/60">
          <Key className="w-5 h-5 text-brand-400" />
          <h3 className="font-semibold text-white">Kite API Credentials</h3>
        </div>

        {/* API Key */}
        <div className="space-y-2">
          <label className="block text-sm font-medium text-gray-300">API Key</label>
          <div className="relative">
            <input
              type={showKey ? 'text' : 'password'}
              value={cfg.kite_api_key}
              onChange={(e) => set('kite_api_key', e.target.value)}
              placeholder="Enter Kite API key"
              className="input-field w-full pr-12 mono tracking-wide"
            />
            <button
              type="button"
              onClick={() => setShowKey(!showKey)}
              className="absolute right-3 top-1/2 -translate-y-1/2 p-1 rounded text-gray-400 hover:text-white hover:bg-surface-3 transition-colors"
            >
              {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
        </div>

        {/* API Secret */}
        <div className="space-y-2">
          <label className="block text-sm font-medium text-gray-300">API Secret</label>
          <div className="relative">
            <input
              type={showSecret ? 'text' : 'password'}
              value={cfg.kite_api_secret}
              onChange={(e) => set('kite_api_secret', e.target.value)}
              placeholder="Enter Kite API secret"
              className="input-field w-full pr-12 mono tracking-wide"
            />
            <button
              type="button"
              onClick={() => setShowSecret(!showSecret)}
              className="absolute right-3 top-1/2 -translate-y-1/2 p-1 rounded text-gray-400 hover:text-white hover:bg-surface-3 transition-colors"
            >
              {showSecret ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
        </div>

        {/* Redirect URL (read-only + copy) */}
        <div className="space-y-2">
          <label className="block text-sm font-medium text-gray-300">Redirect URL</label>
          <div className="flex items-center gap-2">
            <input
              type="text"
              readOnly
              value={cfg?.kite_redirect_url || REDIRECT_URL}
              className="input-field flex-1 text-gray-400 cursor-default"
            />
            <button
              onClick={copyRedirect}
              className={`btn-secondary flex items-center gap-1.5 text-sm whitespace-nowrap transition-all ${
                copied ? 'border-green-500/40 text-green-400' : ''
              }`}
            >
              {copied ? <CheckCircle className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
              {copied ? 'Copied!' : 'Copy'}
            </button>
          </div>
          <div className="flex items-start gap-1.5 mt-1.5 p-2.5 rounded-lg bg-yellow-500/5 border border-yellow-500/15">
            <AlertTriangle className="w-3.5 h-3.5 text-yellow-400 mt-0.5 flex-shrink-0" />
            <p className="text-xs text-yellow-400/90 leading-relaxed">
              Copy this URL and paste it as the <strong>Redirect URL</strong> in your{' '}
              <a
                href="https://developers.kite.trade/apps"
                target="_blank"
                rel="noopener noreferrer"
                className="underline font-medium hover:text-yellow-300"
              >
                Zerodha Kite Developer Console
              </a>
            </p>
          </div>
        </div>
      </div>

      {/* ── Trading Controls ─────────────────── */}
      <div className="card space-y-5">
        <div className="flex items-center gap-2 pb-2 border-b border-surface-3/60">
          <Monitor className="w-5 h-5 text-brand-400" />
          <h3 className="font-semibold text-white">Trading Controls</h3>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
          {/* Trading Enabled */}
          <ToggleCard
            label="Trading Enabled"
            description="Master switch — controls whether any order can be placed"
            value={cfg.trading_enabled}
            onChange={(v) => set('trading_enabled', v)}
            activeColor="green"
          />
          {/* Paper Trade */}
          <ToggleCard
            label="Paper Trade"
            description="Simulates orders without hitting the exchange"
            value={cfg.paper_trade}
            onChange={(v) => set('paper_trade', v)}
            activeColor="yellow"
          />
        </div>

        {!cfg.paper_trade && cfg.trading_enabled && (
          <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/20 text-sm text-red-400 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 flex-shrink-0" />
            <span>
              <strong>LIVE MODE</strong> — Real orders will be placed on the exchange. Make sure
              your strategies are tested in paper mode first.
            </span>
          </div>
        )}
      </div>

      {/* ── Risk Limits ──────────────────────── */}
      <div className="card space-y-5">
        <div className="flex items-center gap-2 pb-2 border-b border-surface-3/60">
          <Shield className="w-5 h-5 text-brand-400" />
          <h3 className="font-semibold text-white">Risk Limits</h3>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
          <NumberField
            label="Max Loss / Day"
            prefix="₹"
            value={cfg.max_loss_per_day}
            onChange={(v) => set('max_loss_per_day', v)}
          />
          <NumberField
            label="Max Trades / Day"
            value={cfg.max_trades_per_day}
            onChange={(v) => set('max_trades_per_day', v)}
            integer
          />
          <NumberField
            label="Max Position Size"
            prefix="₹"
            value={cfg.max_position_size}
            onChange={(v) => set('max_position_size', v)}
          />
          <NumberField
            label="Max Single Order Value"
            prefix="₹"
            value={cfg.max_single_order_value}
            onChange={(v) => set('max_single_order_value', v)}
          />
        </div>
      </div>

      {/* ── Change Password ──────────────────── */}
      <ChangePasswordCard />

      {/* ── Active Strategies ────────────────── */}
      <div className="card space-y-5">
        <div className="flex items-center gap-2 pb-2 border-b border-surface-3/60">
          <Layers className="w-5 h-5 text-brand-400" />
          <h3 className="font-semibold text-white">Active Strategies</h3>
        </div>
        <p className="text-xs text-gray-500">Select which strategies the engine will run automatically.</p>
        <div className="space-y-2">
          {[
            { key: 'strategy1_gann_cv', label: 'Strategy 1 — Gann CV' },
            { key: 'strategy2_option_sell', label: 'Strategy 2 — Option Selling' },
            { key: 'strategy3_cv_vwap_ema_adx', label: 'Strategy 3 — CV + VWAP + EMA + ADX' },
          ].map(({ key, label }) => {
            const active = (cfg.active_strategies || '').split(',').map(s => s.trim()).filter(Boolean);
            const checked = active.includes(key);
            const toggle = () => {
              const next = checked
                ? active.filter(s => s !== key)
                : [...active, key];
              set('active_strategies', next.join(','));
            };
            return (
              <button
                key={key}
                type="button"
                onClick={toggle}
                className={`w-full flex items-center gap-3 p-3.5 rounded-lg border text-left transition-all ${
                  checked
                    ? 'border-brand-500/30 bg-brand-500/5'
                    : 'border-surface-3 bg-surface-2/60 hover:border-surface-4'
                }`}
              >
                <div className={`w-5 h-5 rounded flex items-center justify-center border transition-colors ${
                  checked ? 'bg-brand-600 border-brand-500' : 'border-gray-600 bg-surface-3'
                }`}>
                  {checked && (
                    <svg className="w-3 h-3 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                    </svg>
                  )}
                </div>
                <div>
                  <span className="text-sm font-medium text-white">{label}</span>
                  <p className="text-[10px] text-gray-500">{key}</p>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      <TelegramCard bot="a" title="Telegram — Bot A (universal)" subtitle="Research, OPEI, live strategies" />
      <TelegramCard bot="b" title="Telegram — Bot B" subtitle="Opt-in per strategy (e.g. 4th Candle)" />
      <StrategyTelegramCard />

      {/* Sticky Save bar (mobile-friendly) */}
      {hasDirty && (
        <div className="fixed bottom-0 left-0 right-0 z-50 p-4 bg-surface-1/95 backdrop-blur border-t border-surface-3 flex items-center justify-between sm:hidden">
          <span className="text-sm text-yellow-400">Unsaved changes</span>
          <button onClick={handleSave} disabled={saving} className="btn-primary text-sm flex items-center gap-1.5">
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            Save
          </button>
        </div>
      )}
    </div>
  );
}

/* ── Sub-components ─────────────────────────────── */

function TelegramCard({ bot = 'a', title = 'Telegram Notifications', subtitle = 'Used across the whole app' }) {
  const [tg, setTg] = useState({ enabled: false, bot_token: '', chat_id: '' });
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => { api.getTelegramSettings(bot).then((r) => { if (r.status === 'ok') setTg({ enabled: r.enabled, bot_token: r.bot_token || '', chat_id: r.chat_id || '' }); }).catch(() => {}); }, [bot]);
  const flash = (m) => { setMsg(m); setTimeout(() => setMsg(''), 2500); };
  const fail = (m) => { setErr(m); setTimeout(() => setErr(''), 5000); };
  const save = async () => { setBusy('save'); try { const r = await api.saveTelegramSettings(tg, bot); if (r.status === 'ok') flash('Saved'); } catch (e) { fail(e.message); } finally { setBusy(''); } };
  const test = async () => {
    setBusy('test');
    try {
      await api.saveTelegramSettings(tg, bot);   // persist enabled + creds first, so Test == real path
      const r = await api.testTelegramSettings({ bot_token: tg.bot_token, chat_id: tg.chat_id }, bot);
      if (r.ok) flash(tg.enabled ? 'Sent — notifications are ACTIVE ✅' : 'Sent — now tick "Enable" and Save to actually activate alerts');
      else fail(r.error || 'Failed');
    } catch (e) { fail(e.message); } finally { setBusy(''); }
  };
  const active = tg.enabled && tg.bot_token && tg.chat_id;
  const inp = 'w-full input-field';
  return (
    <div className="card space-y-4">
      <div className="flex items-center gap-2 pb-2 border-b border-surface-3/60">
        <Send className="w-5 h-5 text-brand-400" />
        <h3 className="font-semibold text-white">{title}</h3>
        <span className={`text-[10px] px-2 py-0.5 rounded-full border ${active ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30' : 'bg-amber-500/15 text-amber-400 border-amber-500/30'}`}>{active ? 'ACTIVE' : 'NOT ACTIVE'}</span>
        <span className="ml-auto text-[11px] text-gray-500">{subtitle}</span>
      </div>
      <p className="text-xs text-gray-500">Configure once here. Modules that use this bot send alerts through it.</p>
      {err && <div className="text-red-400 text-sm">{err}</div>}
      {msg && <div className="text-emerald-400 text-sm">{msg}</div>}
      <label className="flex items-center gap-2 text-sm text-gray-300 cursor-pointer">
        <input type="checkbox" checked={tg.enabled} onChange={(e) => setTg((t) => ({ ...t, enabled: e.target.checked }))} className="accent-brand-500" /> Enable Telegram notifications
      </label>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div><label className="block text-xs text-gray-400 mb-1">Bot Token</label><input value={tg.bot_token} onChange={(e) => setTg((t) => ({ ...t, bot_token: e.target.value }))} placeholder="123456:ABC-..." className={inp} /></div>
        <div><label className="block text-xs text-gray-400 mb-1">Chat ID</label><input value={tg.chat_id} onChange={(e) => setTg((t) => ({ ...t, chat_id: e.target.value }))} placeholder="-100..." className={inp} /></div>
      </div>
      <div className="flex items-center gap-2">
        <button onClick={test} disabled={busy} className="btn-secondary text-sm flex items-center gap-1.5">{busy === 'test' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />} Test Connection</button>
        <button onClick={save} disabled={busy} className="btn-primary text-sm flex items-center gap-1.5">{busy === 'save' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />} Save</button>
      </div>
      <p className="text-[11px] text-gray-600">Create a bot via @BotFather → copy the token. Get your Chat ID via @userinfobot (or the group's id).</p>
    </div>
  );
}

function StrategyTelegramCard() {
  const LABELS = {
    oi_autotrade: 'Auto Trade (OI Lab)',
    scalper: 'Scalper (OI Lab)',
    gap_score_orb: 'Gap + Score + ORB',
  };
  const ORDER = ['oi_autotrade', 'scalper', 'gap_score_orb'];
  const DEFAULT_ROW = { enabled: true, bot: 'b' };
  const [prefs, setPrefs] = useState({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  useEffect(() => {
    api.getStrategyTelegram().then((r) => {
      if (r.status === 'ok') {
        const out = {};
        ORDER.forEach((k) => { out[k] = { ...DEFAULT_ROW, ...(r.prefs?.[k] || {}) }; });
        setPrefs(out);
      }
    }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const flash = (m) => { setMsg(m); setTimeout(() => setMsg(''), 2500); };
  const fail = (m) => { setErr(m); setTimeout(() => setErr(''), 5000); };

  const update = (k, patch) => setPrefs((p) => ({ ...p, [k]: { ...(p[k] || DEFAULT_ROW), ...patch } }));

  const save = async () => {
    setBusy(true);
    try {
      const r = await api.saveStrategyTelegram(prefs);
      if (r.status === 'ok') {
        const out = {};
        ORDER.forEach((k) => { out[k] = { ...DEFAULT_ROW, ...(r.prefs?.[k] || {}) }; });
        setPrefs(out);
        flash('Saved');
      } else {
        fail('Save failed');
      }
    } catch (e) {
      fail(e.message || 'Save failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card space-y-4">
      <div className="flex items-center gap-2 pb-2 border-b border-surface-3/60">
        <Send className="w-5 h-5 text-brand-400" />
        <h3 className="font-semibold text-white">Strategy order alerts</h3>
        <span className="ml-auto text-[11px] text-gray-500">Which bot each strategy uses for order notifications</span>
      </div>
      <p className="text-xs text-gray-500">
        A Telegram message is sent when any of these strategies places a real order (paper trades
        are silent). Choose which bot each one uses. Default: Bot B. Saved choices persist in the
        app database — reloading this page will show your last save.
      </p>
      {err && <div className="text-red-400 text-sm">{err}</div>}
      {msg && <div className="text-emerald-400 text-sm">{msg}</div>}
      <div className="space-y-2">
        {ORDER.map((k) => {
          const row = prefs[k] || DEFAULT_ROW;
          return (
            <div key={k} className="flex items-center justify-between gap-3 px-3 py-2 rounded-md bg-surface-2/60 border border-surface-3">
              <div className="flex items-center gap-3">
                <label className="flex items-center gap-2 text-sm text-gray-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={!!row.enabled}
                    onChange={(e) => update(k, { enabled: e.target.checked })}
                    className="accent-brand-500"
                  />
                  <span>{LABELS[k]}</span>
                </label>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[11px] text-gray-500">Send via</span>
                <select
                  value={row.bot || 'b'}
                  onChange={(e) => update(k, { bot: e.target.value })}
                  disabled={!row.enabled}
                  className="input-field !py-1 !px-2 text-sm"
                >
                  <option value="a">Bot A</option>
                  <option value="b">Bot B</option>
                </select>
              </div>
            </div>
          );
        })}
      </div>
      <div className="flex items-center gap-2">
        <button onClick={save} disabled={busy} className="btn-primary text-sm flex items-center gap-1.5">
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />} Save
        </button>
      </div>
      <p className="text-[11px] text-gray-600">
        The selected bot must be configured and enabled in the matching card above — otherwise the
        order alert is a silent no-op. Order placement itself is never blocked by a Telegram
        failure.
      </p>
    </div>
  );
}

function ToggleCard({ label, description, value, onChange, activeColor = 'green' }) {
  const border = {
    green: value ? 'border-green-500/30' : 'border-surface-3',
    yellow: value ? 'border-yellow-500/30' : 'border-surface-3',
  };
  const bg = {
    green: value ? 'bg-green-500/5' : 'bg-surface-2/60',
    yellow: value ? 'bg-yellow-500/5' : 'bg-surface-2/60',
  };
  const pill = {
    green: value
      ? 'bg-green-500/20 text-green-400 border-green-500/30'
      : 'bg-surface-3 text-gray-500 border-surface-4',
    yellow: value
      ? 'bg-yellow-500/20 text-yellow-400 border-yellow-500/30'
      : 'bg-surface-3 text-gray-500 border-surface-4',
  };

  return (
    <button
      type="button"
      onClick={() => onChange(!value)}
      className={`group p-5 rounded-xl border text-left transition-all hover:shadow-md
        ${border[activeColor]} ${bg[activeColor]}`}
    >
      <div className="flex items-center justify-between mb-2">
        <span className="text-sm font-semibold text-white">{label}</span>
        <span className={`text-[11px] font-bold tracking-wider px-2.5 py-0.5 rounded-full border ${pill[activeColor]}`}>
          {value ? 'ON' : 'OFF'}
        </span>
      </div>
      <p className="text-xs text-gray-500 leading-relaxed">{description}</p>
    </button>
  );
}

function NumberField({ label, prefix, value, onChange, integer }) {
  const handleChange = (e) => {
    const raw = e.target.value;
    if (raw === '') { onChange(0); return; }
    const num = integer ? parseInt(raw, 10) : parseFloat(raw);
    if (!isNaN(num)) onChange(num);
  };

  return (
    <div className="space-y-2">
      <label className="block text-sm font-medium text-gray-300">{label}</label>
      <div className="relative">
        {prefix && (
          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm font-medium">
            {prefix}
          </span>
        )}
        <input
          type="number"
          value={value}
          onChange={handleChange}
          className={`input-field w-full mono ${prefix ? 'pl-8' : ''}`}
        />
      </div>
    </div>
  );
}
