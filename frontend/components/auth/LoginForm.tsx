'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertCircle, Info } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { carriedReturnPath, resolvePostLoginPath } from '@/lib/auth/safe-redirect';
import PasswordInput from './PasswordInput';
import { useHydrated } from './useHydrated';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type FieldErrors = { email?: string; password?: string };

/** redirectParam / forbidden come from the page's URL (read on the server so the form is in the first HTML). */
export default function LoginForm({ redirectParam, forbidden }: { redirectParam: string | null; forbidden: boolean }) {
  const router = useRouter();
  const carried = carriedReturnPath(redirectParam);

  const { login, user, isLoading: authLoading } = useAuth();

  const hydrated = useHydrated();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const submittingRef = useRef(false);
  const redirectedRef = useRef(false);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  // Already signed in: leave the page once /api/auth/me has confirmed the session server-side
  // (a stale or revoked cookie just shows the form). The submit handler navigates on its own.
  useEffect(() => {
    if (authLoading || !user || submittingRef.current || redirectedRef.current) return;
    redirectedRef.current = true;
    router.replace(resolvePostLoginPath(redirectParam, user.role));
  }, [authLoading, user, router, redirectParam]);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submittingRef.current) return; // one request at a time

    const errors: FieldErrors = {};
    const trimmedEmail = email.trim();
    if (!trimmedEmail) errors.email = 'Enter your email address.';
    else if (!EMAIL_PATTERN.test(trimmedEmail)) errors.email = 'Enter a valid email address, like name@example.com.';
    if (!password) errors.password = 'Enter your password.';
    setFieldErrors(errors);
    setFormError('');
    if (errors.email) { emailRef.current?.focus(); return; }
    if (errors.password) { passwordRef.current?.focus(); return; }

    submittingRef.current = true;
    setSubmitting(true);
    try {
      const res = await login(trimmedEmail, password);
      if (!res.success) {
        setFormError(res.error || 'Invalid email or password.');
        submittingRef.current = false;
        setSubmitting(false);
        return;
      }
      redirectedRef.current = true;
      // Stay in the loading state while the next page opens, so the form cannot be sent twice.
      router.replace(resolvePostLoginPath(redirectParam, res.user?.role));
    } catch {
      setFormError('We could not sign you in right now. Check your connection and try again.');
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const registerHref = carried ? `/register?redirect=${encodeURIComponent(carried)}` : '/register';

  return (
    <>
      <h1 className="auth-heading">Sign into Your Account</h1>
      <p className="auth-subtext">Welcome back! Continue your preparation with 10Q Challenge.</p>

      {forbidden && !formError && (
        <div className="auth-alert auth-alert-info" role="status">
          <Info size={18} aria-hidden="true" />
          <span>That page is for administrators. Sign in with an administrator account to open it.</span>
        </div>
      )}
      {formError && (
        <div className="auth-alert auth-alert-error" role="alert">
          <AlertCircle size={18} aria-hidden="true" />
          <span>{formError}</span>
        </div>
      )}

      <form className="auth-form" method="post" action="#" onSubmit={handleSubmit} noValidate aria-busy={submitting}>
        <div className="auth-field">
          <label className="auth-label" htmlFor="login-email">Email</label>
          <input
            ref={emailRef}
            id="login-email"
            name="email"
            type="email"
            inputMode="email"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="Enter your email address"
            className="auth-input"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-invalid={fieldErrors.email ? true : undefined}
            aria-describedby={fieldErrors.email ? 'login-email-error' : undefined}
            required
          />
          {fieldErrors.email && <p className="auth-field-error" id="login-email-error">{fieldErrors.email}</p>}
        </div>

        <div className="auth-field">
          <label className="auth-label" htmlFor="login-password">Password</label>
          <PasswordInput
            id="login-password"
            name="password"
            autoComplete="current-password"
            placeholder="Enter your password."
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            invalid={Boolean(fieldErrors.password)}
            aria-describedby={fieldErrors.password ? 'login-password-error' : undefined}
            inputRef={passwordRef}
            required
          />
          {fieldErrors.password && <p className="auth-field-error" id="login-password-error">{fieldErrors.password}</p>}
        </div>

        <Link href="/forget-password" className="auth-inline-link auth-forgot">Forgot Password?</Link>

        <button type="submit" className="auth-submit" disabled={!hydrated || submitting} data-pending={submitting ? 'true' : undefined}>
          {submitting ? (
            <>
              <span className="auth-spinner" aria-hidden="true" />
              <span>Signing in…</span>
            </>
          ) : (
            <span>Login</span>
          )}
        </button>
      </form>

      <p className="auth-alt">
        Don&apos;t have an account? <Link href={registerHref}>Sign up</Link>
      </p>
    </>
  );
}
