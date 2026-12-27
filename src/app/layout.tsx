import type { Metadata } from 'next';
import localFont from 'next/font/local';
import type { ReactNode } from 'react';

import { siteConfig } from '@/content/business';

import '@/styles/tokens.css';
import './globals.css';
import '@/styles/store.css';

const displayFont = localFont({
  src: './fonts/source-serif-4-latin-wght-normal.woff2',
  weight: '200 900',
  style: 'normal',
  display: 'swap',
  variable: '--font-source-serif',
  adjustFontFallback: 'Times New Roman',
});

export const metadata: Metadata = {
  title: {
    default: siteConfig.name,
    template: `%s | ${siteConfig.name}`,
  },
  robots: { index: false, follow: false },
  description:
    'Pretzels, bagels y panes artesanales por encargo de Güteli Bakery.',
};

export const dynamic = 'force-dynamic';

export default async function RootLayout({
  children,
}: Readonly<{ children: ReactNode }>) {
  return (
    <html
      className={displayFont.variable}
      lang={siteConfig.locale}
      data-scroll-behavior="smooth"
    >
      <body>{children}</body>
    </html>
  );
}
