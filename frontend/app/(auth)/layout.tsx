import React from 'react';
import type { Metadata } from 'next';
import AuthShell from '@/components/auth/AuthShell';

// Account pages are not search results (the legacy site indexed /login and /register).
export const metadata: Metadata = { robots: { index: false, follow: true } };

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return <AuthShell>{children}</AuthShell>;
}
