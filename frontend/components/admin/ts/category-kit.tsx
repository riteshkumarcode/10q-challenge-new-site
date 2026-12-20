'use client';
// Exam-category display helpers shared by the simplified Test Series pages.
import { useState } from 'react';
import { ShieldAlert, ShieldCheck } from 'lucide-react';
import { apiClient } from '@/lib/apiClient';

export type Cfg = { state: 'NOT_CONFIGURED' | 'MISSING' | 'ARCHIVED' | 'UNVERIFIED' | 'VERIFIED'; pattern: any | null };

export const STATE_TEXT: Record<Cfg['state'], string> = {
  NOT_CONFIGURED: 'No exam configuration chosen yet. It needs verification against the official brochure.',
  MISSING: 'The chosen exam configuration no longer exists. Choose another one.',
  ARCHIVED: 'The chosen exam configuration is archived. Choose another one.',
  UNVERIFIED: 'Requires verification: these values have not been checked against the official brochure.',
  VERIFIED: 'Verified against the official source.',
};

export function ConfigBadge({ cfg }: { cfg: Cfg }) {
  if (cfg.state === 'VERIFIED') return <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-black uppercase text-emerald-700"><ShieldCheck className="h-3 w-3" aria-hidden="true" />Verified</span>;
  return <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-black uppercase text-amber-800"><ShieldAlert className="h-3 w-3" aria-hidden="true" />{cfg.state === 'NOT_CONFIGURED' ? 'Not configured' : 'Requires verification'}</span>;
}

export function ConfigSummary({ cfg }: { cfg: Cfg }) {
  const p = cfg.pattern;
  if (!p) return <p className="text-xs text-slate-600">{STATE_TEXT[cfg.state]}</p>;
  const total = p.sections.reduce((m: number, s: any) => m + (s.questionCount || 0), 0);
  return (
    <div className="space-y-1.5 text-xs text-slate-700">
      <div className="font-semibold text-slate-900">{p.name} <span className="font-normal text-slate-500">v{p.version} · {p.status}</span></div>
      <div className="flex flex-wrap gap-x-3 gap-y-1">
        <span>{total} questions</span>
        <span>{p.durationMinutes} min</span>
        {p.totalMarks ? <span>{p.totalMarks} marks</span> : null}
        <span>{p.navigation === 'SEQUENTIAL' ? 'Section by section' : 'Free navigation'}</span>
        {p.bonus.enabled && <span>+{p.bonus.questionCount} bonus{p.bonus.separateTimer ? ' (separate timer)' : ''}</span>}
      </div>
      <div className="flex flex-wrap gap-1">{p.sections.map((s: any) => <span key={s.key} className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px]">{s.name}: {s.questionCount}{s.durationMinutes ? ` · ${s.durationMinutes} min` : ''}</span>)}</div>
      {cfg.state !== 'VERIFIED' && <p className="text-[11px] text-amber-800">{STATE_TEXT[cfg.state]}</p>}
    </div>
  );
}

/** Thumbnail picker: uploads through /api/upload (images only) and reports the stored URL. */
export function ThumbnailInput({ value, onChange, disabled }: { value: string; onChange: (url: string) => void; disabled?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const pick = async (f: File | undefined) => {
    if (!f) return;
    if (!/^image\/(png|jpeg|webp|gif)$/.test(f.type)) { setErr('Choose a JPG, PNG, WEBP or GIF image.'); return; }
    setBusy(true); setErr(null);
    try {
      const fd = new FormData();
      fd.append('file', f);
      const r = await apiClient('/api/upload', { method: 'POST', body: fd });
      const j = await r.json().catch(() => null);
      if (r.ok && j?.success && typeof j.url === 'string') onChange(j.url); else setErr(j?.error || `Upload failed (${r.status}).`);
    } catch { setErr('Network error during upload.'); }
    setBusy(false);
  };
  return (
    <div className="flex flex-wrap items-center gap-3">
      {value ? <img src={value} alt="Series thumbnail" className="h-16 w-28 rounded-lg border border-slate-200 object-cover" /> : <div className="flex h-16 w-28 items-center justify-center rounded-lg border border-dashed border-slate-300 text-[11px] text-slate-400">No image</div>}
      <label className={`inline-flex cursor-pointer items-center rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 ${disabled || busy ? 'pointer-events-none opacity-50' : ''}`}>
        {busy ? 'Uploading…' : value ? 'Replace image' : 'Upload image'}
        <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="sr-only" disabled={disabled || busy} onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
      </label>
      {value && <button type="button" className="text-xs font-bold text-slate-600 underline" disabled={disabled || busy} onClick={() => onChange('')}>Remove</button>}
      {err && <span role="alert" className="text-xs text-red-700">{err}</span>}
    </div>
  );
}
