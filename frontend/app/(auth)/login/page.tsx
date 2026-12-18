import React from 'react';
import type { Metadata } from 'next';
import LoginForm from '@/components/auth/LoginForm';

export const metadata: Metadata = { title: 'Login' };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };
const one = (v: string | string[] | undefined) => (typeof v === 'string' ? v : null);

export default async function LoginPage({ searchParams }: Props) {
  const sp = await searchParams;
  return <LoginForm redirectParam={one(sp.redirect)} forbidden={one(sp.error) === 'forbidden'} />;
}
