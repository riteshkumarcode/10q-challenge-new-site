'use client';

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';

// Live article preview inside the admin blog editor. The iframe loads /preview/blog, which renders
// the posted (unsaved) fields with the public article component, so desktop and mobile layouts
// are the real ones.
export default function BlogLivePreview({ fields }: { fields: Record<string, unknown> }) {
  const [device, setDevice] = useState<'desktop' | 'mobile'>('desktop');
  const frameRef = useRef<HTMLIFrameElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const fieldsRef = useRef(fields);
  fieldsRef.current = fields;
  const [scale, setScale] = useState(0.6);

  const post = () => frameRef.current?.contentWindow?.postMessage({ type: 'blog-preview', fields: fieldsRef.current }, window.location.origin);

  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin || ev.data?.type !== 'blog-preview-ready') return;
      post();
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  useEffect(() => {
    const t = setTimeout(post, 500);
    return () => clearTimeout(t);
  }, [fields]);

  // Desktop preview: a 1280px-wide page scaled to the available width.
  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setScale(Math.min(1, el.clientWidth / 1280)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [device]);

  const tab = (d: 'desktop' | 'mobile', label: string) => (
    <button type="button" onClick={() => setDevice(d)} aria-pressed={device === d} className={`px-3 py-1 rounded-lg text-xs font-bold ${device === d ? 'bg-amber-400 text-slate-950' : 'text-slate-400 hover:text-slate-200'}`}>{label}</button>
  );

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-[10px] font-black uppercase tracking-wider text-amber-400">Live preview — public article layout, unsaved changes included</span>
        <div className="flex gap-1 bg-slate-800/80 p-1 rounded-xl border border-slate-700">{tab('desktop', 'Desktop')}{tab('mobile', 'Mobile')}</div>
      </div>
      {device === 'desktop' ? (
        <div ref={boxRef} className="relative w-full overflow-hidden rounded-2xl border border-slate-800 bg-white" style={{ height: '70vh' }}>
          <iframe key="desktop" ref={frameRef} title="Article preview (desktop)" src="/preview/blog" className="absolute left-0 top-0 origin-top-left border-0" style={{ width: '1280px', height: `${100 / scale}%`, transform: `scale(${scale})` }} />
        </div>
      ) : (
        <div className="flex justify-center">
          <iframe key="mobile" ref={frameRef} title="Article preview (mobile)" src="/preview/blog" className="h-[70vh] w-[390px] rounded-2xl border border-slate-700 bg-white" />
        </div>
      )}
    </div>
  );
}
