'use client';
// Shared building blocks for the Test Series platform admin pages (/admin/test-series/*).
import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { apiClient } from '@/lib/apiClient';

export const inp = 'w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-900 focus:border-[#1455C0] focus:outline-none focus:ring-2 focus:ring-[#1455C0]/20 disabled:bg-slate-100 disabled:text-slate-500';
export const btn = 'inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-50';
export const btnPrimary = `${btn} bg-[#1455C0] text-white hover:bg-[#0f4399]`;
export const btnGhost = `${btn} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`;
export const btnDanger = `${btn} border border-red-200 bg-white text-red-700 hover:bg-red-50`;
export const card = 'rounded-xl border border-slate-200 bg-white p-4 shadow-sm';
export const th = 'px-3 py-2 text-left text-[11px] font-black uppercase tracking-wider text-slate-500';
export const td = 'px-3 py-2 align-top text-sm text-slate-800';

export type ApiResult<T> = { ok: true; data: T; body: any } | { ok: false; error: string; details?: string[]; status: number };

/** JSON call through the CSRF-aware client. Never reports success unless the server said so. */
export async function call<T = any>(method: string, url: string, body?: unknown): Promise<ApiResult<T>> {
  try {
    const r = await apiClient(url, { method, headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined, body: body !== undefined ? JSON.stringify(body) : undefined, cache: 'no-store' });
    const j = await r.json().catch(() => null);
    if (r.ok && j?.success) return { ok: true, data: j.data as T, body: j };
    return { ok: false, error: j?.error || `Request failed (${r.status}).`, details: j?.details, status: r.status };
  } catch {
    return { ok: false, error: 'Network error. Check your connection and try again.', status: 0 };
  }
}

export function useLoad<T>(url: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [body, setBody] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(!!url);
  const reload = useCallback(async () => {
    if (!url) return;
    setLoading(true);
    const r = await call<T>('GET', url);
    if (r.ok) { setData(r.data); setBody(r.body); setError(null); } else setError(r.error);
    setLoading(false);
  }, [url]);
  useEffect(() => { reload(); }, [reload]);
  return { data, body, error, loading, reload, setData };
}

/**
 * The primary Test Series sections. Older configuration screens stay available (linked from Exam
 * Categories → Advanced) and highlight the section they belong to.
 */
export const TS_NAV = [
  { href: '/admin/test-series/categories', label: 'Exam Categories', also: ['/admin/test-series/patterns', '/admin/test-series/marking-schemes'] },
  { href: '/admin/test-series/series', label: 'Test Series', also: ['/admin/test-series/library', '/admin/test-series/overview', '/admin/test-series/pages', '/admin/test-series/sales', '/admin/test-series/create-test', '/admin/test-series/tests', '/admin/test-series/assign', '/admin/test-series/imports'] },
  { href: '/admin/test-series/chapter-library', label: 'Chapter Library', also: [] as string[] },
  { href: '/admin/test-series/results', label: 'Results & Reports', also: ['/admin/test-series/attempts', '/admin/test-series/analytics'] },
];
/** Shown under "Test Series". */
export const TS_SERIES_NAV = [
  { href: '/admin/test-series/series/new', label: 'Create Test Series', exact: true },
  { href: '/admin/test-series/series', label: 'Manage Test Series', exact: false },
  { href: '/admin/test-series/create-test', label: 'Add / Edit Mock Tests', exact: false, also: ['/admin/test-series/tests'] },
  { href: '/admin/test-series/imports', label: 'Excel Question Imports', exact: false },
  { href: '/admin/questions', label: 'Question Bank', exact: false },
];

export function TsHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: React.ReactNode }) {
  const path = usePathname() || '';
  const under = (h: string) => path === h || path.startsWith(h + '/');
  const active = (n: (typeof TS_NAV)[number]) => under(n.href) || n.also.some(under);
  return (
    <div className="space-y-3">
      <nav aria-label="Test Series sections" className="-mx-1 flex gap-1 overflow-x-auto pb-1">
        {TS_NAV.map((n) => (
          <Link key={n.href} href={n.href} aria-current={active(n) ? 'page' : undefined}
            className={`whitespace-nowrap rounded-full px-3 py-1.5 text-[11px] font-bold ${active(n) ? 'bg-[#172B4D] text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}>
            {n.label}
          </Link>
        ))}
      </nav>
      {active(TS_NAV.find((n) => n.href === '/admin/test-series/series')!) && (
        <nav aria-label="Test Series menu" className="-mx-1 -mt-1 flex gap-1 overflow-x-auto pb-1">
          {TS_SERIES_NAV.map((n) => {
            const on = n.exact ? path === n.href : (under(n.href) && !(n.href === '/admin/test-series/series' && path === '/admin/test-series/series/new')) || ((n as any).also || []).some(under);
            return <Link key={n.href} href={n.href} aria-current={on ? 'page' : undefined} className={`whitespace-nowrap rounded-md px-2.5 py-1 text-[11px] font-bold ${on ? 'bg-[#1455C0]/10 text-[#1455C0]' : 'text-slate-600 hover:bg-slate-100'}`}>{n.label}</Link>;
          })}
        </nav>
      )}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-xl font-black text-[#172B4D]">{title}</h1>
          {subtitle && <p className="mt-0.5 max-w-3xl text-xs text-slate-600">{subtitle}</p>}
        </div>
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </div>
    </div>
  );
}

const PILL: Record<string, string> = {
  Published: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  Active: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  ACTIVE: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  COMPLETED: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  VERIFIED: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  PROVISIONAL: 'bg-amber-50 text-amber-800 border-amber-200',
  PENDING_VERIFICATION: 'bg-amber-50 text-amber-800 border-amber-200',
  RETIRED: 'bg-slate-100 text-slate-600 border-slate-200',
  Draft: 'bg-amber-50 text-amber-800 border-amber-200',
  IN_PROGRESS: 'bg-sky-50 text-sky-700 border-sky-200',
  UNVERIFIED: 'bg-amber-50 text-amber-800 border-amber-200',
  Archived: 'bg-slate-100 text-slate-600 border-slate-200',
  INACTIVE: 'bg-slate-100 text-slate-600 border-slate-200',
  ABANDONED: 'bg-slate-100 text-slate-600 border-slate-200',
};
export function Pill({ v, label }: { v: string; label?: string }) {
  return <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-black uppercase tracking-wide ${PILL[v] || 'bg-slate-50 text-slate-700 border-slate-200'}`}>{label || v.replace('_', ' ')}</span>;
}

export function Notice({ kind = 'info', children, onClose }: { kind?: 'info' | 'error' | 'success' | 'warn'; children: React.ReactNode; onClose?: () => void }) {
  const c = { info: 'border-sky-200 bg-sky-50 text-sky-900', error: 'border-red-200 bg-red-50 text-red-800', success: 'border-emerald-200 bg-emerald-50 text-emerald-800', warn: 'border-amber-200 bg-amber-50 text-amber-900' }[kind];
  return (
    <div role={kind === 'error' ? 'alert' : 'status'} className={`flex items-start justify-between gap-3 rounded-lg border px-3 py-2 text-xs ${c}`}>
      <div className="min-w-0">{children}</div>
      {onClose && <button type="button" onClick={onClose} className="shrink-0 font-bold opacity-70 hover:opacity-100" aria-label="Dismiss">×</button>}
    </div>
  );
}

/** Result banner for a call: error (with details) or success text. */
export function useFlash() {
  const [flash, setFlash] = useState<{ kind: 'error' | 'success'; text: string; details?: string[] } | null>(null);
  const node = flash ? (
    <Notice kind={flash.kind} onClose={() => setFlash(null)}>
      <p className="font-semibold">{flash.text}</p>
      {flash.details && flash.details.length > 1 && <ul className="mt-1 list-disc pl-4">{flash.details.slice(0, 12).map((d, i) => <li key={i}>{d}</li>)}</ul>}
    </Notice>
  ) : null;
  const fromResult = (r: ApiResult<any>, okText: string) => {
    if (r.ok) setFlash({ kind: 'success', text: okText });
    else setFlash({ kind: 'error', text: r.error, details: r.details });
    return r.ok;
  };
  return { flash, setFlash, node, fromResult };
}

export function Field({ label, hint, children, htmlFor }: { label: string; hint?: string; children: React.ReactNode; htmlFor?: string }) {
  return (
    <label className="block space-y-1" htmlFor={htmlFor}>
      <span className="text-[11px] font-bold text-slate-600">{label}</span>
      {children}
      {hint && <span className="block text-[11px] text-slate-500">{hint}</span>}
    </label>
  );
}

export function Loading({ text = 'Loading…' }: { text?: string }) {
  return <div className="py-10 text-center text-sm text-slate-500" role="status">{text}</div>;
}

export const fmtDate = (s?: string | null) => (s ? new Date(s).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');
export const fmtDay = (s?: string | null) => (s ? new Date(s).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' }) : '—');
export const SALE_LABEL: Record<string, string> = { COURSE: 'B · Course bundle', STANDALONE: 'A · Independent', BOTH: 'C · Both', FREE: 'Free' };

export function confirmAction(text: string) {
  return typeof window !== 'undefined' && window.confirm(text);
}
