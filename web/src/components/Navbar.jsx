import { LogIn, User } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import WhatsAppIcon from './WhatsAppIcon';

export const UNCEDO_WHATSAPP_BOOK_URL =
  'https://wa.me/27605239926?text=Hi%20Uncedo%2C%20I%27d%20like%20to%20book%20a%20service';

export default function Navbar({ hideHelpers = false }) {
  const location = useLocation();
  const { user, initializing } = useAuth();
  const onAuthRoute = ['/sign-in', '/sign-up'].includes(location.pathname);
  const firstName = String(
    user?.profile?.fullName || user?.profile?.displayName || user?.firebaseUser?.displayName || '',
  ).trim().split(/\s+/)[0] || 'Account';

  return (
    <header className="sticky top-0 z-40 border-b border-zinc-200/80 bg-white/95 backdrop-blur-sm">
      <div
        className={`mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 sm:gap-8 sm:px-6 lg:px-8 ${
          hideHelpers ? 'h-16 sm:h-[72px]' : 'h-20'
        }`}
      >
        <Link
          to="/"
          aria-label="Uncedo home"
          className="flex shrink-0 items-center whitespace-nowrap rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
        >
          <img
            src="/assets/aistudio/IMG_0926_8f427254.jpeg"
            alt="Uncedo"
            referrerPolicy="no-referrer"
            className="h-11 w-auto shrink-0 object-contain mix-blend-multiply sm:h-12"
          />
        </Link>

        <nav
          aria-label="Primary navigation"
          className="hidden items-center gap-7 md:flex"
        >
          <Link
            to="/"
            className="whitespace-nowrap shrink-0 text-sm font-medium text-zinc-600 transition-colors hover:text-zinc-950 hover:underline hover:underline-offset-4"
          >
            Discover
          </Link>
          <Link
            to="/services"
            className="whitespace-nowrap shrink-0 text-sm font-medium text-zinc-600 transition-colors hover:text-zinc-950 hover:underline hover:underline-offset-4"
          >
            Services
          </Link>
          <Link
            to="/about"
            className="whitespace-nowrap shrink-0 text-sm font-medium text-zinc-600 transition-colors hover:text-zinc-950 hover:underline hover:underline-offset-4"
          >
            About
          </Link>
          <Link
            to="/policies"
            className="whitespace-nowrap shrink-0 text-sm font-medium text-zinc-600 transition-colors hover:text-zinc-950 hover:underline hover:underline-offset-4"
          >
            Policies
          </Link>
          {!hideHelpers && (
            <a
              href="https://helpers.bakayise.com"
              className="whitespace-nowrap shrink-0 text-sm font-medium text-zinc-600 transition-colors hover:text-zinc-950 hover:underline hover:underline-offset-4"
            >
              Helpers
            </a>
          )}
        </nav>

        <div className="flex shrink-0 items-center gap-2.5 sm:gap-3">
          {!initializing && (
            user ? (
              <Link
                to="/account"
                className="inline-flex min-h-[40px] shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-sm font-bold text-brand-dark shadow-sm transition-colors hover:bg-emerald-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2"
              >
                <User className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="max-w-[96px] truncate">{firstName}</span>
              </Link>
            ) : !onAuthRoute ? (
              <Link
                to="/sign-in"
                state={{ from: `${location.pathname || '/'}${location.search || ''}` }}
                className="inline-flex min-h-[40px] shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-zinc-200 bg-white px-3.5 py-2 text-sm font-bold text-zinc-800 shadow-sm transition-colors hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2 sm:px-4"
              >
                <LogIn className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Log in</span>
              </Link>
            ) : null
          )}

          <a
            href={UNCEDO_WHATSAPP_BOOK_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-[40px] shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-brand-dark px-4 py-2 text-sm font-bold text-white shadow-sm transition-colors duration-150 hover:bg-emerald-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2 sm:px-5"
          >
            <WhatsAppIcon className="h-4 w-4 shrink-0" />
            <span>Book</span>
          </a>
        </div>
      </div>
    </header>
  );
}
