'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Mail, Upload, FileSpreadsheet, RefreshCw } from 'lucide-react';
import { apiClient } from '@/lib/apiClient';

interface Readiness { enabled: boolean; reason: string | null; provider: string | null; lastCheck: { status: string; error: string | null; checkedAt: string } | null }
interface Invitation { userId: number; fullName: string; email: string; state: string; expiresAt: string; deliveryStatus: string; deliveryError: string | null; deliveryAttempts: number; lastDeliveryAt: string | null }

const label = (s: string) => String(s || '').replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

// Student bulk import with e-mailed password-setup invitations. Disabled until the e-mail
// provider is configured and a test message has been delivered.
export function StudentImportPanel({ canImport, canResend, canTestEmail }: { canImport: boolean; canResend: boolean; canTestEmail: boolean }) {
  const [ready, setReady] = useState<Readiness | null>(null);
  const [csv, setCsv] = useState('');
  const [fileName, setFileName] = useState('');
  const [previewed, setPreviewed] = useState<string | null>(null);
  const [result, setResult] = useState<any>(null);
  const [invites, setInvites] = useState<Invitation[]>([]);
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await apiClient('/api/admin/students/import');
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.success) setReady(j);
      const i = await apiClient(`/api/admin/students/invitations?pageSize=50${filter ? `&status=${filter}` : ''}`);
      const ji = await i.json().catch(() => ({}));
      if (i.ok && ji.success) setInvites(ji.data || []);
    } catch {
      setReady(null);
    }
  }, [filter]);

  useEffect(() => { load(); }, [load]);

  const call = async (key: string, url: string, init?: RequestInit) => {
    setBusy(key);
    setError(null);
    setMessage(null);
    try {
      const res = await apiClient(url, init);
      const j = await res.json().catch(() => ({}));
      return { res, j };
    } finally {
      setBusy(null);
    }
  };

  const testEmail = async () => {
    const { res, j } = await call('test', '/api/admin/settings/email-test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    if (!res.ok || !j.success) setError(j.error || 'The test e-mail failed.'); else setMessage(j.message);
    await load();
  };

  const onFile = async (f: File | undefined) => {
    setResult(null); setPreviewed(null); setError(null);
    if (!f) { setCsv(''); setFileName(''); return; }
    if (!/\.csv$/i.test(f.name)) { setError('Choose a .csv file (columns: fullName, email, mobileNumber, targetExam).'); return; }
    setFileName(f.name);
    setCsv(await f.text());
  };

  const run = async (mode: 'preview' | 'commit') => {
    const { res, j } = await call(mode, '/api/admin/students/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ csv, mode }) });
    if (res.status === 503 || res.status === 403 || res.status === 401) { setError(j.error || 'Not available.'); return; }
    setResult(j);
    setPreviewed(mode === 'preview' && j.success ? csv : null);
    if (mode === 'commit' && j.written) await load();
  };

  const resend = async (inv: Invitation) => {
    const { res, j } = await call(`resend-${inv.userId}`, `/api/admin/students/${inv.userId}/invitation`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    if (!res.ok || !j.success) setError(j.error || 'Could not resend.'); else setMessage(j.message);
    await load();
  };

  const btn = 'px-3 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50';

  return (
    <section aria-labelledby="si-title" className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
      <div>
        <h2 id="si-title" className="text-sm font-bold text-slate-900">Student import (invitations)</h2>
        <p className="text-xs text-slate-600 mt-1">
          Imported students receive an e-mail link to set their own password (single use, valid 24 hours). Accounts stay inactive until then.
          Importing never grants course access.
        </p>
      </div>

      <div className={`p-3 rounded-xl border text-xs ${ready?.enabled ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-amber-50 border-amber-200 text-amber-900'}`} role="status">
        <div className="font-bold">{ready?.enabled ? `Enabled — e-mail provider: ${ready.provider}` : 'Student import is disabled'}</div>
        {!ready?.enabled && ready?.reason && <div className="mt-1">{ready.reason}</div>}
        {ready?.lastCheck && <div className="mt-1">Last test e-mail: {label(ready.lastCheck.status)} on {new Date(ready.lastCheck.checkedAt).toLocaleString('en-IN')}{ready.lastCheck.error ? ` — ${ready.lastCheck.error}` : ''}</div>}
      </div>
      {canTestEmail && (
        <button type="button" className={`${btn} border border-slate-200 bg-white text-slate-700 hover:bg-slate-50`} disabled={busy !== null} onClick={testEmail}>
          <Mail className="w-4 h-4" aria-hidden="true" /> {busy === 'test' ? 'Sending…' : 'Send test e-mail to me'}
        </button>
      )}

      {message && <div role="status" className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold">{message}</div>}
      {error && <div role="alert" className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold">{error}</div>}

      {canImport && ready?.enabled && (
        <div className="space-y-3">
          <div className="flex flex-col sm:flex-row gap-3 sm:items-end">
            <label className="text-xs font-bold text-slate-700 flex-1 min-w-0">
              <span className="block mb-1">CSV file (fullName, email, mobileNumber, targetExam)</span>
              <input type="file" accept=".csv,text/csv" onChange={(e) => onFile(e.target.files?.[0])} className="block w-full text-xs file:mr-3 file:px-3 file:py-2 file:rounded-xl file:border-0 file:bg-slate-100 file:font-bold" />
            </label>
            <div className="flex gap-2">
              <button type="button" className={`${btn} border border-indigo-200 bg-indigo-50 text-indigo-800`} disabled={!csv || busy !== null} onClick={() => run('preview')}><FileSpreadsheet className="w-4 h-4" aria-hidden="true" /> {busy === 'preview' ? 'Checking…' : 'Preview'}</button>
              <button type="button" className={`${btn} bg-indigo-600 text-white hover:bg-indigo-700`} disabled={!csv || previewed !== csv || busy !== null} onClick={() => run('commit')}><Upload className="w-4 h-4" aria-hidden="true" /> {busy === 'commit' ? 'Importing…' : 'Import and send invitations'}</button>
            </div>
          </div>
          {fileName && <p className="text-[11px] text-slate-500">Selected: {fileName}</p>}
          {result && (
            <div className="space-y-2" aria-live="polite">
              <div className={`p-3 rounded-xl border text-xs font-semibold ${result.success ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-amber-50 border-amber-200 text-amber-900'}`}>{result.message || result.error}</div>
              {Array.isArray(result.errors) && result.errors.length > 0 && (
                <ul className="text-xs text-slate-800 border border-slate-200 rounded-xl divide-y divide-slate-100 max-h-60 overflow-y-auto">
                  {result.errors.map((e: any, i: number) => <li key={i} className="px-3 py-1.5"><span className="font-mono">Line {e.line}</span>: {e.error}</li>)}
                </ul>
              )}
            </div>
          )}
        </div>
      )}

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-bold text-slate-900">Invitations</h3>
          <label className="sr-only" htmlFor="inv-filter">Invitation status</label>
          <select id="inv-filter" value={filter} onChange={(e) => setFilter(e.target.value)} className="px-2 py-1.5 rounded-lg border border-slate-200 text-xs bg-white">
            <option value="">All</option>
            <option value="PENDING">Pending</option>
            <option value="FAILED">Delivery failed</option>
            <option value="ACCEPTED">Accepted</option>
          </select>
        </div>
        {invites.length === 0 ? (
          <p className="text-xs text-slate-500">No invitations yet.</p>
        ) : (
          <div className="relative overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-[11px] font-bold text-slate-600 uppercase tracking-wider">
                <tr><th scope="col" className="py-2 px-3">Student</th><th scope="col" className="py-2 px-3">State</th><th scope="col" className="py-2 px-3">Delivery</th><th scope="col" className="py-2 px-3 text-right">Action</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {invites.map((inv) => (
                  <tr key={inv.userId}>
                    <td className="py-2 px-3"><div className="font-bold text-slate-900">{inv.fullName}</div><div className="text-slate-500">{inv.email}</div></td>
                    <td className="py-2 px-3 text-slate-700">{label(inv.state)}{inv.state === 'PENDING' && <div className="text-[10px] text-slate-500">Expires {new Date(inv.expiresAt).toLocaleString('en-IN')}</div>}</td>
                    <td className="py-2 px-3 text-slate-700">{label(inv.deliveryStatus)} ({inv.deliveryAttempts}){inv.deliveryError && <div className="text-[10px] text-rose-700">{inv.deliveryError}</div>}</td>
                    <td className="py-2 px-3 text-right">
                      {canResend && inv.state !== 'ACCEPTED' && ready?.enabled && (
                        <button type="button" className={`${btn} border border-slate-200 bg-white text-slate-700 hover:bg-slate-50`} disabled={busy !== null} onClick={() => resend(inv)}>
                          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" /> {busy === `resend-${inv.userId}` ? '…' : 'Resend'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
