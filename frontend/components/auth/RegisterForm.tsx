'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertCircle, Check, CheckCircle2, Circle } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { carriedReturnPath, resolvePostLoginPath } from '@/lib/auth/safe-redirect';
import {
  DEFAULT_TARGET_EXAM,
  EXAM_CYCLE_YEAR,
  NAME_MAX,
  NAME_MIN,
  TARGET_EXAMS,
  checkMobileNumber,
  passwordChecks,
} from '@/lib/auth/registration-fields';
import PasswordInput from './PasswordInput';
import { useHydrated } from './useHydrated';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type Field = 'fullName' | 'email' | 'mobile' | 'password' | 'confirm';
type FieldErrors = Partial<Record<Field, string>>;
const ORDER: Field[] = ['fullName', 'email', 'mobile', 'password', 'confirm'];

export default function RegisterForm({ redirectParam }: { redirectParam: string | null }) {
  const router = useRouter();
  const carried = carriedReturnPath(redirectParam);

  const { register, user, isLoading: authLoading } = useAuth();

  const hydrated = useHydrated();
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [mobile, setMobile] = useState('');
  const [targetExam, setTargetExam] = useState<string>(DEFAULT_TARGET_EXAM);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState('');
  const [duplicate, setDuplicate] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [created, setCreated] = useState(false);

  const submittingRef = useRef(false);
  const redirectedRef = useRef(false);
  const refs = {
    fullName: useRef<HTMLInputElement>(null),
    email: useRef<HTMLInputElement>(null),
    mobile: useRef<HTMLInputElement>(null),
    password: useRef<HTMLInputElement>(null),
    confirm: useRef<HTMLInputElement>(null),
  };

  // A visitor who is already signed in does not need a new account.
  useEffect(() => {
    if (authLoading || !user || submittingRef.current || redirectedRef.current) return;
    redirectedRef.current = true;
    router.replace(resolvePostLoginPath(redirectParam, user.role));
  }, [authLoading, user, router, redirectParam]);

  const checks = passwordChecks(password);

  const validate = (): FieldErrors => {
    const errors: FieldErrors = {};
    const name = fullName.trim();
    if (name.length < NAME_MIN) errors.fullName = 'Enter your full name (at least 2 characters).';
    else if (name.length > NAME_MAX) errors.fullName = 'Your name can be at most 100 characters.';
    const mail = email.trim();
    if (!mail) errors.email = 'Enter your email address.';
    else if (!EMAIL_PATTERN.test(mail)) errors.email = 'Enter a valid email address, like name@example.com.';
    if (!mobile.trim()) errors.mobile = 'Enter your mobile number.';
    else {
      const m = checkMobileNumber(mobile);
      if (!m.valid) errors.mobile = m.reason;
    }
    if (!password) errors.password = 'Create a password.';
    else if (!(checks.length && checks.letter && checks.number)) {
      errors.password = 'Use 8 to 128 characters with at least one letter and one number.';
    }
    if (!confirm) errors.confirm = 'Enter your password again.';
    else if (confirm !== password) errors.confirm = 'The two passwords do not match.';
    return errors;
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submittingRef.current) return;

    const errors = validate();
    setFieldErrors(errors);
    setFormError('');
    setDuplicate(false);
    const first = ORDER.find((f) => errors[f]);
    if (first) { refs[first].current?.focus(); return; }

    submittingRef.current = true;
    setSubmitting(true);
    try {
      const res = await register({
        fullName: fullName.trim(),
        email: email.trim(),
        mobileNumber: mobile.trim(),
        password,
        confirmPassword: confirm,
        targetExam,
      });
      if (!res.success) {
        const message = res.error || 'Your account could not be created. Check your details and try again.';
        setFormError(message);
        setDuplicate(/already exists/i.test(message));
        submittingRef.current = false;
        setSubmitting(false);
        return;
      }
      redirectedRef.current = true;
      setCreated(true);
      router.replace(resolvePostLoginPath(redirectParam, res.user?.role));
    } catch {
      setFormError('We could not create your account right now. Check your connection and try again.');
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const loginHref = carried ? `/login?redirect=${encodeURIComponent(carried)}` : '/login';

  if (created) {
    return (
      <>
        <h1 className="auth-heading">Create Your Student Account</h1>
        <div className="auth-done" role="status">
          <span className="auth-done-icon"><CheckCircle2 size={30} aria-hidden="true" /></span>
          <h2>Your account is ready</h2>
          <p>Welcome to 10Q Challenge! Taking you to {carried && carried.startsWith('/checkout') ? 'checkout' : 'your dashboard'}…</p>
        </div>
      </>
    );
  }

  const errorProps = (field: Field, id: string) => ({
    'aria-invalid': fieldErrors[field] ? true : undefined,
    'aria-describedby': fieldErrors[field] ? `${id}-error` : undefined,
  });

  return (
    <>
      <h1 className="auth-heading">Create Your Student Account</h1>
      <p className="auth-subtext">Join 10Q Challenge and start your preparation journey.</p>

      {formError && (
        <div className="auth-alert auth-alert-error" role="alert">
          <AlertCircle size={18} aria-hidden="true" />
          <span>
            {formError}
            {duplicate && (
              <>
                {' '}<Link href={loginHref} className="auth-alert-link">Sign in</Link> or{' '}
                <Link href="/forget-password" className="auth-alert-link">reset your password</Link>.
              </>
            )}
          </span>
        </div>
      )}

      <form className="auth-form" method="post" action="#" onSubmit={handleSubmit} noValidate aria-busy={submitting}>
        <div className="auth-field">
          <label className="auth-label" htmlFor="reg-name">Full Name</label>
          <input
            ref={refs.fullName}
            id="reg-name"
            name="name"
            type="text"
            autoComplete="name"
            placeholder="Enter your full name"
            className="auth-input"
            maxLength={NAME_MAX}
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            required
            {...errorProps('fullName', 'reg-name')}
          />
          {fieldErrors.fullName && <p className="auth-field-error" id="reg-name-error">{fieldErrors.fullName}</p>}
        </div>

        <div className="auth-field">
          <label className="auth-label" htmlFor="reg-email">Email</label>
          <input
            ref={refs.email}
            id="reg-email"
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
            required
            {...errorProps('email', 'reg-email')}
          />
          {fieldErrors.email && <p className="auth-field-error" id="reg-email-error">{fieldErrors.email}</p>}
        </div>

        <div className="auth-row auth-row-2">
          <div className="auth-field">
            <label className="auth-label" htmlFor="reg-mobile">Mobile Number</label>
            <input
              ref={refs.mobile}
              id="reg-mobile"
              name="tel"
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              placeholder="Enter your mobile number"
              className="auth-input"
              maxLength={24}
              value={mobile}
              onChange={(e) => setMobile(e.target.value)}
              required
              {...errorProps('mobile', 'reg-mobile')}
            />
            {fieldErrors.mobile && <p className="auth-field-error" id="reg-mobile-error">{fieldErrors.mobile}</p>}
          </div>

          <div className="auth-field">
            <label className="auth-label" htmlFor="reg-exam">Target Exam</label>
            <select
              id="reg-exam"
              name="targetExam"
              className="auth-select"
              value={targetExam}
              onChange={(e) => setTargetExam(e.target.value)}
            >
              {TARGET_EXAMS.map((exam) => (
                <option key={exam.value} value={exam.value}>{`${exam.label} ${EXAM_CYCLE_YEAR}`}</option>
              ))}
            </select>
          </div>
        </div>

        <div className="auth-field">
          <label className="auth-label" htmlFor="reg-password">Password</label>
          <PasswordInput
            id="reg-password"
            name="new-password"
            autoComplete="new-password"
            placeholder="Create a password"
            maxLength={128}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            invalid={Boolean(fieldErrors.password)}
            aria-describedby={`reg-password-rules${fieldErrors.password ? ' reg-password-error' : ''}`}
            inputRef={refs.password}
            required
          />
          <ul className="auth-checks" id="reg-password-rules" aria-label="Password requirements">
            <Rule ok={checks.length}>At least 8 characters</Rule>
            <Rule ok={checks.letter}>One letter</Rule>
            <Rule ok={checks.number}>One number</Rule>
          </ul>
          {fieldErrors.password && <p className="auth-field-error" id="reg-password-error">{fieldErrors.password}</p>}
        </div>

        <div className="auth-field">
          <label className="auth-label" htmlFor="reg-confirm">Confirm Password</label>
          <PasswordInput
            id="reg-confirm"
            name="confirm-password"
            autoComplete="new-password"
            placeholder="Enter your password again"
            maxLength={128}
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            invalid={Boolean(fieldErrors.confirm)}
            aria-describedby={fieldErrors.confirm ? 'reg-confirm-error' : undefined}
            inputRef={refs.confirm}
            required
          />
          {fieldErrors.confirm && <p className="auth-field-error" id="reg-confirm-error">{fieldErrors.confirm}</p>}
        </div>

        <button type="submit" className="auth-submit" disabled={!hydrated || submitting} data-pending={submitting ? 'true' : undefined}>
          {submitting ? (
            <>
              <span className="auth-spinner" aria-hidden="true" />
              <span>Creating your account…</span>
            </>
          ) : (
            <span>Create Account</span>
          )}
        </button>
      </form>

      <p className="auth-alt">
        Already have an account? <Link href={loginHref}>Login</Link>
      </p>
    </>
  );
}

function Rule({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  return (
    <li data-ok={ok ? 'true' : 'false'}>
      {ok ? <Check size={15} aria-hidden="true" /> : <Circle size={13} aria-hidden="true" />}
      <span>{children}</span>
      <span className="auth-sr-only">{ok ? ' (met)' : ' (not met yet)'}</span>
    </li>
  );
}
