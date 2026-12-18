'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import BlogArticle from '@/components/blog/BlogArticle';
import type { BlogArticleView } from '@/lib/site/blog-view';
import { apiClient } from '@/lib/apiClient';

// Live preview of the article being edited (shown in an iframe in the admin blog editor so desktop
// and mobile breakpoints are real). The editor posts its unsaved fields with postMessage (same
// origin only); the admin-only render-preview API turns them into the public article view.
export default function BlogEditorPreview() {
  const [view, setView] = useState<BlogArticleView | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  const render = useCallback(async (fields: unknown) => {
    const mine = ++seq.current;
    try {
      const res = await apiClient('/api/admin/blogs/render-preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(fields),
      });
      const json = await res.json();
      if (mine !== seq.current) return;
      if (!res.ok || !json.success) throw new Error(json.error || `HTTP ${res.status}`);
      setView(json.view);
      const n: string[] = (json.issues || []).map((i: any) => i.message);
      if (json.view?.unplacedCallouts) n.push(`${json.view.unplacedCallouts} callout(s) point to a section that no longer exists and are not shown.`);
      setNotes(n);
      setError(null);
    } catch (e: any) {
      if (mine === seq.current) setError(e?.message || 'Preview unavailable.');
    }
  }, []);

  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin) return;
      if (ev.data?.type === 'blog-preview' && ev.data.fields) render(ev.data.fields);
    };
    window.addEventListener('message', onMessage);
    window.parent?.postMessage({ type: 'blog-preview-ready' }, window.location.origin);
    return () => window.removeEventListener('message', onMessage);
  }, [render]);

  // Links inside the preview must not navigate the preview frame away.
  const stopLinks = (e: React.MouseEvent) => {
    const a = (e.target as HTMLElement).closest('a');
    if (a && !a.getAttribute('href')?.startsWith('#')) e.preventDefault();
  };

  if (error) return <p className="p-6 text-sm font-semibold text-red-700">{error}</p>;
  if (!view) return <p className="p-6 text-sm text-slate-500">Loading preview…</p>;
  return (
    <div onClickCapture={stopLinks}>
      {notes.length > 0 && (
        <ul className="sticky top-0 z-[62] bg-red-50 px-4 py-2 text-xs font-semibold text-red-800">
          {notes.map((n, i) => <li key={i}>{n}</li>)}
        </ul>
      )}
      <BlogArticle view={view} preview />
    </div>
  );
}
