'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import Link from 'next/link';
import { getToken, getStoredUser, clearAuth } from '@/lib/api';

type NavItem = { href: string; label: string; icon: string };
type NavGroup = { label: string; items: NavItem[] };

// Top navbar with dropdowns (Rapido-admin style). Every route that was in
// the old sidebar is still here, grouped by the job it belongs to.
const NAV: (NavItem | NavGroup)[] = [
  { href: '/dashboard', label: 'Dashboard', icon: '⬡' },
  {
    label: 'Orders',
    items: [
      // Bookings had a detail page but no list and no link, so it was unreachable.
      { href: '/bookings', label: 'Bookings', icon: '📦' },
    ],
  },
  {
    label: 'People',
    items: [
      { href: '/users', label: 'Customers', icon: '👥' },
      { href: '/riders', label: 'Riders', icon: '🏍' },
      { href: '/kyc', label: 'KYC review', icon: '🪪' },
    ],
  },
  {
    // Portal partners. Top-ups and rate cards are reachable from the partners
    // page too, but they are queues an operator checks on their own schedule,
    // so they get their own entries rather than being buried a click deep.
    label: 'Partners',
    items: [
      { href: '/partners', label: 'Partners', icon: '🏪' },
      { href: '/partner-topups', label: 'Partner top-ups', icon: '💰' },
      { href: '/rate-cards', label: 'Rate cards', icon: '🧾' },
    ],
  },
  {
    label: 'Finance',
    items: [
      { href: '/withdrawals', label: 'Withdrawals', icon: '💸' },
      // Shop takings captains are carrying. Their wallet is down by this much
      // until they deposit, so it is a queue with a cost to ignoring it.
      { href: '/cod-deposits', label: 'Cash deposits', icon: '💵' },
    ],
  },
  {
    label: 'Operations',
    items: [
      { href: '/cities', label: 'Cities', icon: '🏙' },
      { href: '/zones', label: 'Zones', icon: '🗺' },
      { href: '/coupons', label: 'Coupons', icon: '🏷' },
      { href: '/notifications', label: 'Notifications', icon: '🔔' },
    ],
  },
  { href: '/analytics', label: 'Analytics', icon: '📊' },
  { href: '/settings', label: 'Settings', icon: '⚙' },
];

function isGroup(entry: NavItem | NavGroup): entry is NavGroup {
  return 'items' in entry;
}

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [user, setUser] = useState<{ name?: string; phoneNumber: string } | null>(null);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const navRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!getToken()) {
      router.replace('/login');
      return;
    }
    setUser(getStoredUser());
  }, [router]);

  // Close any open dropdown / mobile panel when the route changes.
  const [lastPathname, setLastPathname] = useState(pathname);
  if (pathname !== lastPathname) {
    setLastPathname(pathname);
    setOpenMenu(null);
    setMobileOpen(false);
  }

  // Close dropdowns on outside click or Escape.
  useEffect(() => {
    if (!openMenu) return;
    function onPointerDown(e: MouseEvent) {
      if (navRef.current && !navRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpenMenu(null);
    }
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [openMenu]);

  function logout() {
    clearAuth();
    router.replace('/login');
  }

  if (!user) return null;

  const isActive = (href: string) =>
    pathname === href || (href !== '/dashboard' && pathname.startsWith(href));

  const topLinkClass = (active: boolean) =>
    `flex items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
      active
        ? 'bg-gradient-to-r from-orange-500 to-orange-400 text-white'
        : 'text-slate-300 hover:bg-slate-800 hover:text-white'
    }`;

  const dropdownItemClass = (active: boolean) =>
    `flex items-center gap-3 px-4 py-2.5 text-sm font-medium transition-colors ${
      active ? 'bg-orange-50 text-orange-600' : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
    }`;

  return (
    <div className="flex h-screen flex-col overflow-hidden">
      {/* Top navbar */}
      <header className="relative z-40 shrink-0 bg-slate-900 text-white">
        <div className="flex items-center gap-3 px-4 py-2.5 lg:px-6">
          {/* Brand */}
          <Link href="/dashboard" className="flex shrink-0 items-center gap-2.5">
            <img src="/logo-parcelwalah.png" alt="Parcelwalah" className="h-9 w-9 shrink-0" />
            <span className="hidden sm:block">
              <span className="font-display block text-lg font-bold leading-none tracking-tight text-white">
                PARCELWALAH
              </span>
              <span className="mt-1 block text-xs text-slate-400">Admin Panel</span>
            </span>
          </Link>

          {/* Desktop nav */}
          <nav ref={navRef} className="ml-2 hidden min-w-0 flex-1 items-center gap-1 lg:flex" aria-label="Admin">
            {NAV.map((entry) =>
              isGroup(entry) ? (
                <div
                  key={entry.label}
                  className="relative"
                  onMouseEnter={() => setOpenMenu(entry.label)}
                  onMouseLeave={() => setOpenMenu((cur) => (cur === entry.label ? null : cur))}
                >
                  <button
                    type="button"
                    aria-haspopup="true"
                    aria-expanded={openMenu === entry.label}
                    onClick={() => setOpenMenu((cur) => (cur === entry.label ? null : entry.label))}
                    className={topLinkClass(entry.items.some((item) => isActive(item.href)))}
                  >
                    {entry.label}
                    <span className={`text-[10px] leading-none transition-transform ${openMenu === entry.label ? 'rotate-180' : ''}`}>
                      ▾
                    </span>
                  </button>
                  {openMenu === entry.label && (
                    <div className="absolute left-0 top-full min-w-52 overflow-hidden rounded-xl border border-slate-200 bg-white py-1.5 shadow-xl">
                      {entry.items.map((item) => (
                        <Link key={item.href} href={item.href} className={dropdownItemClass(isActive(item.href))}>
                          <span className="text-base leading-none">{item.icon}</span>
                          {item.label}
                        </Link>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <Link key={entry.href} href={entry.href} className={topLinkClass(isActive(entry.href))}>
                  {entry.label}
                </Link>
              ),
            )}
          </nav>

          {/* User + logout (desktop) */}
          <div className="ml-auto hidden shrink-0 items-center gap-3 lg:flex">
            <span className="max-w-40 truncate text-xs text-slate-400">{user.name || user.phoneNumber}</span>
            <button onClick={logout} className="text-xs text-slate-400 transition-colors hover:text-red-400">
              Logout →
            </button>
          </div>

          {/* Mobile hamburger */}
          <button
            type="button"
            aria-label="Open menu"
            aria-expanded={mobileOpen}
            onClick={() => setMobileOpen((cur) => !cur)}
            className="ml-auto text-xl text-slate-200 lg:hidden"
          >
            {mobileOpen ? '✕' : '☰'}
          </button>
        </div>

        {/* Mobile menu panel: same groups, stacked */}
        {mobileOpen && (
          <nav className="max-h-[calc(100vh-60px)] overflow-y-auto border-t border-slate-700 px-3 py-3 lg:hidden" aria-label="Admin mobile">
            {NAV.map((entry) =>
              isGroup(entry) ? (
                <div key={entry.label} className="mb-1">
                  <div className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    {entry.label}
                  </div>
                  {entry.items.map((item) => (
                    <Link
                      key={item.href}
                      href={item.href}
                      className={`flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors ${
                        isActive(item.href)
                          ? 'bg-gradient-to-r from-orange-500 to-orange-400 text-white'
                          : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                      }`}
                    >
                      <span className="text-base leading-none">{item.icon}</span>
                      {item.label}
                    </Link>
                  ))}
                </div>
              ) : (
                <Link
                  key={entry.href}
                  href={entry.href}
                  className={`flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors ${
                    isActive(entry.href)
                      ? 'bg-gradient-to-r from-orange-500 to-orange-400 text-white'
                      : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                  }`}
                >
                  <span className="text-base leading-none">{entry.icon}</span>
                  {entry.label}
                </Link>
              ),
            )}
            <div className="mt-2 border-t border-slate-700 px-3 py-3">
              <div className="mb-1 truncate text-xs text-slate-400">{user.name || user.phoneNumber}</div>
              <button onClick={logout} className="text-xs text-slate-400 transition-colors hover:text-red-400">
                Logout →
              </button>
            </div>
          </nav>
        )}
      </header>

      <main className="flex-1 overflow-y-auto bg-slate-50">{children}</main>
    </div>
  );
}
