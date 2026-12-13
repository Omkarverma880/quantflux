import React, { useEffect, useRef, useState } from 'react';
import { Palette, X, Moon, Sun, Sparkles, ChevronLeft, ChevronRight } from 'lucide-react';
import { useTheme, THEMES } from '../ThemeContext';

/**
 * ThemeRibbon — a fancy hanging-door theme switcher.
 *
 * Sits fixed on the right edge of the screen as a tasselled ribbon. Click (or press
 * the keyboard shortcut) to pull the door open and reveal the six theme swatches.
 * Click a swatch → the theme applies, the door swings shut. The ribbon is purely
 * additive — it mounts at the document level and never replaces or alters any
 * existing nav, the sidebar's dark/light toggle keeps working exactly as before.
 *
 * Nothing in the trading logic, the backend, the OI Lab, or any other feature is
 * touched by this component.
 */

const SWATCH = {
  dark:     { bg: 'linear-gradient(135deg,#0a0e17,#232f43)',    ring: '#3987e5' },
  midnight: { bg: 'linear-gradient(135deg,#0b071d,#463270)',    ring: '#9b7cff' },
  nord:     { bg: 'linear-gradient(135deg,#111720,#4c566a)',    ring: '#88c0d0' },
  mocha:    { bg: 'linear-gradient(135deg,#18110d,#644c3a)',    ring: '#d4a373' },
  light:    { bg: 'linear-gradient(135deg,#f3f4f6,#d1d5db)',    ring: '#2563eb' },
  solar:    { bg: 'linear-gradient(135deg,#fbf5e8,#d4c096)',    ring: '#b45309' },
};

export default function ThemeRibbon() {
  const { theme, setTheme, mode } = useTheme();
  const [open, setOpen] = useState(false);
  const pointerDown = useRef(null);
  const panelRef = useRef(null);

  // Close on Escape, close when clicking outside the open panel
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    const onClick = (e) => {
      if (panelRef.current && !panelRef.current.contains(e.target)) setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onClick);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('mousedown', onClick); };
  }, [open]);

  // Drag-to-open: click-and-drag the ribbon leftward to pull the door open.
  const onPointerDown = (e) => { pointerDown.current = { x: e.clientX, y: e.clientY }; };
  const onPointerUp = (e) => {
    const start = pointerDown.current; pointerDown.current = null;
    if (!start) return;
    const dx = start.x - e.clientX;        // positive dx = dragged leftward
    const dy = Math.abs(start.y - e.clientY);
    if (dx > 24 && dy < 40) setOpen(true); // deliberate pull
    else if (dx < 4 && dy < 4) setOpen((o) => !o); // ordinary click
  };

  const TassleRibbon = () => (
    <button
      type="button"
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      aria-label="Open theme ribbon"
      title="Pull to change theme"
      className="group fixed right-0 top-24 z-[60] flex flex-col items-center select-none focus:outline-none"
      style={{ touchAction: 'none' }}
    >
      {/* the ribbon panel (door) */}
      <div className="w-7 rounded-l-xl shadow-[0_8px_24px_rgba(0,0,0,0.35)]
                      border border-r-0 border-surface-3
                      bg-gradient-to-b from-brand-500/80 via-brand-600 to-brand-700
                      py-3 px-1 flex flex-col items-center gap-2
                      transition-transform duration-200 group-hover:-translate-x-1">
        <Palette className="w-4 h-4 text-white/95" />
        <span className="writing-vertical text-[9px] uppercase tracking-[0.25em] font-bold text-white/90"
              style={{ writingMode: 'vertical-rl', textOrientation: 'mixed' }}>
          THEME
        </span>
        <span className="text-[9px] text-white/70">{mode === 'dark' ? '🌙' : '☀'}</span>
      </div>
      {/* tassel */}
      <div className="flex flex-col items-center -mt-px">
        <div className="w-px h-3 bg-amber-500/80" />
        <div className="w-2.5 h-2.5 rounded-full bg-gradient-to-b from-amber-300 to-amber-600 shadow" />
      </div>
      <span className="text-[9px] text-gray-500 mt-1 opacity-0 group-hover:opacity-100 transition pr-1"
            style={{ writingMode: 'vertical-rl' }}>pull →</span>
    </button>
  );

  return (
    <>
      <TassleRibbon />

      {/* door open: swings out from the right, carrying the swatches */}
      <div
        ref={panelRef}
        className={`fixed right-0 top-16 z-[70] pointer-events-${open ? 'auto' : 'none'}`}
        style={{
          transform: open ? 'translateX(0)' : 'translateX(calc(100% + 24px))',
          transition: 'transform 420ms cubic-bezier(.22,1.2,.36,1)',
          transformOrigin: 'right center',
        }}
      >
        <div className="rounded-l-2xl shadow-[0_20px_50px_rgba(0,0,0,0.5)] overflow-hidden
                        border border-r-0 border-surface-3 bg-surface-1 w-[300px] max-w-[88vw]">
          {/* top bar — a ribbon valance */}
          <div className="flex items-center justify-between px-3 py-2
                          bg-gradient-to-r from-brand-700 to-brand-500 text-white">
            <div className="flex items-center gap-2 text-[12.5px] font-bold uppercase tracking-wider">
              <Sparkles className="w-3.5 h-3.5" />Theme Ribbon
            </div>
            <button onClick={() => setOpen(false)} className="p-1 hover:bg-white/10 rounded"
                    aria-label="Close ribbon">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          {/* body */}
          <div className="p-3 space-y-2">
            <div className="text-[10.5px] uppercase tracking-wider text-gray-500 font-semibold">
              Pick a palette
            </div>
            <div className="grid grid-cols-2 gap-2">
              {THEMES.map((t) => {
                const sw = SWATCH[t.id] || SWATCH.dark;
                const active = t.id === theme;
                return (
                  <button
                    key={t.id}
                    onClick={() => { setTheme(t.id); }}
                    title={t.hint}
                    className={`relative rounded-lg border px-2 pt-2 pb-2 text-left transition
                      ${active ? 'border-brand-400 ring-2 ring-brand-400/40' : 'border-surface-3 hover:border-brand-500/60'}`}
                  >
                    {/* swatch preview */}
                    <div className="h-10 w-full rounded-md mb-1.5 border border-black/20 shadow-inner"
                         style={{ background: sw.bg }} />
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
            <div className="pt-1 text-[10.5px] text-gray-500 border-t border-surface-3/60 mt-2">
              Themes change only visuals. All numbers, settings and functionality stay exactly the same.
            </div>
          </div>
        </div>
        {/* bottom tassel */}
        <div className="flex justify-end pr-5 mt-1">
          <div className="flex flex-col items-center">
            <div className="w-px h-4 bg-amber-500/80" />
            <div className="w-3 h-3 rounded-full bg-gradient-to-b from-amber-300 to-amber-600 shadow" />
          </div>
        </div>
      </div>
    </>
  );
}
