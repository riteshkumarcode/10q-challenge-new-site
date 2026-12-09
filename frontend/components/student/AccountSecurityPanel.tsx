'use client';

// Account security for students: change password, signed-in devices, e-mail verification.
// Every state shown comes from the server; e-mail delivery is reported exactly as the API reports it.
import React, { useCallback, useEffect, useState } from 'react';
import { apiClient } from '@/lib/apiClient';
import { KeyRound, MonitorSmartphone, MailCheck, Loader2 } from 'lucide-react';

type SessionRow = { handle: string; current: boolean; createdAt: string; expiresAt: string; ipAddress: string | null; userAgent: string | null };
type Verify = { schemaReady: boolean; verified: boolean | null; verifiedAt: string | null };

const card = 'bg-white rounded-2xl border border-[#E7E3F5] p-5 sm:p-6 space-y-4';
const input = 'w-full px-3 py-2.5 rounded-xl border border-[#E7E3F5] text-sm focus:outline-none focus:ring-2 focus:ring-[#5034EB]/30';
const btn = 'inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#5034EB] hover:bg-[#432bc4] text-white font-bold text-xs disabled:opacity-50';

export default function AccountSecurityPanel() {
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [pwBusy, setPwBusy] = useState(false);
  const [pwMsg, setPwMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [sessions, setSessions] = useState<SessionRow[] | null>(null);
  const [sessMsg, setSessMsg] = useState<string | null>(null);
  const [verify, setVerify] = useState<Verify | null>(null);
  const [verifyMsg, setVerifyMsg] = useState<string | null>(null);
  const [verifyBusy, setVerifyBusy] = useState(false);

  const loadSessions = useCallback(async () => {
    const res = await apiClient('/api/auth/sessions');
    const d = await res.json().catch(() => ({}));
    setSessions(res.ok && d.success ? d.data : []);
  }, []);
  const loadVerify = useCallback(async () => {
    const res = await apiClient('/api/auth/verify-email/request');
    const d = await res.json().catch(() => ({}));
    if (res.ok && d.success) setVerify(d.data);
  }, []);
  useEffect(() => { loadSessions(); loadVerify(); }, [loadSessions, loadVerify]);

  const changePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwMsg(null);
    if (next !== confirm) { setPwMsg({ ok: false, text: 'The new passwords do not match.' }); return; }
    setPwBusy(true);
    try {
      const res = await apiClient('/api/auth/change-password', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ currentPassword: cur, newPassword: next }) });
      const d = await res.json().catch(() => ({}));
      if (res.ok && d.success) { setPwMsg({ ok: true, text: d.message }); setCur(''); setNext(''); setConfirm(''); loadSessions(); }
      else setPwMsg({ ok: false, text: d.error || 'Password could not be changed.' });
    } finally { setPwBusy(false); }
  };

  const revoke = async (handle: string) => {
    setSessMsg(null);
    const res = await apiClient('/api/auth/sessions', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ handle }) });
    const d = await res.json().catch(() => ({}));
    setSessMsg(res.ok && d.success ? `Signed out ${d.revoked} session(s).` : d.error || 'Could not sign out the session.');
    loadSessions();
  };

  const requestVerification = async () => {
    setVerifyBusy(true); setVerifyMsg(null);
    try {
      const res = await apiClient('/api/auth/verify-email/request', { method: 'POST' });
      const d = await res.json().catch(() => ({}));
      setVerifyMsg(d.message || d.error || 'Request failed.');
      loadVerify();
    } finally { setVerifyBusy(false); }
  };

  return (
    <div className="space-y-5 mt-6">
      <form onSubmit={changePassword} className={card}>
        <h3 className="font-extrabold text-[#17152A] flex items-center gap-2"><KeyRound size={18} /> Change password</h3>
        <div className="grid sm:grid-cols-3 gap-3">
          <input type="password" autoComplete="current-password" placeholder="Current password" className={input} value={cur} onChange={(e) => setCur(e.target.value)} required />
          <input type="password" autoComplete="new-password" placeholder="New password" className={input} value={next} onChange={(e) => setNext(e.target.value)} required />
          <input type="password" autoComplete="new-password" placeholder="Confirm new password" className={input} value={confirm} onChange={(e) => setConfirm(e.target.value)} required />
        </div>
        {pwMsg && <p className={`text-xs font-semibold ${pwMsg.ok ? 'text-[#13955A]' : 'text-[#E5484D]'}`}>{pwMsg.text}</p>}
        <button type="submit" disabled={pwBusy} className={btn}>{pwBusy && <Loader2 size={14} className="animate-spin" />} Update password</button>
        <p className="text-[11px] text-[#6E6990]">Changing your password signs you out on every other device.</p>
      </form>

      <div className={card}>
        <div className="flex items-center justify-between gap-3">
          <h3 className="font-extrabold text-[#17152A] flex items-center gap-2"><MonitorSmartphone size={18} /> Signed-in devices</h3>
          {sessions && sessions.length > 1 && <button type="button" onClick={() => revoke('others')} className="text-xs font-bold text-[#E5484D]">Sign out all other devices</button>}
        </div>
        {!sessions ? <Loader2 size={16} className="animate-spin" /> : (
          <ul className="divide-y divide-[#F0EDF9]">
            {sessions.map((s) => (
              <li key={s.handle} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                <div className="min-w-0">
                  <p className="font-semibold text-[#17152A] truncate">{s.userAgent || 'Unknown device'}{s.current && <span className="ml-2 text-[#13955A]">(this device)</span>}</p>
                  <p className="text-[#6E6990]">Signed in {new Date(s.createdAt).toLocaleString()}{s.ipAddress && s.ipAddress !== 'direct' ? ` · ${s.ipAddress}` : ''}</p>
                </div>
                {!s.current && <button type="button" onClick={() => revoke(s.handle)} className="shrink-0 font-bold text-[#E5484D]">Sign out</button>}
              </li>
            ))}
          </ul>
        )}
        {sessMsg && <p className="text-xs text-[#6E6990]">{sessMsg}</p>}
      </div>

      <div className={card}>
        <h3 className="font-extrabold text-[#17152A] flex items-center gap-2"><MailCheck size={18} /> E-mail verification</h3>
        {!verify ? <Loader2 size={16} className="animate-spin" /> : !verify.schemaReady ? (
          <p className="text-xs text-[#6E6990]">E-mail verification is not available yet.</p>
        ) : verify.verified ? (
          <p className="text-xs font-semibold text-[#13955A]">Your e-mail address is verified{verify.verifiedAt ? ` (since ${new Date(verify.verifiedAt).toLocaleDateString()})` : ''}.</p>
        ) : (
          <div className="space-y-2">
            <p className="text-xs text-[#6E6990]">Your e-mail address is not verified yet.</p>
            <button type="button" onClick={requestVerification} disabled={verifyBusy} className={btn}>{verifyBusy && <Loader2 size={14} className="animate-spin" />} Send verification link</button>
          </div>
        )}
        {verifyMsg && <p className="text-xs text-[#6E6990]">{verifyMsg}</p>}
      </div>
    </div>
  );
}
