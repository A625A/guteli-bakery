'use client';

import Link, { useLinkStatus } from 'next/link';
import { usePathname } from 'next/navigation';
import { useRef, type MouseEvent } from 'react';

import { CartBadge } from '@/components/cart/CartBadge';
import { BrandMark } from '@/components/shared/BrandMark';
import { headerNavigation } from '@/content/business';

function normalizePath(path: string) {
  return path === '/' ? path : path.replace(/\/$/, '');
}

function NavigationLabel({ label }: { label: string }) {
  const { pending } = useLinkStatus();
  return (
    <>
      <span className={`site-nav__label${pending ? ' is-pending' : ''}`}>
        {label}
      </span>
      <span className="visually-hidden" aria-live="polite" aria-atomic="true">
        {pending ? `Cargando ${label.toLowerCase()}…` : ''}
      </span>
    </>
  );
}

function NavigationLinks({ pathname }: { pathname: string }) {
  return (
    <ul className="site-nav">
      {headerNavigation.map(({ href, label }) => (
        <li key={href}>
          <Link
            className="site-nav__link"
            href={href}
            aria-current={
              normalizePath(pathname) === normalizePath(href)
                ? 'page'
                : undefined
            }
          >
            <NavigationLabel label={label} />
          </Link>
        </li>
      ))}
    </ul>
  );
}

function Awning() {
  return (
    <svg className="site-awning" aria-hidden="true">
      <defs>
        <pattern
          id="toldo"
          width="96"
          height="40"
          patternUnits="userSpaceOnUse"
        >
          <path
            className="site-awning__orange"
            d="M0 0h48v18a24 20 0 0 1-48 0Z"
          />
          <path
            className="site-awning__cream"
            d="M48 0h48v18a24 20 0 0 1-48 0Z"
          />
          <path
            className="site-awning__edge"
            d="M48.5 18a23.5 19.5 0 0 0 47 0"
          />
        </pattern>
      </defs>
      <rect width="100%" height="40" fill="url(#toldo)" />
    </svg>
  );
}

export function SiteHeader() {
  const pathname = usePathname();
  const mobileNavigationRef = useRef<HTMLDetailsElement>(null);

  function closeMobileNavigation(event: MouseEvent<HTMLElement>) {
    if ((event.target as HTMLElement).closest('a')) {
      mobileNavigationRef.current?.removeAttribute('open');
    }
  }

  return (
    <header className="site-header">
      <div className="site-header__bar">
        <div className="site-header__inner">
          <Link
            className="brand-link"
            href="/"
            aria-label="Güteli Bakery, inicio"
          >
            <BrandMark />
          </Link>

          <nav className="desktop-navigation" aria-label="Navegación principal">
            <NavigationLinks pathname={pathname} />
          </nav>

          <CartBadge isCurrent={normalizePath(pathname) === '/cart'} />

          <details className="mobile-navigation" ref={mobileNavigationRef}>
            <summary>
              <span className="mobile-navigation__menu-icon" aria-hidden="true">
                <span />
                <span />
                <span />
              </span>
              <span className="visually-hidden">Abrir menú</span>
            </summary>
            <nav
              aria-label="Navegación principal"
              onClick={closeMobileNavigation}
            >
              <NavigationLinks pathname={pathname} />
            </nav>
          </details>
        </div>
      </div>
      <Awning />
    </header>
  );
}
