import React from 'react';
import type { Metadata } from 'next';
import RegisterForm from '@/components/auth/RegisterForm';

export const metadata: Metadata = { title: 'Create Your Student Account' };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };
const one = (v: string | string[] | undefined) => (typeof v === 'string' ? v : null);

export default async function RegisterPage({ searchParams }: Props) {
  const sp = await searchParams;
  return <RegisterForm redirectParam={one(sp.redirect)} />;
}
