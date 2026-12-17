'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'next/navigation';
import CourseDetail from '@/src/views/CourseDetail';
import { apiClient } from '@/lib/apiClient';

// Live preview of a course page for the Course Page editor (shown in an iframe so desktop and
// mobile breakpoints are real). The editor posts its unsaved sections with postMessage (same
// origin only); without a message the saved draft is shown. Data comes from an admin-only API.
export default function CoursePagePreview() {
  const { id } = useParams<{ id: string }>();
  const [props, setProps] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  const render = useCallback(async (sections?: unknown) => {
    const mine = ++seq.current;
    try {
      const res = await apiClient(`/api/admin/course-pages/${encodeURIComponent(id)}/preview`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(sections ? { sections } : {}),
      });
      const json = await res.json();
      if (mine !== seq.current) return;
      if (!res.ok || !json.success) throw new Error(json.error || `HTTP ${res.status}`);
      setProps(json.props);
      setError(null);
    } catch (e: any) {
      if (mine === seq.current) setError(e?.message || 'Preview unavailable.');
    }
  }, [id]);

  useEffect(() => {
    render();
    const onMessage = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin) return;
      if (ev.data?.type === 'course-page-preview' && ev.data.sections) render(ev.data.sections);
    };
    window.addEventListener('message', onMessage);
    window.parent?.postMessage({ type: 'course-page-preview-ready' }, window.location.origin);
    return () => window.removeEventListener('message', onMessage);
  }, [render]);

  if (error) return <p className="p-6 text-sm font-semibold text-red-700">{error}</p>;
  if (!props) return <p className="p-6 text-sm text-slate-500">Loading preview…</p>;
  return (
    <>
      <div className="fixed left-0 right-0 top-0 z-50 bg-amber-400 px-3 py-1 text-center text-[11px] font-black text-slate-950">PREVIEW — not visible to students</div>
      <CourseDetail {...props} />
    </>
  );
}
