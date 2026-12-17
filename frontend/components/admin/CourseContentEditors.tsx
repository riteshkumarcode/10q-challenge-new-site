'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Plus, Search, Trash2, X } from 'lucide-react';
import { apiClient } from '@/lib/apiClient';

const inputClass =
  'w-full px-3 py-2 text-xs border border-[#CBD5E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1455C0]';
const iconButtonClass =
  'p-1.5 rounded-md text-slate-500 hover:text-[#1455C0] hover:bg-blue-50 disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-slate-500 transition-colors';

function move<T>(list: T[], from: number, to: number): T[] {
  if (to < 0 || to >= list.length) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

// -----------------------------------------------------------------------------
// "What's Included in this Batch" — ordered list of admin-entered items
// -----------------------------------------------------------------------------
export function BatchInclusionsEditor({ value, onChange }: { value: string[]; onChange: (next: string[]) => void }) {
  const [draft, setDraft] = useState('');
  const items = Array.isArray(value) ? value : [];

  const add = () => {
    const t = draft.replace(/\s+/g, ' ').trim();
    if (!t) return;
    if (items.some((i) => i.toLowerCase() === t.toLowerCase())) {
      setDraft('');
      return;
    }
    onChange([...items, t]);
    setDraft('');
  };

  return (
    <div className="space-y-2">
      {items.length > 0 ? (
        <ol className="space-y-1.5" aria-label="Batch inclusions">
          {items.map((item, idx) => (
            <li key={idx} className="flex items-center gap-1.5">
              <span className="w-6 text-[11px] font-bold text-slate-400 text-right shrink-0">{idx + 1}.</span>
              <input
                type="text"
                value={item}
                maxLength={200}
                aria-label={`Inclusion ${idx + 1}`}
                onChange={(e) => onChange(items.map((v, i) => (i === idx ? e.target.value : v)))}
                onBlur={() => {
                  const t = item.replace(/\s+/g, ' ').trim();
                  if (!t) onChange(items.filter((_, i) => i !== idx));
                  else if (t !== item) onChange(items.map((v, i) => (i === idx ? t : v)));
                }}
                className={inputClass}
              />
              <button type="button" className={iconButtonClass} disabled={idx === 0} onClick={() => onChange(move(items, idx, idx - 1))} aria-label={`Move inclusion ${idx + 1} up`} title="Move up">
                <ArrowUp size={14} />
              </button>
              <button type="button" className={iconButtonClass} disabled={idx === items.length - 1} onClick={() => onChange(move(items, idx, idx + 1))} aria-label={`Move inclusion ${idx + 1} down`} title="Move down">
                <ArrowDown size={14} />
              </button>
              <button type="button" className="p-1.5 rounded-md text-slate-500 hover:text-red-600 hover:bg-red-50 transition-colors" onClick={() => onChange(items.filter((_, i) => i !== idx))} aria-label={`Remove inclusion ${idx + 1}`} title="Remove">
                <Trash2 size={14} />
              </button>
            </li>
          ))}
        </ol>
      ) : (
        <p className="text-[11px] text-slate-500">No inclusions yet. The section is hidden on the course page until you add one.</p>
      )}
      <div className="flex items-center gap-2">
        <input
          type="text"
          value={draft}
          maxLength={200}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              add();
            }
          }}
          placeholder="e.g. Printed formula booklet for Physics, Chemistry and Mathematics"
          aria-label="New inclusion"
          className={inputClass}
        />
        <button
          type="button"
          onClick={add}
          disabled={!draft.trim()}
          className="shrink-0 inline-flex items-center gap-1 px-3 py-2 rounded-lg text-xs font-bold bg-[#1455C0] text-white hover:bg-[#0F4096] disabled:opacity-40"
        >
          <Plus size={14} /> Add
        </button>
      </div>
    </div>
  );
}

// -----------------------------------------------------------------------------
// Related Blogs — pick Published posts, ordered
// -----------------------------------------------------------------------------
interface BlogOption {
  id: number;
  title: string;
  slug: string;
  status: string;
  publishedAt?: string;
}

export function RelatedBlogsPicker({ value, onChange }: { value: number[]; onChange: (next: number[]) => void }) {
  const [blogs, setBlogs] = useState<BlogOption[]>([]);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [query, setQuery] = useState('');
  const selected = useMemo(() => (Array.isArray(value) ? value.map(Number) : []), [value]);

  useEffect(() => {
    let cancelled = false;
    apiClient('/api/admin/blogs')
      .then((r) => r.json())
      .then((j) => {
        if (cancelled) return;
        if (j && j.success && Array.isArray(j.data)) {
          setBlogs(
            j.data.map((b: Record<string, unknown>) => ({
              id: Number(b.id),
              title: String(b.title || ''),
              slug: String(b.slug || ''),
              status: String(b.status || ''),
              publishedAt: typeof b.publishedAt === 'string' ? b.publishedAt : undefined,
            }))
          );
          setLoadState('ready');
        } else {
          setLoadState('error');
        }
      })
      .catch(() => !cancelled && setLoadState('error'));
    return () => {
      cancelled = true;
    };
  }, []);

  const byId = useMemo(() => new Map(blogs.map((b) => [b.id, b])), [blogs]);
  const candidates = useMemo(() => {
    const q = query.trim().toLowerCase();
    return blogs
      .filter((b) => b.status === 'Published' && !selected.includes(b.id))
      .filter((b) => !q || b.title.toLowerCase().includes(q) || b.slug.toLowerCase().includes(q))
      .slice(0, 8);
  }, [blogs, query, selected]);

  return (
    <div className="space-y-2">
      {selected.length > 0 ? (
        <ol className="space-y-1.5" aria-label="Selected related blogs">
          {selected.map((id, idx) => {
            const b = byId.get(id);
            const published = b?.status === 'Published';
            return (
              <li key={id} className="flex items-center gap-1.5 p-2 rounded-lg border border-slate-200 bg-white">
                <span className="w-6 text-[11px] font-bold text-slate-400 text-right shrink-0">{idx + 1}.</span>
                <div className="flex-1 min-w-0">
                  <div className="text-xs font-bold text-slate-800 truncate">{b ? b.title : `Blog #${id}`}</div>
                  <div className="text-[11px] text-slate-500 truncate">
                    {b ? `/blog-detail/${b.slug}` : loadState === 'loading' ? 'Loading…' : 'This blog no longer exists'}
                    {b && !published && <span className="ml-2 font-bold text-amber-700">{b.status} — not shown on the site until published</span>}
                  </div>
                </div>
                <button type="button" className={iconButtonClass} disabled={idx === 0} onClick={() => onChange(move(selected, idx, idx - 1))} aria-label={`Move blog ${idx + 1} up`} title="Move up">
                  <ArrowUp size={14} />
                </button>
                <button type="button" className={iconButtonClass} disabled={idx === selected.length - 1} onClick={() => onChange(move(selected, idx, idx + 1))} aria-label={`Move blog ${idx + 1} down`} title="Move down">
                  <ArrowDown size={14} />
                </button>
                <button type="button" className="p-1.5 rounded-md text-slate-500 hover:text-red-600 hover:bg-red-50 transition-colors" onClick={() => onChange(selected.filter((x) => x !== id))} aria-label={`Remove blog ${idx + 1}`} title="Remove">
                  <X size={14} />
                </button>
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="text-[11px] text-slate-500">No related blogs selected. The section is hidden on the course page.</p>
      )}

      <div className="relative">
        <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden="true" />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search published blogs by title or slug"
          aria-label="Search published blogs"
          className={`${inputClass} pl-8`}
        />
      </div>
      {loadState === 'loading' && <p className="text-[11px] text-slate-500">Loading blogs…</p>}
      {loadState === 'error' && <p className="text-[11px] text-red-600">Could not load blogs. Selected blogs are kept; try reopening the course.</p>}
      {loadState === 'ready' && (
        candidates.length > 0 ? (
          <ul className="rounded-lg border border-slate-200 divide-y divide-slate-100 bg-white" aria-label="Published blogs">
            {candidates.map((b) => (
              <li key={b.id} className="flex items-center justify-between gap-2 px-2.5 py-2">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-slate-800 truncate">{b.title}</div>
                  <div className="text-[11px] text-slate-500 truncate">/blog/{b.slug}</div>
                </div>
                <button
                  type="button"
                  onClick={() => onChange([...selected, b.id])}
                  disabled={selected.length >= 12}
                  className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-bold border border-[#1455C0] text-[#1455C0] hover:bg-blue-50 disabled:opacity-40"
                >
                  <Plus size={12} /> Add
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[11px] text-slate-500">
            {blogs.some((b) => b.status === 'Published') ? 'No more published blogs match.' : 'There are no published blogs yet.'}
          </p>
        )
      )}
    </div>
  );
}
