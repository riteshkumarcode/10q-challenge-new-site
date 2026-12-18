'use client';

import React, { useRef, useState } from 'react';
import Link from 'next/link';
import { AlertCircle, ArrowLeft, MailCheck } from 'lucide-react';

import { useHydrated } from './useHydrated';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Asks POST /api/auth/password-reset/request for a reset link. The server answers the same way
 * whether or not an account exists, and so does this page: it never says whether the address is
 * registered. Tokens, their 30-minute expiry and single use are handled entirely by the server.
 */
export default function ForgotPasswordForm() {
  const hydrated = useHydrated();
  const [email, setEmail] = useState('');
  const [fieldError, setFieldError] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [sent, setSent] = useState(false);
  const submittingRef = useRef(false);
  const emailRef = useRef<HTMLInputElement>(null);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submittingRef.current) return;
    const value = email.trim();
    setError('');
    if (!value) { setFieldError('Enter your email address.'); emailRef.current?.focus(); return; }
    if (!EMAIL_PATTERN.test(value)) { setFieldError('Enter a valid email address, like name@example.com.'); emailRef.current?.focus(); return; }
    setFieldError('');

    submittingRef.current = true;
    setSubmitting(true);
    try {
      const res = await fetch('/api/auth/password-reset/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: value }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.success) throw new Error(j.error || 'The request could not be sent. Try again later.');
      setSent(true);
    } catch (err: any) {
      setError(err?.message || 'The request could not be sent. Try again later.');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  if (sent) {
    return (
      <>
        <h1 className="auth-heading">Check Your Email</h1>
        <div className="auth-done" role="status">
          <span className="auth-done-icon"><MailCheck size={28} aria-hidden="true" /></span>
          <p>
            If an account exists for <strong>{email.trim()}</strong>, we&apos;ve sent a link to reset your password.
            The link works once and expires in 30 minutes.
          </p>
          <p>Didn&apos;t get it? Check your spam folder, or wait a few minutes and request another link.</p>
          <Link href="/login" className="auth-inline-link">
            <ArrowLeft size={16} aria-hidden="true" style={{ marginRight: 6 }} />
            Back to Login
          </Link>
        </div>
      </>
    );
  }

  return (
    <>
      <h1 className="auth-heading">Forgot Your Password?</h1>
      <p className="auth-subtext">Enter your registered email address and we&apos;ll help you reset your password.</p>

      {error && (
        <div className="auth-alert auth-alert-error" role="alert">
          <AlertCircle size={18} aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      <form className="auth-form" method="post" action="#" onSubmit={handleSubmit} noValidate aria-busy={submitting}>
        <div className="auth-field">
          <label className="auth-label" htmlFor="forgot-email">Email</label>
          <input
            ref={emailRef}
            id="forgot-email"
            name="email"
            type="email"
            inputMode="email"
            autoComplete="email"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="Enter your email address"
            className="auth-input"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-invalid={fieldError ? true : undefined}
            aria-describedby={fieldError ? 'forgot-email-error' : undefined}
            required
          />
          {fieldError && <p className="auth-field-error" id="forgot-email-error">{fieldError}</p>}
        </div>

        <button type="submit" className="auth-submit" disabled={!hydrated || submitting} data-pending={submitting ? 'true' : undefined}>
          {submitting ? (
            <>
              <span className="auth-spinner" aria-hidden="true" />
              <span>Sending link…</span>
            </>
          ) : (
            <span>Send Reset Link</span>
          )}
        </button>
      </form>

      <p className="auth-alt">
        Remembered your password? <Link href="/login">Back to Login</Link>
      </p>
    </>
  );
}
