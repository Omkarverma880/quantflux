import React, { useState, useEffect } from 'react';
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
      { to: '/index-strategy/flux-lab', label: '6. Flux Strategy Test Lab' },
      { to: '/index-strategy/cas-game', label: '7. CAS Game Play' },
      { to: '/index-strategy/range-lab', label: '8. 5 & 60 Range' },
      { to: '/index-strategy/price-action', label: '9. Price Action Signals' },
      { to: '/index-strategy/calendar-ratio', label: '10. Calendar Ratio Spread' },
      { to: '/index-strategy/ema-breakout', label: '11. 20 EMA Breakout' },
    ],
  },
  { to: '/portfolio', icon: Briefcase, label: 'Portfolio' },
  { to: '/orders', icon: ClipboardList, label: 'Orders' },
  { to: '/manual-trading', icon: Activity, label: 'Manual Trading' },
  { to: '/settings', icon: Settings, label: 'Settings' },
  { to: '/history', icon: History, label: 'Trade History' },
];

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

        {/* Nav Links */}
        <nav className="flex-1 py-4 px-2 space-y-1 overflow-y-auto">
          {NAV.map((item) => {
            const Icon = item.icon;
            // Nested group (e.g. Research)
            if (item.children) {
              const groupActive = item.children.some((c) => location.pathname.startsWith(c.to));
              const open = openGroups[item.label] ?? groupActive;
              return (
                <div key={item.label}>
                  <button
                    onClick={() => setOpenGroups((g) => ({ ...g, [item.label]: !open }))}
                    title={collapsed ? item.label : undefined}
                    aria-label={item.label}
                    className={`w-full flex items-center gap-3 ${collapsed ? 'justify-center' : ''} px-3 py-2.5 rounded-lg transition-all duration-150 ${
                      groupActive
                        ? 'text-brand-400'
                        : 'text-gray-400 hover:text-white hover:bg-surface-3'
                    }`}
                  >
                    <Icon className="w-5 h-5 shrink-0" />
                    {!collapsed && (
                      <>
                        <span className="font-medium text-sm flex-1 text-left">{item.label}</span>
                        <ChevronDown className={`w-4 h-4 transition-transform ${open ? '' : '-rotate-90'}`} />
                      </>
                    )}
                  </button>
                  {!collapsed && open && (
                    <div className="mt-1 ml-3 pl-3 border-l border-surface-3 space-y-1">
                      {item.children.map((c) => (
                        <NavLink
                          key={c.to}
                          to={c.to}
                          className={({ isActive }) =>
                            `block px-3 py-2 rounded-lg text-sm transition-all duration-150 ${
                              isActive
                                ? 'bg-brand-600/15 text-brand-400 border border-brand-500/20'
                                : 'text-gray-400 hover:text-white hover:bg-surface-3 border border-transparent'
                            }`
                          }
                        >
                          {c.label}
                        </NavLink>
                      ))}
                    </div>
                  )}
                </div>
              );
            }
            // Standard link
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === '/'}
                title={collapsed ? item.label : undefined}
                aria-label={item.label}
                className={({ isActive }) =>
                  `flex items-center gap-3 ${collapsed ? 'justify-center' : ''} px-3 py-2.5 rounded-lg transition-all duration-150 group ${
                    isActive
                      ? 'bg-brand-600/15 text-brand-400 border border-brand-500/20'
                      : 'text-gray-400 hover:text-white hover:bg-surface-3 border border-transparent'
                  }`
                }
              >
                <Icon className="w-5 h-5 shrink-0" />
                {!collapsed && <span className="font-medium text-sm">{item.label}</span>}
              </NavLink>
            );
          })}
        </nav>

        {/* Auth + Collapse */}
        <div className="p-3 border-t border-surface-3 space-y-2">
          {auth.authenticated ? (
            <div
              className={`flex items-center ${collapsed ? 'justify-center' : 'gap-3 px-2'}`}
              title={collapsed ? `Zerodha · ${auth.profile?.name || 'Connected'}` : undefined}
            >
              <div className="w-8 h-8 rounded-full bg-green-500/20 flex items-center justify-center shrink-0">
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
          ) : (
            <button
              onClick={handleLogin}
              title={collapsed ? 'Login to Zerodha' : undefined}
              aria-label="Login to Zerodha"
              className="flex items-center gap-2 w-full px-3 py-2 rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-sm font-medium transition-colors justify-center"
            >
              <LogIn className="w-4 h-4" />
              {!collapsed && 'Login to Zerodha'}
            </button>
          )}

          <button
            onClick={() => setCollapsed(!collapsed)}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className="w-full flex items-center justify-center py-1.5 text-gray-500 hover:text-white transition-colors"
          >
            {collapsed ? <Menu className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
          </button>
        </div>

        {/* Theme toggle + User info (bottom of sidebar) */}
        <div className="px-3 pb-3 space-y-1">
          {/* Logged-in user identity */}
          {user && (
            <div className={`flex items-center ${collapsed ? 'justify-center' : 'gap-2.5 px-3'} py-2 rounded-lg bg-surface-2 border border-surface-3 mb-2`}
                 title={collapsed ? `${user.full_name || user.username}${user.email ? ` · ${user.email}` : ''}` : undefined}>
              <div className="w-7 h-7 rounded-full bg-brand-500/20 flex items-center justify-center shrink-0">
                <UserCircle className="w-4 h-4 text-brand-400" />
              </div>
              {!collapsed && (
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-semibold text-white truncate">
                    {user.full_name || user.username}
                  </p>
                  <p className="text-[10px] text-gray-500 truncate">{user.email || user.username}</p>
                </div>
              )}
            </div>
          )}
          {/* Replaces the old Dark Mode button in place — opens a pro theme picker
              popover with all palettes. Alt-click still flips dark/light fast. */}
          <ThemePicker collapsed={collapsed} />
          <button
            onClick={appLogout}
            className={`w-full flex items-center ${collapsed ? 'justify-center' : 'gap-2.5 px-3'} py-2 rounded-lg
              text-gray-500 hover:text-red-400 hover:bg-red-500/10 transition-colors`}
            title="Sign out"
          >
            <Power className="w-4 h-4" />
            {!collapsed && <span className="text-xs font-medium">Sign Out</span>}
          </button>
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
