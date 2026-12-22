'use client';

// Image picker for the shared editor and image fields: upload a new image, choose one from the media
// library, then set alt text, caption, alignment, size and an optional link. Uploads go through the
// admin media API (content-type checked server-side, no SVG).
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ImagePlus, Loader2, Search, UploadCloud, X, Check, AlignCenter, AlignLeft, AlignRight } from 'lucide-react';
import { apiClient } from '@/lib/apiClient';
import type { FigureImageAttrs, ImageAlign, ImageSize } from './extensions';

interface MediaItem { id: number | null; url: string; name: string; alt: string; caption: string; size: number; createdAt: string }

export interface MediaDialogResult extends FigureImageAttrs {}

interface Props {
  open: boolean;
  initial?: Partial<FigureImageAttrs> | null;
  /** Hide caption / alignment / size / link (simple image fields such as hero or OG images). */
  simple?: boolean;
  title?: string;
  onClose: () => void;
  onSelect: (r: MediaDialogResult) => void;
}

const fmtSize = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export default function MediaLibraryDialog({ open, initial, simple = false, title, onClose, onSelect }: Props) {
  const [tab, setTab] = useState<'library' | 'upload'>('library');
  const [items, setItems] = useState<MediaItem[]>([]);
  const [total, setTotal] = useState(0);
  const [q, setQ] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [sel, setSel] = useState<Partial<FigureImageAttrs>>({});
  const fileRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setSel({ src: '', alt: '', caption: '', align: 'center', size: 'full', href: '', ...(initial || {}) });
    setError(null);
    setTab('library');
  }, [open, initial]);

  const load = useCallback(async (query: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient(`/api/admin/media?limit=60&q=${encodeURIComponent(query)}`);
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || `HTTP ${res.status}`);
      setItems(json.items);
      setTotal(json.total);
    } catch (e: any) {
      setError(e.message || 'Could not load the media library.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => load(q), q ? 250 : 0);
    return () => clearTimeout(t);
  }, [open, q, load]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    dialogRef.current?.focus();
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const upload = async (file: File) => {
    setUploading(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      if (sel.alt) fd.append('alt', sel.alt);
      const res = await apiClient('/api/admin/media', { method: 'POST', body: fd });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || `HTTP ${res.status}`);
      setItems((list) => [json.item, ...list]);
      setSel((s) => ({ ...s, src: json.item.url, alt: s.alt || '' }));
      setTab('library');
    } catch (e: any) {
      setError(e.message || 'Upload failed.');
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const choose = (m: MediaItem) => setSel((s) => ({ ...s, src: m.url, alt: s.src === m.url ? s.alt : m.alt || s.alt || '', caption: s.src === m.url ? s.caption : m.caption || s.caption || '' }));

  const confirm = async () => {
    if (!sel.src) { setError('Choose or upload an image first.'); return; }
    if (!sel.alt?.trim()) { setError('Add alternative text describing the image (used by screen readers and search engines).'); return; }
    // Remember alt / caption on the library item for next time (best effort).
    const item = items.find((i) => i.url === sel.src);
    if (item && (item.alt !== sel.alt || (!simple && item.caption !== sel.caption))) {
      apiClient('/api/admin/media', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: item.id || undefined, url: item.url, alt: sel.alt, ...(simple ? {} : { caption: sel.caption }) }) }).catch(() => {});
    }
    onSelect({ src: sel.src, alt: sel.alt.trim(), caption: simple ? '' : (sel.caption || '').trim(), align: (sel.align as ImageAlign) || 'center', size: (sel.size as ImageSize) || 'full', href: simple ? '' : (sel.href || '').trim() });
  };

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[200] flex items-end justify-center bg-slate-950/60 p-0 backdrop-blur-sm sm:items-center sm:p-6" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="media-dialog-title" className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl outline-none sm:rounded-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <h2 id="media-dialog-title" className="flex items-center gap-2 text-base font-extrabold text-slate-900"><ImagePlus className="h-5 w-5 text-purple-700" aria-hidden />{title || 'Insert image'}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"><X className="h-5 w-5" /></button>
        </div>
        <div className="flex gap-1 border-b border-slate-200 px-5" role="tablist">
          {(['library', 'upload'] as const).map((t) => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={`-mb-px border-b-2 px-3 py-2.5 text-sm font-bold ${tab === t ? 'border-purple-700 text-purple-800' : 'border-transparent text-slate-500 hover:text-slate-800'}`}>
              {t === 'library' ? 'Media library' : 'Upload new'}
            </button>
          ))}
        </div>
        <div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden md:grid-cols-[1fr_320px]">
          <div className="min-h-0 overflow-y-auto p-5">
            {tab === 'upload' ? (
              <label className="flex h-64 cursor-pointer flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed border-slate-300 bg-slate-50 text-center hover:border-purple-400 hover:bg-purple-50/40"
                onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files?.[0]; if (f) upload(f); }}>
                {uploading ? <Loader2 className="h-8 w-8 animate-spin text-purple-700" /> : <UploadCloud className="h-8 w-8 text-purple-700" />}
                <span className="text-sm font-bold text-slate-800">{uploading ? 'Uploading…' : 'Drop an image here or click to choose'}</span>
                <span className="text-xs text-slate-500">JPG, PNG, WEBP or GIF · up to 5 MB</span>
                <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp,image/gif" className="sr-only" disabled={uploading} onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); }} />
              </label>
            ) : (
              <>
                <div className="relative mb-4">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden />
                  <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name, alt text or caption" aria-label="Search media" className="w-full rounded-xl border border-slate-300 py-2.5 pl-9 pr-3 text-sm outline-none focus:border-purple-500 focus:ring-2 focus:ring-purple-200" />
                </div>
                {loading && !items.length ? (
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">{Array.from({ length: 8 }).map((_, i) => <div key={i} className="aspect-square animate-pulse rounded-xl bg-slate-100" />)}</div>
                ) : items.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-slate-300 p-10 text-center text-sm text-slate-500">
                    {q ? 'No images match your search.' : 'The media library is empty.'}{' '}
                    <button type="button" className="font-bold text-purple-700" onClick={() => setTab('upload')}>Upload an image</button>
                  </div>
                ) : (
                  <>
                    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                      {items.map((m) => {
                        const active = sel.src === m.url;
                        return (
                          <li key={m.url}>
                            <button type="button" onClick={() => choose(m)} aria-pressed={active} title={m.name}
                              className={`group relative block aspect-square w-full overflow-hidden rounded-xl border-2 bg-slate-100 ${active ? 'border-purple-600 ring-2 ring-purple-200' : 'border-transparent hover:border-slate-300'}`}>
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img src={m.url} alt={m.alt || ''} loading="lazy" className="h-full w-full object-cover" />
                              {active && <span className="absolute right-1.5 top-1.5 rounded-full bg-purple-700 p-1 text-white"><Check className="h-3.5 w-3.5" /></span>}
                              <span className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/70 to-transparent px-2 pb-1.5 pt-4 text-left text-[11px] font-semibold text-white">{m.name} · {fmtSize(m.size)}</span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                    {total > items.length && <p className="mt-3 text-xs text-slate-500">Showing {items.length} of {total}. Search to narrow the list.</p>}
                  </>
                )}
              </>
            )}
          </div>
          <aside className="min-h-0 overflow-y-auto border-t border-slate-200 bg-slate-50 p-5 md:border-l md:border-t-0">
            <div className="mb-4 aspect-video overflow-hidden rounded-xl border border-slate-200 bg-white">
              {sel.src ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={sel.src} alt="" className="h-full w-full object-contain" />
              ) : <div className="flex h-full items-center justify-center text-xs text-slate-400">No image selected</div>}
            </div>
            <div className="space-y-3 text-sm">
              <label className="block">
                <span className="mb-1 block text-xs font-bold text-slate-700">Alternative text <span className="text-red-600">*</span></span>
                <input value={sel.alt || ''} maxLength={200} onChange={(e) => setSel((s) => ({ ...s, alt: e.target.value }))} placeholder="Describe the image" className="w-full rounded-lg border border-slate-300 px-3 py-2 outline-none focus:border-purple-500" />
              </label>
              {!simple && (
                <>
                  <label className="block">
                    <span className="mb-1 block text-xs font-bold text-slate-700">Caption</span>
                    <input value={sel.caption || ''} maxLength={300} onChange={(e) => setSel((s) => ({ ...s, caption: e.target.value }))} placeholder="Optional caption" className="w-full rounded-lg border border-slate-300 px-3 py-2 outline-none focus:border-purple-500" />
                  </label>
                  <div>
                    <span className="mb-1 block text-xs font-bold text-slate-700">Alignment</span>
                    <div className="flex gap-1.5">
                      {([['left', AlignLeft], ['center', AlignCenter], ['right', AlignRight]] as const).map(([a, Icon]) => (
                        <button key={a} type="button" onClick={() => setSel((s) => ({ ...s, align: a }))} aria-pressed={sel.align === a} aria-label={`Align ${a}`}
                          className={`flex-1 rounded-lg border px-2 py-2 ${sel.align === a ? 'border-purple-600 bg-purple-50 text-purple-800' : 'border-slate-300 bg-white text-slate-600'}`}><Icon className="mx-auto h-4 w-4" /></button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <span className="mb-1 block text-xs font-bold text-slate-700">Size</span>
                    <div className="grid grid-cols-4 gap-1.5">
                      {([['small', '30%'], ['medium', '50%'], ['large', '75%'], ['full', '100%']] as const).map(([z, label]) => (
                        <button key={z} type="button" onClick={() => setSel((s) => ({ ...s, size: z }))} aria-pressed={sel.size === z}
                          className={`rounded-lg border px-1 py-1.5 text-xs font-bold ${sel.size === z ? 'border-purple-600 bg-purple-50 text-purple-800' : 'border-slate-300 bg-white text-slate-600'}`}>{label}</button>
                      ))}
                    </div>
                  </div>
                  <label className="block">
                    <span className="mb-1 block text-xs font-bold text-slate-700">Link (optional)</span>
                    <input value={sel.href || ''} maxLength={500} onChange={(e) => setSel((s) => ({ ...s, href: e.target.value }))} placeholder="/courses or https://…" className="w-full rounded-lg border border-slate-300 px-3 py-2 outline-none focus:border-purple-500" />
                  </label>
                </>
              )}
              {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">{error}</p>}
            </div>
          </aside>
        </div>
        <div className="flex justify-end gap-2 border-t border-slate-200 px-5 py-3">
          <button type="button" onClick={onClose} className="rounded-xl border border-slate-300 px-4 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50">Cancel</button>
          <button type="button" onClick={confirm} className="rounded-xl bg-purple-800 px-5 py-2 text-sm font-bold text-white hover:bg-purple-900">{initial?.src ? 'Update image' : 'Insert image'}</button>
        </div>
      </div>
    </div>
  );
}
