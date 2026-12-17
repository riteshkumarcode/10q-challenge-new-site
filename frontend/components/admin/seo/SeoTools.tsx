'use client';

import React from 'react';

// Shared SEO helpers for admin editors: character counters with recommended ranges and a
// search-result preview. Display only; nothing here changes stored values.

export const SEO_LIMITS = { title: { min: 30, max: 60 }, description: { min: 70, max: 160 } };

export function CharCount({ value, min, max }: { value: string; min: number; max: number }) {
  const n = (value || '').length;
  const tone = n === 0 ? 'text-slate-400' : n < min ? 'text-amber-700' : n > max ? 'text-red-700' : 'text-emerald-700';
  const hint = n === 0 ? '' : n < min ? ' · short' : n > max ? ' · may be cut off' : ' · good';
  return <span className={`text-[10px] font-bold ${tone}`} aria-live="polite">{n}/{max}{hint}</span>;
}

/** Text input with a label, character counter and the value used when left empty. */
export function SeoTextField({
  label, value, onChange, limit, fallback, multiline = false, id, error,
}: {
  label: string; value: string; onChange: (v: string) => void; limit: { min: number; max: number };
  fallback?: string | null; multiline?: boolean; id: string; error?: string | null;
}) {
  const cls = `w-full rounded-lg border px-3 py-2 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-[#1455C0]/20 ${error ? 'border-red-400' : 'border-slate-300 focus:border-[#1455C0]'}`;
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="text-[11px] font-bold text-slate-600">{label}</label>
        <CharCount value={value || fallback || ''} min={limit.min} max={limit.max} />
      </div>
      {multiline ? (
        <textarea id={id} rows={3} className={cls} value={value} placeholder={fallback || ''} onChange={(e) => onChange(e.target.value)} aria-invalid={!!error} />
      ) : (
        <input id={id} className={cls} value={value} placeholder={fallback || ''} onChange={(e) => onChange(e.target.value)} aria-invalid={!!error} />
      )}
      {fallback && !value && <p className="text-[10px] text-slate-500">Empty: the current value shown in grey is kept.</p>}
      {error && <p className="text-[10px] font-semibold text-red-700">{error}</p>}
    </div>
  );
}

/** Approximation of a search-engine result for the page. */
export function SerpPreview({ title, description, url }: { title: string; description: string; url: string }) {
  const t = title.length > 62 ? `${title.slice(0, 60)}…` : title;
  const d = description.length > 162 ? `${description.slice(0, 160)}…` : description;
  let crumb = url;
  try {
    const u = new URL(url);
    crumb = `${u.hostname}${u.pathname.split('/').filter(Boolean).map((p) => ` › ${p}`).join('')}`;
  } catch {}
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4" aria-label="Search result preview">
      <p className="mb-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">Search result preview</p>
      <p className="truncate text-[12px] text-slate-600">{crumb}</p>
      <p className="mt-0.5 text-[17px] leading-snug text-[#1a0dab]">{t || 'Page title'}</p>
      <p className="mt-1 text-[13px] leading-snug text-slate-600">{d || 'Add a meta description to control the text shown here.'}</p>
    </div>
  );
}
