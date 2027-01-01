import { Settings, Shield } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link, NavLink } from 'react-router-dom';

interface LayoutProps {
  children: ReactNode;
}

const navLinks = [
  { to: '/', label: 'Dashboard', end: true },
  { to: '/history', label: 'Scan History', end: false },
  { to: '/settings', label: 'Settings', end: false },
];

export function Layout({ children }: LayoutProps) {
  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-sm border-b border-slate-200">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-6">
          <Link
            to="/"
            className="inline-flex items-center gap-2 text-slate-900 font-semibold tracking-tight text-lg whitespace-nowrap shrink-0 focus-visible:outline-indigo-700"
            style={{ fontFamily: 'var(--font-display)' }}
          >
            <Shield className="h-5 w-5 text-indigo-700 shrink-0" aria-hidden="true" />
            DataShadow
          </Link>

          <nav aria-label="Main navigation" className="flex items-center gap-5 sm:gap-7">
            {navLinks.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  `text-sm whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors duration-150 ${
                    isActive
                      ? 'border-indigo-700 text-slate-900 font-medium'
                      : 'border-transparent text-slate-600 hover:text-slate-900 hover:border-slate-300'
                  }`
                }
              >
                {item.label}
              </NavLink>
            ))}
          </nav>

          <div className="hidden sm:flex items-center shrink-0">
            <Link
              to="/settings"
              aria-label="Open settings"
              className="inline-flex items-center justify-center h-9 w-9 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors duration-150"
            >
              <Settings className="h-4.5 w-4.5" aria-hidden="true" />
            </Link>
          </div>
        </div>
      </header>

      <main className="flex-1 w-full max-w-5xl mx-auto px-4 sm:px-6 py-10 sm:py-14">
        {children}
      </main>

      <footer className="border-t border-slate-200 bg-white">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 py-5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-xs text-slate-500">
          <p>DataShadow — Your files may reveal more about you than you think.</p>
          <p className="whitespace-nowrap">Files are analyzed locally and never sent to third parties.</p>
        </div>
      </footer>
    </div>
  );
}
