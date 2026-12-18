'use client';

import React, { useRef, useState } from 'react';
import Link from 'next/link';
import { AlertCircle, Check, CheckCircle2, Circle } from 'lucide-react';
import { passwordChecks } from '@/lib/auth/registration-fields';
import PasswordInput from './PasswordInput';
import { useHydrated } from './useHydrated';

type Props = {
  /** Token from the e-mailed link (read from the URL on the server). */
  token: string;
  /** POST endpoint that takes { token, password } (password reset or invitation acceptance). */
  endpoint: '/api/auth/password-reset/confirm' | '/api/auth/invitations/accept';
  heading: string;
  subtext: string;
  doneTitle: string;
  missingToken: string;
  submitLabel: string;
  failure: string;
};

/**
 * Sets a password from an e-mailed link. The token is validated, used once and expired by the
 * server; this form only collects the new password.
 */
export default function NewPasswordForm({ token, endpoint, heading, subtext, doneTitle, missingToken, submitLabel, failure }: Props) {
  const hydrated = useHydrated();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const busyRef = useRef(false);
  const checks = passwordChecks(password);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busyRef.current) return;
    setError(null);
    if (!(checks.length && checks.letter && checks.number)) { setError('Use 8 to 128 characters with at least one letter and one number.'); return; }
    if (password !== confirm) { setError('The two passwords do not match.'); return; }
    busyRef.current = true;
    setBusy(true);
    try {
      const res = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, password }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.success) throw new Error(j.error || failure);
      setDone(true);
    } catch (err: any) {
      setError(err?.message || failure);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <>
      <h1 className="auth-heading">{heading}</h1>
      <p className="auth-subtext">{subtext}</p>
      {done ? (
        <div className="auth-done" role="status">
          <span className="auth-done-icon"><CheckCircle2 size={30} aria-hidden="true" /></span>
          <h2>{doneTitle}</h2>
          <Link href="/login" className="auth-submit" style={{ textDecoration: 'none' }}>Login</Link>
        </div>
      ) : !token ? (
        <div className="auth-alert auth-alert-error" role="alert">
          <AlertCircle size={18} aria-hidden="true" />
          <span>{missingToken}</span>
        </div>
      ) : (
        <>
          {error && (
            <div className="auth-alert auth-alert-error" role="alert">
              <AlertCircle size={18} aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}
          <form className="auth-form" method="post" action="#" onSubmit={submit} noValidate aria-busy={busy}>
            <div className="auth-field">
              <label className="auth-label" htmlFor="new-password">New Password</label>
              <PasswordInput id="new-password" name="new-password" autoComplete="new-password" placeholder="Create a password" maxLength={128} value={password} onChange={(e) => setPassword(e.target.value)} aria-describedby="new-password-rules" required />
              <ul className="auth-checks" id="new-password-rules" aria-label="Password requirements">
                {([['length', 'At least 8 characters'], ['letter', 'One letter'], ['number', 'One number']] as const).map(([key, label]) => (
                  <li key={key} data-ok={checks[key] ? 'true' : 'false'}>
                    {checks[key] ? <Check size={15} aria-hidden="true" /> : <Circle size={13} aria-hidden="true" />}
                    <span>{label}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div className="auth-field">
              <label className="auth-label" htmlFor="confirm-password">Confirm Password</label>
              <PasswordInput id="confirm-password" name="confirm-password" autoComplete="new-password" placeholder="Enter your password again" maxLength={128} value={confirm} onChange={(e) => setConfirm(e.target.value)} required />
            </div>
            <button type="submit" className="auth-submit" disabled={!hydrated || busy} data-pending={busy ? 'true' : undefined}>
              {busy ? (<><span className="auth-spinner" aria-hidden="true" /><span>Saving…</span></>) : <span>{submitLabel}</span>}
            </button>
          </form>
        </>
      )}
    </>
  );
}
