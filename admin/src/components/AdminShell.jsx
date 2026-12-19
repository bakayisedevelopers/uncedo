import { useEffect, useMemo, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import {
  BadgeCheck, BarChart3, BookOpen, ChevronDown, FileImage, FileText, Film, Gift,
  Headphones, LogOut, Menu, MessageSquare, Shield, Terminal, Users, X,
} from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { logoutUser } from '../services/authService';
import AccountSwitcher from './AccountSwitcher';

const NAV_ITEMS = [
  { to: '/dashboard', label: 'Overview', icon: BarChart3, primary: true },
  { to: '/helpers', label: 'Helpers', icon: Users, primary: true },
  { to: '/services', label: 'Services', icon: BadgeCheck, primary: true },
  { to: '/customers', label: 'Customers', icon: FileImage, primary: true },
  { to: '/support', label: 'Support', icon: Headphones, primary: true },
  { to: '/messages', label: 'WhatsApp', icon: MessageSquare },
  { to: '/helper-agreements', label: 'Agreements', icon: FileText },
  { to: '/rewards', label: 'Rewards', icon: Gift },
  { to: '/support/knowledge', label: 'Knowledge base', icon: BookOpen },
  { to: '/paystack-demo', label: 'Paystack demo', icon: Film },
  { to: '/logs', label: 'System logs', icon: Terminal },
];

function NavItem({ to, icon: Icon, label, onClick, compact = false }) {
  return (
    <NavLink
      to={to}
      onClick={onClick}
      className={({ isActive }) => `group inline-flex items-center gap-2 rounded-xl text-sm font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${compact ? 'w-full px-3.5 py-3' : 'shrink-0 px-3.5 py-2.5'} ${isActive ? 'bg-brand text-white shadow-lg shadow-brand/20' : 'text-ink-200 hover:bg-white/[0.07] hover:text-white'}`}
    >
      <Icon className="h-4 w-4 shrink-0" />
      <span>{label}</span>
    </NavLink>
  );
}

export default function AdminShell() {
  const { user } = useAuth();
  const [menuOpen, setMenuOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const location = useLocation();

  const title = useMemo(() => {
    if (location.pathname.startsWith('/services/')) return 'Service details';
    if (location.pathname.startsWith('/helpers/') && location.pathname.endsWith('/messages')) return 'Helper WhatsApp messages';
    if (location.pathname.startsWith('/helpers/')) return 'Helper details';
    if (location.pathname.startsWith('/helpers')) return 'Helper directory';
    if (location.pathname.startsWith('/services')) return 'Service catalog';
    if (location.pathname.startsWith('/customers/') && location.pathname.endsWith('/messages')) return 'Customer WhatsApp messages';
    if (location.pathname.startsWith('/customers/')) return 'Customer details';
    if (location.pathname.startsWith('/customers')) return 'Customer directory';
    if (location.pathname.startsWith('/messages')) return 'WhatsApp messages';
    if (location.pathname.startsWith('/helper-agreements')) return 'Helper agreements';
    if (location.pathname.startsWith('/rewards')) return 'Rewards operations';
    if (location.pathname.startsWith('/support/knowledge')) return 'Support knowledge';
    if (location.pathname.startsWith('/support')) return 'Support inbox';
    if (location.pathname.startsWith('/paystack-demo')) return 'Paystack walkthrough video';
    if (location.pathname.startsWith('/logs')) return 'System logs';
    return 'Operations overview';
  }, [location.pathname]);

  useEffect(() => {
    setMenuOpen(false);
    setMoreOpen(false);
  }, [location.pathname]);

  return (
    <div className="min-h-screen w-full bg-dashboard-radial text-white">
      <header className="admin-sticky-header border-b border-white/[0.08] bg-ink-900/90 shadow-[0_8px_30px_rgba(0,0,0,0.18)] backdrop-blur-2xl">
        <div className="mx-auto flex w-full max-w-[1700px] flex-col px-4 sm:px-6 lg:px-8">
          <div className="flex h-[76px] items-center justify-between gap-5">
            <div className="flex min-w-0 items-center gap-6">
              <Link to="/dashboard" aria-label="Uncedo Admin home" className="inline-flex shrink-0 items-center rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand">
                <img src="/admin-wordmark-light.png" alt="Uncedo Admin" referrerPolicy="no-referrer" className="h-9 w-auto object-contain" />
              </Link>
              <div className="hidden h-8 w-px bg-white/10 lg:block" />
              <nav aria-label="Main navigation" className="hidden min-w-0 items-center gap-1 overflow-x-auto lg:flex">
                {NAV_ITEMS.filter((item) => item.primary).map((item) => <NavItem key={item.to} {...item} />)}
                <div className="relative">
                  <button type="button" onClick={() => setMoreOpen((open) => !open)} aria-expanded={moreOpen} className={`inline-flex items-center gap-2 rounded-xl px-3.5 py-2.5 text-sm font-semibold transition hover:bg-white/[0.07] ${moreOpen ? 'bg-white/[0.07] text-white' : 'text-ink-200'}`}>
                    More <ChevronDown className={`h-4 w-4 transition ${moreOpen ? 'rotate-180' : ''}`} />
                  </button>
                  {moreOpen ? <div className="absolute right-0 top-full mt-3 w-64 rounded-2xl border border-white/10 bg-ink-800 p-2 shadow-2xl">{NAV_ITEMS.filter((item) => !item.primary).map((item) => <NavItem key={item.to} {...item} compact onClick={() => setMoreOpen(false)} />)}</div> : null}
                </div>
              </nav>
            </div>
            <div className="hidden shrink-0 items-center gap-3 md:flex">
              <div className="flex h-10 w-10 items-center justify-center rounded-full border border-brand/30 bg-brand/15 text-brand-soft"><Shield className="h-4 w-4" /></div>
              <div className="max-w-[190px]">
                <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-ink-400">Administrator</p>
                <p className="truncate text-xs font-semibold text-white">{user?.email || 'Admin'}</p>
              </div>
              <AccountSwitcher user={user} returnTo={`${location.pathname}${location.search}${location.hash}`} />
              <button type="button" onClick={() => logoutUser()} aria-label="Sign out" title="Sign out" className="ml-1 rounded-xl border border-white/10 bg-white/[0.04] p-2.5 text-ink-200 transition hover:border-rose-400/30 hover:bg-rose-500/10 hover:text-rose-200"><LogOut className="h-4 w-4" /></button>
            </div>
            <button type="button" onClick={() => setMenuOpen((open) => !open)} aria-expanded={menuOpen} aria-label={menuOpen ? 'Close navigation' : 'Open navigation'} className="rounded-xl border border-white/10 bg-white/[0.05] p-2.5 text-white lg:hidden">
              {menuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>
          </div>
          <div className="hidden items-center gap-2 pb-3 text-[11px] text-ink-400 lg:flex"><span className="h-1.5 w-1.5 rounded-full bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.7)]" />Operations console<span className="text-ink-600">/</span><span className="font-semibold text-ink-200">{title}</span></div>
        </div>
        {menuOpen ? <div className="fixed inset-x-0 top-[76px] z-50 max-h-[calc(100vh-76px)] overflow-y-auto border-t border-white/10 bg-[#071727] px-4 py-4 shadow-2xl sm:px-6 lg:hidden"><nav aria-label="Mobile navigation" className="mx-auto grid w-full max-w-[1700px] gap-1 sm:grid-cols-2">{NAV_ITEMS.map((item) => <NavItem key={item.to} {...item} compact onClick={() => setMenuOpen(false)} />)}<button type="button" onClick={() => logoutUser()} className="inline-flex items-center gap-2 rounded-xl px-3.5 py-3 text-sm font-semibold text-ink-200 hover:bg-white/[0.07]"><LogOut className="h-4 w-4" />Sign out</button></nav></div> : null}
      </header>
      <main className="mx-auto min-h-[calc(100vh-76px)] w-full min-w-0 max-w-[1700px] px-4 pb-10 pt-6 sm:px-6 lg:px-8 lg:pt-8">
        <Outlet />
      </main>
    </div>
  );
}
