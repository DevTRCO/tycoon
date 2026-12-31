import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { en } from '../components/strings';
import './globals.css';
import './holdem.css';

export const metadata: Metadata = {
  title: en.appName,
  description: en.appDescription,
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#0d0b14',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
