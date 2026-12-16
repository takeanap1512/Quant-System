import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { Nav } from '@/components/Nav';
import { AuthProvider } from '@/lib/hooks';
import './globals.css';

export const metadata: Metadata = {
  title: 'QTS Paper Trading',
  description: 'Practice crypto spot and futures trading with live prices and virtual funds.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="flex min-h-full flex-col">
        <AuthProvider>
          <Nav />
          <main className="flex-1">{children}</main>
        </AuthProvider>
      </body>
    </html>
  );
}
