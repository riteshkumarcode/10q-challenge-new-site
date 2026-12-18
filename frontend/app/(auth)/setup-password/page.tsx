import React from 'react';
import type { Metadata } from 'next';
import NewPasswordForm from '@/components/auth/NewPasswordForm';

export const metadata: Metadata = { title: 'Set Your Password' };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };
const one = (v: string | string[] | undefined) => (typeof v === 'string' ? v : null);

export default async function SetupPasswordPage({ searchParams }: Props) {
  const sp = await searchParams;
  return (
    <>
      <NewPasswordForm
        token={one(sp.token) || ''}
        endpoint="/api/auth/invitations/accept"
        heading="Set Your Password"
        subtext="Choose a password to activate your 10Q Challenge account."
        doneTitle="Your account is active"
        missingToken="This link is incomplete. Open the link from your invitation e-mail again."
        submitLabel="Set Password"
        failure="Your password could not be set."
      />
    </>
  );
}
