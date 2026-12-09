'use client';

import React, { Suspense, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ArrowRight, CheckCircle2, KeyRound } from 'lucide-react';

function ResetPasswordForm() {
  const token = useSearchParams().get('token') || '';
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password !== confirm) { setError('The two passwords do not match.'); return; }
    setBusy(true);
    try {
      const res = await fetch('/api/auth/password-reset/confirm', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, password }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.success) throw new Error(j.error || 'Your password could not be reset.');
      setDone(true);
    } catch (err: any) {
      setError(err.message || 'Your password could not be reset.');
    } finally {
      setBusy(false);
    }
  };

  const input = 'w-full px-4 py-2.5 rounded-xl border border-[#E7E3F5] text-sm focus:outline-none focus:border-[#3F328A]';

  return (
    <div className="w-full max-w-md bg-white rounded-3xl p-8 sm:p-10 border border-[#E7E3F5] shadow-xl space-y-6">
      <div className="text-center space-y-2">
        <h1 className="text-2xl sm:text-3xl font-extrabold text-[#17152A] tracking-tight">Reset Your Password</h1>
        <p className="text-xs sm:text-sm text-[#6E6990]">Choose a new password for your 10Q Challenge account. You will be signed out everywhere.</p>
      </div>
      {done ? (
        <div className="py-6 text-center space-y-4" role="status">
          <div className="w-14 h-14 rounded-full bg-[#E8FAF0] text-[#20D66B] flex items-center justify-center mx-auto"><CheckCircle2 size={32} /></div>
          <h2 className="text-lg font-bold text-[#17152A]">Your password has been reset</h2>
          <Link href="/login" className="inline-flex items-center gap-1.5 text-sm font-bold text-[#3F328A] hover:underline">Log in <ArrowRight size={14} /></Link>
        </div>
      ) : !token ? (
        <p role="alert" className="text-sm text-[#B4232C] text-center">This link is incomplete. Open the link from your password reset e-mail again.</p>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <label className="block text-xs font-semibold text-[#17152A]">New password
            <input type="password" required minLength={8} maxLength={128} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} className={`${input} mt-1.5`} />
          </label>
          <label className="block text-xs font-semibold text-[#17152A]">Confirm password
            <input type="password" required minLength={8} maxLength={128} autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} className={`${input} mt-1.5`} />
          </label>
          {error && <p role="alert" className="text-xs font-semibold text-[#B4232C]">{error}</p>}
          <button type="submit" disabled={busy} className="w-full py-3.5 rounded-xl bg-[#3F328A] hover:bg-[#2D246B] text-white font-bold text-sm transition-all flex items-center justify-center gap-2 shadow-md disabled:opacity-50">
            <KeyRound size={16} aria-hidden="true" /> {busy ? 'Saving…' : 'Reset password'}
          </button>
        </form>
      )}
    </div>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={null}>
      <ResetPasswordForm />
    </Suspense>
  );
}
