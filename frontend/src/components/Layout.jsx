import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { api } from '../api';
import { useTheme } from '../ThemeContext';
import { useAuth } from '../AuthContext';
import { ErrorBoundary } from './ErrorBoundary';
import { LogoIcon, LogoFull } from './QuantFluxLogo';
import MadhavChatbot from './MadhavChatbot';
import ThemePicker from './ThemeRibbon';
import {
  LayoutDashboard,
  TrendingUp,
  ClipboardList,
  Settings,
  LogIn,
  LogOut,
  Activity,
  Radio,
  ChevronLeft,
  Menu,
  BarChart3,
  History,
  Sun,
  Moon,
  X,
  Power,
  UserCircle,
  Briefcase,
  FlaskConical,
  ChevronDown,
  Gauge,
  Wallet,
  DatabaseZap,
} from 'lucide-react';

const NAV = [
  { to: '/', icon: LayoutDashboard, label: 'Dashboard' },
  { to: '/research/market-dashboard', icon: Gauge, label: 'Market Dashboard' },
  { to: '/data-ingestion', icon: DatabaseZap, label: 'Data Ingestion Lab' },
  { to: '/strategy1', icon: BarChart3, label: 'Cum. Volume' },
  { to: '/strategies', icon: TrendingUp, label: 'Strategies' },
  {
    label: 'Research', icon: FlaskConical,
    children: [
      { to: '/research/vwap-pvwap', label: '1. VWAP vs Prev VWAP' },
      { to: '/research/option-chain', label: '2. Option Chain Data' },
      { to: '/research/hl-vwap', label: '3. HL + VWAP Lab' },
      { to: '/research/sentiment', label: '4. Sentiment Analyzer' },
      { to: '/research/nifty-sentiment', label: '5. NIFTY Sentiment' },
      { to: '/research/nifty-signal-generator', label: '6. Nifty Signal Generator' },
      { to: '/research/pmvwap-straddle', label: '7. Prev-Month VWAP Straddle' },
      { to: '/research/pmvwap-equity', label: '8. Prev-Month VWAP Equity' },
      { to: '/research/opei', label: '9. Option Premium Entry (OPEI)' },
      { to: '/research/qmie', label: '10. Quantum Market Intelligence (QMIE)' },
      { to: '/research/data-downloader', label: '11. Data Downloader' },
      { to: '/research/demand-supply', label: '12. Demand Supply Scanner' },
      { to: '/research/qmre', label: '13. Momentum & Replay Engine' },
      { to: '/research/market-hub', label: '14. Market Intelligence Hub' },
    ],
  },
  {
    label: 'Equity Strategies', icon: Wallet,
    children: [
      { to: '/equity-strategy/my-workspace', label: '★ My Equity Workspace' },
      { to: '/equity-strategy/hunter', label: '★ Hunter' },
      { to: '/equity-strategy/wyckoff', label: '★ Wyckoff Method' },
      { to: '/equity-strategies/fii-dii-equity-activity-watcher', label: '★ FII_DII_Equity Activity Watcher' },
      { to: '/equity-strategy/pmvwap-holding', label: '1. Prev-Month VWAP Holding' },
      { to: '/equity-strategy/fourth-candle', label: '2. 4th Candle Strategy' },
      { to: '/equity-strategy/fourth-candle-cash', label: '3. 4th Candle (Cash Equity)' },
      { to: '/equity-strategy/hammer-breakout', label: '4. Hammer at 3/6-Month Low' },
    ],
  },
  {
    label: 'Index Strategies', icon: Activity,
    children: [
      { to: '/index-strategy/vwap-options', label: '1. VWAP Options Engine' },
      { to: '/index-strategy/open-reversion', label: '2. NIFTY Open ±50 Reversion' },
      { to: '/index-strategy/straddle', label: '3. Index Straddle Engine' },
      { to: '/index-strategy/options-lab', label: '4. Options Lab (real premiums)' },
      { to: '/index-strategy/oi-lab', label: '5. OI Lab (option X-ray)' },
      { to: '/index-strategy/anchored-vwap', label: '6. Anchored VWAP (Yesterday 1PM)' },
      { to: '/index-strategy/cas-game', label: '7. CAS Game Play' },
      { to: '/index-strategy/range-lab', label: '8. 5 & 60 Range' },
      { to: '/index-strategy/price-action', label: '9. Price Action Signals' },
      { to: '/index-strategy/calendar-ratio', label: '10. Calendar Ratio Spread' },
      { to: '/index-strategy/ema-breakout', label: '11. 20 EMA Breakout' },
      { to: '/index-strategy/gap-score-orb', label: '12. Gap + Score + ORB' },
    ],
  },
  { to: '/portfolio', icon: Briefcase, label: 'Portfolio' },
  { to: '/orders', icon: ClipboardList, label: 'Orders' },
  { to: '/manual-trading', icon: Activity, label: 'Manual Trading' },
  { to: '/settings', icon: Settings, label: 'Settings' },
  { to: '/history', icon: History, label: 'Trade History' },
];

/* ─────────────────────────────────────────────────────────────────────── */
/*  Pro-polish helpers for the sidebar — tooltip + nav styling primitives    */
/* ─────────────────────────────────────────────────────────────────────── */

/** CollapsedTip — floating pill rendered in a portal, anchored to the right
 *  of the wrapped element. Shows only when `enabled` (i.e. sidebar collapsed).
 *  Uses fixed positioning + document.body portal so the sidebar's overflow
 *  cannot clip it. Has a small arrow pointer back to the icon. */
function CollapsedTip({ label, enabled, children }) {
  const [pos, setPos] = useState(null);
  const ref = useRef(null);
  const show = () => {
    if (!enabled) return;
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    setPos({ left: r.right + 10, top: r.top + r.height / 2 });
  };
  const hide = () => setPos(null);
  // Re-hide if the user scrolls or resizes mid-hover
  useEffect(() => {
    if (!pos) return undefined;
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    return () => { window.removeEventListener('scroll', hide, true); window.removeEventListener('resize', hide); };
  }, [pos]);
  return (
    <>
      <div ref={ref} onMouseEnter={show} onMouseLeave={hide} onFocus={show} onBlur={hide}>
        {children}
      </div>
      {pos && enabled && createPortal(
        <div className="fixed z-[100] pointer-events-none" style={{ left: pos.left, top: pos.top }}>
          <div className="relative -translate-y-1/2 rounded-md border border-surface-3
                          bg-surface-1 px-3 py-1.5 text-[12px] font-semibold text-white
                          shadow-[0_10px_30px_rgba(0,0,0,0.5)] whitespace-nowrap">
            {label}
            <span className="absolute -left-[5px] top-1/2 -translate-y-1/2 w-2 h-2 rotate-45
                             bg-surface-1 border-l border-b border-surface-3" />
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

/** SectionLabel — tiny uppercase group header shown in the expanded sidebar
 *  to separate NAV zones. Produces zero UI when collapsed. */
function SectionLabel({ children, collapsed }) {
  if (collapsed) {
    return <div className="mx-3 my-2 h-px bg-surface-3/60" aria-hidden="true" />;
  }
  return (
    <div className="px-3 pt-4 pb-1.5 text-[9.5px] font-bold uppercase tracking-[0.2em] text-gray-500 select-none">
      {children}
    </div>
  );
}

/** Icon chip — small rounded container around nav icons for a tactile pro feel.
 *  Fills with brand tint when active, surface-3 when hovered, subtle when idle. */
function IconChip({ children, active }) {
  return (
    <span className={`inline-flex items-center justify-center w-7 h-7 rounded-md shrink-0 transition-all duration-150 ${
      active
        ? 'bg-brand-500/20 text-brand-300 ring-1 ring-brand-400/30 shadow-[0_0_14px_rgba(59,130,246,0.25)]'
        : 'bg-transparent text-gray-400 group-hover:bg-surface-3 group-hover:text-white'
    }`}>
      {children}
    </span>
  );
}

export default function Layout() {
  const [auth, setAuth] = useState({ authenticated: false, profile: null });
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [openGroups, setOpenGroups] = useState({});
  const location = useLocation();
  const navigate = useNavigate();
  const { theme, toggle: toggleTheme } = useTheme();
  const { logout: appLogout, user } = useAuth();

  // Close mobile sidebar on route change
  useEffect(() => {
    setMobileOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    api.getAuthStatus().then(setAuth).catch(() => {});
  }, [location.pathname]);

  // Auto-refresh auth when Zerodha login popup completes
  useEffect(() => {
    const onMessage = (e) => {
      if (e.data?.type === 'zerodha_login_success') {
        api.getAuthStatus().then(setAuth).catch(() => {});
        // Notify all pages to re-fetch data
        window.dispatchEvent(new Event('zerodha_connected'));
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  const handleLogin = async () => {
    try {
      const { login_url } = await api.getLoginUrl();
      // Reuse the same popup window — prevents multiple login tabs
      window.open(login_url, 'zerodha_login', 'width=600,height=700');
    } catch (e) {
      const msg = e?.response?.data?.error || e?.message || '';
      if (msg.toLowerCase().includes('credentials not configured') || msg.toLowerCase().includes('api key')) {
        alert('Please configure your Zerodha API Key and Secret in Settings first.');
        navigate('/settings');
      } else {
        console.error(e);
        alert('Failed to get Zerodha login URL. Check console for details.');
      }
    }
  };

  const handleLogout = async () => {
    await api.logout();
    setAuth({ authenticated: false, profile: null });
    window.dispatchEvent(new Event('zerodha_disconnected'));
  };

  return (
    <div className="flex h-screen overflow-hidden">
      {/* Mobile overlay */}
      {mobileOpen && (
        <div
          className="fixed inset-0 bg-black/60 z-40 lg:hidden"
          onClick={() => setMobileOpen(false)}
        />
      )}

      {/* Mobile top bar */}
      <div className="fixed top-0 left-0 right-0 h-14 bg-surface-1 border-b border-surface-3 flex items-center px-4 z-30 lg:hidden">
        <button onClick={() => setMobileOpen(true)} className="text-gray-400 hover:text-white">
          <Menu className="w-5 h-5" />
        </button>
        <div className="flex items-center gap-2.5 ml-3">
          <LogoIcon size={28} />
          <span className="text-sm font-bold bg-gradient-to-r from-brand-400 to-brand-600 bg-clip-text text-transparent">
            QuantFlux
          </span>
        </div>
      </div>

      {/* Sidebar */}
      <aside
        className={`
          fixed lg:relative z-50
          ${mobileOpen ? 'translate-x-0' : '-translate-x-full'} lg:translate-x-0
          ${collapsed ? 'w-[68px]' : 'w-60'}
          flex flex-col bg-surface-1 border-r border-surface-3 transition-all duration-300 shrink-0
          h-full
        `}
      >
        {/* Logo — when collapsed, still shows an identifiable QF brand mark */}
        <div className="flex items-center h-16 border-b border-surface-3 px-3 overflow-hidden">
          {collapsed ? (
            <div className="mx-auto flex flex-col items-center leading-none"
                 title="QuantFlux">
              <LogoIcon size={30} className="drop-shadow-[0_0_8px_rgba(59,130,246,0.55)]" />
              <div className="text-[9px] font-black tracking-[0.2em] mt-0.5
                              bg-gradient-to-r from-brand-400 to-brand-600 bg-clip-text text-transparent">
                QF
              </div>
            </div>
          ) : (
            <>
              <LogoFull height={30} className="shrink-0" />
              {/* Mobile close button */}
              <button
                onClick={() => setMobileOpen(false)}
                className="ml-auto text-gray-400 hover:text-white lg:hidden"
              >
                <X className="w-5 h-5" />
              </button>
            </>
          )}
        </div>

        {/* Nav Links — pro polish: left accent bar on active, icon chips,
            custom floating tooltips when collapsed, soft section dividers. */}
        <nav className="flex-1 py-3 px-2 space-y-0.5 overflow-y-auto qf-sidebar-scroll">
          {NAV.map((item, idx) => {
            const Icon = item.icon;
            // insert a subtle section label before the first group (Research)
            // and before the "Portfolio" tail — purely visual, zero data change.
            const sectionBefore =
              item.label === 'Research'   ? 'Research & Strategies' :
              item.label === 'Portfolio'  ? 'Account' : null;

            // Nested group (e.g. Research)
            if (item.children) {
              const groupActive = item.children.some((c) => location.pathname.startsWith(c.to));
              const open = openGroups[item.label] ?? groupActive;
              return (
                <React.Fragment key={item.label}>
                  {sectionBefore && <SectionLabel collapsed={collapsed}>{sectionBefore}</SectionLabel>}
                  <CollapsedTip label={item.label} enabled={collapsed}>
                    <button
                      onClick={() => setOpenGroups((g) => ({ ...g, [item.label]: !open }))}
                      aria-label={item.label}
                      className={`group relative w-full flex items-center ${collapsed ? 'justify-center' : 'gap-2.5'}
                                  px-2.5 py-2 rounded-lg transition-all duration-150
                                  ${groupActive
                                    ? 'text-white bg-brand-500/10'
                                    : 'text-gray-400 hover:text-white hover:bg-surface-2'}`}
                    >
                      {groupActive && (
                        <span aria-hidden="true"
                          className="absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-r-full
                                     bg-gradient-to-b from-brand-400 to-brand-600 shadow-[0_0_8px_rgba(59,130,246,0.6)]" />
                      )}
                      <IconChip active={groupActive}>
                        <Icon className="w-4 h-4" />
                      </IconChip>
                      {!collapsed && (
                        <>
                          <span className="font-semibold text-[13px] flex-1 text-left">{item.label}</span>
                          <ChevronDown className={`w-3.5 h-3.5 text-gray-500 transition-transform ${open ? '' : '-rotate-90'}`} />
                        </>
                      )}
                    </button>
                  </CollapsedTip>
                  {!collapsed && open && (
                    <div className="mt-0.5 mb-1 ml-5 pl-3 border-l border-surface-3/70 space-y-0.5">
                      {item.children.map((c) => (
                        <NavLink
                          key={c.to}
                          to={c.to}
                          className={({ isActive }) =>
                            `relative block pl-3 pr-2 py-1.5 rounded-md text-[12.5px] transition-all duration-150 ${
                              isActive
                                ? 'text-brand-300 bg-brand-500/8 font-semibold'
                                : 'text-gray-400 hover:text-white hover:bg-surface-2'
                            }`
                          }
                        >
                          {({ isActive }) => (
                            <>
                              {isActive && (
                                <span aria-hidden="true"
                                  className="absolute -left-[13px] top-1/2 -translate-y-1/2 w-1.5 h-1.5 rounded-full
                                             bg-brand-400 shadow-[0_0_8px_rgba(59,130,246,0.7)]" />
                              )}
                              {c.label}
                            </>
                          )}
                        </NavLink>
                      ))}
                    </div>
                  )}
                </React.Fragment>
              );
            }
            // Standard link
            return (
              <React.Fragment key={item.to}>
                {sectionBefore && <SectionLabel collapsed={collapsed}>{sectionBefore}</SectionLabel>}
                <CollapsedTip label={item.label} enabled={collapsed}>
                  <NavLink
                    to={item.to}
                    end={item.to === '/'}
                    aria-label={item.label}
                    className={({ isActive }) =>
                      `group relative flex items-center ${collapsed ? 'justify-center' : 'gap-2.5'}
                        px-2.5 py-2 rounded-lg transition-all duration-150
                        ${isActive
                          ? 'text-white bg-brand-500/10'
                          : 'text-gray-400 hover:text-white hover:bg-surface-2'}`
                    }
                  >
                    {({ isActive }) => (
                      <>
                        {isActive && (
                          <span aria-hidden="true"
                            className="absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-r-full
                                       bg-gradient-to-b from-brand-400 to-brand-600
                                       shadow-[0_0_8px_rgba(59,130,246,0.6)]" />
                        )}
                        <IconChip active={isActive}>
                          <Icon className="w-4 h-4" />
                        </IconChip>
                        {!collapsed && (
                          <span className={`font-semibold text-[13px] ${isActive ? 'text-white' : ''}`}>
                            {item.label}
                          </span>
                        )}
                      </>
                    )}
                  </NavLink>
                </CollapsedTip>
              </React.Fragment>
            );
          })}
        </nav>

        {/* Auth + Collapse */}
        <div className="p-3 border-t border-surface-3 space-y-2">
          {auth.authenticated ? (
            <CollapsedTip label={`Zerodha · ${auth.profile?.name || 'Connected'}`} enabled={collapsed}>
            <div
              className={`flex items-center ${collapsed ? 'justify-center' : 'gap-3 px-2'}`}
            >
              <div className="w-8 h-8 rounded-full bg-green-500/20 flex items-center justify-center shrink-0
                              ring-1 ring-green-500/30 shadow-[0_0_10px_rgba(16,185,129,0.25)]">
                <Radio className="w-4 h-4 text-green-400" />
              </div>
              {!collapsed && (
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-medium text-white truncate">
                    {auth.profile?.name || 'Connected'}
                  </p>
                  <p className="text-[10px] text-gray-500">{auth.profile?.user_id}</p>
                </div>
              )}
              {!collapsed && (
                <button onClick={handleLogout} className="text-gray-500 hover:text-red-400" title="Logout">
                  <LogOut className="w-4 h-4" />
                </button>
              )}
            </div>
            </CollapsedTip>
          ) : (
            <CollapsedTip label="Login to Zerodha" enabled={collapsed}>
              <button
                onClick={handleLogin}
                aria-label="Login to Zerodha"
                className="flex items-center gap-2 w-full px-3 py-2 rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-sm font-medium transition-colors justify-center shadow-[0_6px_16px_-4px_rgba(37,99,235,0.6)]"
              >
                <LogIn className="w-4 h-4" />
                {!collapsed && 'Login to Zerodha'}
              </button>
            </CollapsedTip>
          )}

          <CollapsedTip label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} enabled={collapsed}>
            <button
              onClick={() => setCollapsed(!collapsed)}
              aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              className="w-full flex items-center justify-center py-1.5 rounded-md text-gray-500 hover:text-white hover:bg-surface-2 transition-colors"
            >
              {collapsed ? <Menu className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
            </button>
          </CollapsedTip>
        </div>

        {/* Theme toggle + User info (bottom of sidebar) */}
        <div className="px-3 pb-3 space-y-1">
          {/* Logged-in user identity */}
          {user && (
            <CollapsedTip label={`${user.full_name || user.username}${user.email ? ` · ${user.email}` : ''}`} enabled={collapsed}>
              <div className={`flex items-center ${collapsed ? 'justify-center' : 'gap-2.5 px-2.5'} py-2 rounded-lg
                               bg-gradient-to-br from-surface-2 to-surface-1 border border-surface-3 mb-2
                               shadow-[0_2px_6px_rgba(0,0,0,0.25)]`}>
                <div className="w-8 h-8 rounded-full bg-gradient-to-br from-brand-500 to-brand-700 flex items-center justify-center shrink-0
                                ring-2 ring-brand-500/20 shadow-[0_4px_12px_-2px_rgba(59,130,246,0.5)]">
                  <span className="text-[13px] font-black text-white leading-none">
                    {(user.full_name || user.username || '?').trim().charAt(0).toUpperCase()}
                  </span>
                </div>
                {!collapsed && (
                  <div className="flex-1 min-w-0">
                    <p className="text-[12.5px] font-bold text-white truncate leading-tight">
                      {user.full_name || user.username}
                    </p>
                    <p className="text-[10px] text-gray-500 truncate leading-tight mt-0.5">{user.email || user.username}</p>
                  </div>
                )}
              </div>
            </CollapsedTip>
          )}
          {/* Replaces the old Dark Mode button in place — opens a pro theme picker
              popover with all palettes. Alt-click still flips dark/light fast. */}
          <ThemePicker collapsed={collapsed} />
          <CollapsedTip label="Sign out" enabled={collapsed}>
            <button
              onClick={appLogout}
              aria-label="Sign out"
              className={`w-full flex items-center ${collapsed ? 'justify-center' : 'gap-2.5 px-3'} py-2 rounded-lg
                text-gray-500 hover:text-red-300 hover:bg-red-500/10 transition-colors`}
            >
              <Power className="w-4 h-4" />
              {!collapsed && <span className="text-xs font-semibold">Sign Out</span>}
            </button>
          </CollapsedTip>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 overflow-auto pt-14 lg:pt-0">
        <ErrorBoundary>
          <Outlet />
        </ErrorBoundary>
      </main>

      {/* Floating Madhav chatbot — visible on every authenticated page */}
      <MadhavChatbot />
    </div>
  );
}
