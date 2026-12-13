import React, { createContext, useContext, useState, useEffect } from 'react';

/**
 * Themes — six in total.
 *
 *   dark      (default)    classic deep slate
 *   light                  clean white
 *   midnight               deep indigo / purple dark
 *   nord                   nordic cool blue dark
 *   solar                  warm cream light with soft shadows
 *   mocha                  warm brown / sepia dark
 *
 * All themes write a single class on <html>: ``class="<theme>"`` plus a legacy
 * ``dark`` or ``light`` class for Tailwind's dark-mode selector and for every
 * component that already branches on 'light'. That is the compatibility bridge:
 * existing code that does ``theme === 'light'`` continues to work (treated as light
 * for the solar theme too); the extra class carries the specific palette.
 */

export const THEMES = [
  // classic dark palettes
  { id: 'dark',     label: 'Dark',      mode: 'dark',  hint: 'Classic deep slate' },
  { id: 'midnight', label: 'Midnight',  mode: 'dark',  hint: 'Deep indigo & purple' },
  { id: 'nord',     label: 'Nord',      mode: 'dark',  hint: 'Nordic cool blue' },
  { id: 'mocha',    label: 'Mocha',     mode: 'dark',  hint: 'Warm brown & sepia' },
  // punchy — warm saffron / gerua / royal gold palettes
  { id: 'bhagwa',   label: 'Bhagwa',    mode: 'dark',  hint: 'Saffron & deep orange' },
  { id: 'gerua',    label: 'Gerua',     mode: 'dark',  hint: 'Burnt ochre & amber' },
  { id: 'royal',    label: 'Royal Gold',mode: 'dark',  hint: 'Deep purple & gold' },
  { id: 'crimson',  label: 'Crimson',   mode: 'dark',  hint: 'Wine red & gold trim' },
  { id: 'emerald',  label: 'Emerald',   mode: 'dark',  hint: 'Jade green & gold' },
  // light
  { id: 'light',    label: 'Light',     mode: 'light', hint: 'Clean white' },
  { id: 'solar',    label: 'Solar',     mode: 'light', hint: 'Warm cream & amber' },
];

export const THEME_IDS = THEMES.map((t) => t.id);
const MODE_OF = Object.fromEntries(THEMES.map((t) => [t.id, t.mode]));

const ThemeContext = createContext();

const SAFE = (v) => (THEME_IDS.includes(v) ? v : (v === 'light' ? 'light' : 'dark'));

export function ThemeProvider({ children }) {
  const [theme, setThemeId] = useState(() => {
    try {
      return SAFE(localStorage.getItem('app-theme'));
    } catch {
      return 'dark';
    }
  });

  useEffect(() => {
    const root = document.documentElement;
    // keep the legacy dark/light class — every existing selector relies on it
    const mode = MODE_OF[theme] || 'dark';
    root.classList.toggle('dark', mode === 'dark');
    root.classList.toggle('light', mode === 'light');
    // write the exact theme id as a class for the new palettes
    THEME_IDS.forEach((id) => root.classList.toggle(`theme-${id}`, id === theme));
    root.dataset.theme = theme;
    try { localStorage.setItem('app-theme', theme); } catch { /* ignore */ }
  }, [theme]);

  // ``toggle`` — existing callers use this for the dark/light sidebar button and
  // for Ctrl+K and anywhere else. We keep the exact same two-mode behaviour:
  // dark-ish → light, any light → dark. Specific theme choice is via ``setTheme``.
  const toggle = () => setThemeId((t) => (MODE_OF[t] === 'light' ? 'dark' : 'light'));
  const setTheme = (id) => setThemeId(SAFE(id));

  return (
    <ThemeContext.Provider value={{ theme, toggle, setTheme, themes: THEMES, mode: MODE_OF[theme] || 'dark' }}>
      {children}
    </ThemeContext.Provider>
  );
}

export const useTheme = () => useContext(ThemeContext);
