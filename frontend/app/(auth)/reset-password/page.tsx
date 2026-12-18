import React from 'react';
import type { Metadata } from 'next';
import NewPasswordForm from '@/components/auth/NewPasswordForm';

export const metadata: Metadata = { title: 'Reset Your Password' };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };
const one = (v: string | string[] | undefined) => (typeof v === 'string' ? v : null);

export default async function ResetPasswordPage({ searchParams }: Props) {
  const sp = await searchParams;
  return (
    <>
      <NewPasswordForm
        token={one(sp.token) || ''}
        endpoint="/api/auth/password-reset/confirm"
        heading="Reset Your Password"
        subtext="Choose a new password for your 10Q Challenge account. You will be signed out everywhere."
        doneTitle="Your password has been reset"
        missingToken="This link is incomplete. Open the link from your password reset e-mail again."
        submitLabel="Reset Password"
        failure="Your password could not be reset."
      />
    </>
  );
}
