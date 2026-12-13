import React, { useEffect, useRef, useState } from 'react';
import { Palette, X, Moon, Sun, Sparkles, Check } from 'lucide-react';
import { useTheme, THEMES } from '../ThemeContext';

/**
 * ThemePicker — replaces the sidebar's Dark Mode button in place.
 *
 * Click the button → a professional popover opens anchored above the button,
 * showing all theme swatches. One control, one place, no competing ribbons.
 * The old ``toggle()`` dark/light behaviour is preserved on Alt-click so users
 * who liked the single-tap flip still have it.
 *
 * Fully additive — no backend, no routes, no data touched.
 */

const SWATCH = {
  dark:     { bg: 'linear-gradient(135deg,#0a0e17,#232f43)',    ring: '#3987e5' },
  midnight: { bg: 'linear-gradient(135deg,#0b071d,#463270)',    ring: '#9b7cff' },
  nord:     { bg: 'linear-gradient(135deg,#111720,#4c566a)',    ring: '#88c0d0' },
  mocha:    { bg: 'linear-gradient(135deg,#18110d,#644c3a)',    ring: '#d4a373' },
  bhagwa:   { bg: 'linear-gradient(135deg,#1f1004,#ff7a1a 65%,#ffb84d)', ring: '#ff9332' },
  gerua:    { bg: 'linear-gradient(135deg,#1a0906,#c0492b 55%,#e07a40)', ring: '#d85a2a' },
  royal:    { bg: 'linear-gradient(135deg,#0f0a1f,#3f2676 55%,#d4af37)', ring: '#f2c94c' },
  crimson:  { bg: 'linear-gradient(135deg,#140405,#7a0b1a 55%,#d4af37)', ring: '#e11d48' },
  emerald:  { bg: 'linear-gradient(135deg,#031611,#0d6a4f 55%,#d4af37)', ring: '#2dd4a0' },
  light:    { bg: 'linear-gradient(135deg,#f3f4f6,#d1d5db)',    ring: '#2563eb' },
  solar:    { bg: 'linear-gradient(135deg,#fbf5e8,#d4c096)',    ring: '#b45309' },
};

export default function ThemePicker({ collapsed = false }) {
  const { theme, setTheme, toggle, mode, themes } = useTheme();
  const [open, setOpen] = useState(false);
  const btnRef = useRef(null);
  const popRef = useRef(null);
  const current = themes.find((t) => t.id === theme) || themes[0];

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    const onClick = (e) => {
      if (popRef.current && !popRef.current.contains(e.target)
          && btnRef.current && !btnRef.current.contains(e.target)) setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onClick);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('mousedown', onClick); };
  }, [open]);

  const onButtonClick = (e) => {
    if (e.altKey) { toggle(); return; }     // Alt-click = old single-tap flip
    setOpen((o) => !o);
  };

  return (
    <div className="relative">
      <button
        ref={btnRef}
        onClick={onButtonClick}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={`Theme · ${current.label}  (Alt+click to toggle dark/light)`}
        className={`w-full flex items-center ${collapsed ? 'justify-center' : 'gap-2.5 px-3'} py-2 rounded-lg
          text-gray-500 hover:text-white hover:bg-surface-3 transition-colors group`}
      >
        <span className="relative shrink-0">
          {mode === 'light' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          <span className="absolute -right-1 -bottom-1 w-2 h-2 rounded-full ring-1 ring-surface-1"
                style={{ background: SWATCH[theme]?.ring || '#3987e5' }} />
        </span>
        {!collapsed && (
          <>
            <span className="text-xs font-medium truncate flex-1 text-left">
              Theme · <span className="text-gray-300">{current.label}</span>
            </span>
            <Palette className="w-3.5 h-3.5 text-gray-500 group-hover:text-brand-400" />
          </>
        )}
      </button>

      {open && (
        <div
          ref={popRef}
          role="dialog"
          aria-label="Theme picker"
          className="absolute z-[80] left-full ml-2 bottom-0 w-[320px] max-w-[88vw]
                     rounded-xl shadow-[0_20px_50px_rgba(0,0,0,0.55)]
                     border border-surface-3 bg-surface-1 overflow-hidden
                     animate-[themePop_180ms_cubic-bezier(.22,1.2,.36,1)]"
          style={{ transformOrigin: 'bottom left' }}
        >
          <div className="flex items-center justify-between px-3 py-2
                          bg-gradient-to-r from-brand-700 to-brand-500 text-white">
            <div className="flex items-center gap-2 text-[12.5px] font-bold uppercase tracking-wider">
              <Sparkles className="w-3.5 h-3.5" />Pick a Theme
            </div>
            <button onClick={() => setOpen(false)} className="p-1 hover:bg-white/10 rounded"
                    aria-label="Close">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="p-3 space-y-3 max-h-[70vh] overflow-y-auto">
            <ThemeGroup title="DARK" tint="text-brand-300"
              items={themes.filter((t) => t.mode === 'dark' && !['bhagwa','gerua','royal','crimson','emerald'].includes(t.id))}
              theme={theme} setTheme={setTheme} setOpen={setOpen} />
            <ThemeGroup title="PUNCHY" tint="text-amber-300"
              items={themes.filter((t) => ['bhagwa','gerua','royal','crimson','emerald'].includes(t.id))}
              theme={theme} setTheme={setTheme} setOpen={setOpen} />
            <ThemeGroup title="LIGHT" tint="text-emerald-300"
              items={themes.filter((t) => t.mode === 'light')}
              theme={theme} setTheme={setTheme} setOpen={setOpen} />
            <div className="pt-2 text-[10.5px] text-gray-500 border-t border-surface-3/60">
              Themes change only visuals. All numbers, settings and functionality stay exactly the same. Alt-click the button for the classic dark/light toggle.
            </div>
          </div>
        </div>
      )}

      <style>{`
        @keyframes themePop {
          from { opacity: 0; transform: translateY(6px) scale(.96); }
          to   { opacity: 1; transform: translateY(0)  scale(1); }
        }
      `}</style>
    </div>
  );
}

function ThemeGroup({ title, tint, items, theme, setTheme, setOpen }) {
  if (!items.length) return null;
  return (
    <div>
      <div className={`text-[10px] uppercase tracking-[0.18em] font-bold mb-1.5 ${tint}`}>{title}</div>
      <div className="grid grid-cols-2 gap-2">
        {items.map((t) => {
          const sw = SWATCH[t.id] || SWATCH.dark;
          const active = t.id === theme;
          return (
            <button
              key={t.id}
              onClick={() => { setTheme(t.id); setOpen(false); }}
              title={t.hint}
              className={`relative rounded-lg border px-2 pt-2 pb-2 text-left transition
                ${active ? 'border-brand-400 ring-2 ring-brand-400/40 shadow-md'
                         : 'border-surface-3 hover:border-brand-500/60 hover:shadow'}`}
            >
              <div className="h-10 w-full rounded-md mb-1.5 border border-black/20 shadow-inner relative"
                   style={{ background: sw.bg }}>
                {active && (
                  <span className="absolute inset-0 flex items-center justify-center">
                    <Check className="w-5 h-5 text-white drop-shadow-[0_0_6px_rgba(0,0,0,0.9)]" />
                  </span>
                )}
              </div>
              <div className="flex items-center justify-between gap-1">
                <span className="text-[12px] font-semibold text-gray-100 truncate">{t.label}</span>
                {t.mode === 'dark'
                  ? <Moon className="w-3 h-3 text-gray-400 shrink-0" />
                  : <Sun className="w-3 h-3 text-gray-400 shrink-0" />}
              </div>
              <div className="text-[10px] text-gray-500 leading-tight mt-0.5 truncate">{t.hint}</div>
              {active && (
                <span className="absolute -top-1.5 -right-1.5 bg-brand-500 text-white
                                 text-[9px] px-1.5 py-0.5 rounded-full font-bold tracking-wider shadow">
                  ACTIVE
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
