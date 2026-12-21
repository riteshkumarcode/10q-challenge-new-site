'use client';

import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import type { PublicVideoTestimonial, VideoSource } from '@/lib/site/homepage-content';

function embedUrl(s: VideoSource): string | null {
  if (s.provider === 'vimeo') {
    const q = new URLSearchParams({ autoplay: '1', dnt: '1', title: '0', byline: '0', portrait: '0' });
    if (s.hash) q.set('h', s.hash);
    return `https://player.vimeo.com/video/${encodeURIComponent(s.id)}?${q}`;
  }
  if (s.provider === 'youtube') {
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(s.id)}?autoplay=1&rel=0&modestbranding=1&enablejsapi=1&origin=${encodeURIComponent(origin)}`;
  }
  return null;
}

/**
 * The single shared player. Playback starts only after the visitor pressed Play (so sound never
 * starts on its own). Closing — button, Escape or backdrop — unloads the player; when the video
 * ends the modal closes itself so the carousel can resume. Focus is moved into the dialog and
 * returned to the card that opened it.
 */
export default function TestimonialVideoModal({ item, onClose }: { item: PublicVideoTestimonial | null; onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!item) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); return; }
      if (e.key === 'Tab' && dialogRef.current) {
        // Keep keyboard focus inside the dialog.
        const f = dialogRef.current.querySelectorAll<HTMLElement>('button, iframe, video, [href], [tabindex]:not([tabindex="-1"])');
        if (!f.length) return;
        const first = f[0], last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    // "Ended" notifications from the embedded players.
    const onMessage = (e: MessageEvent) => {
      const vimeo = /^https:\/\/player\.vimeo\.com$/.test(e.origin);
      const youtube = /^https:\/\/www\.youtube(-nocookie)?\.com$/.test(e.origin);
      if (!vimeo && !youtube) return;
      let d: any = e.data;
      if (typeof d === 'string') { try { d = JSON.parse(d); } catch { return; } }
      if (vimeo && (d?.event === 'ended' || d?.event === 'finish')) onClose();
      if (youtube && ((d?.event === 'onStateChange' && d?.info === 0) || (d?.event === 'infoDelivery' && d?.info?.playerState === 0))) onClose();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('message', onMessage);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('message', onMessage);
    };
  }, [item, onClose]);

  if (!item) return null;
  const src = item.source.provider === 'file' ? null : embedUrl(item.source);

  const subscribe = () => {
    const w = frameRef.current?.contentWindow;
    if (!w) return;
    if (item.source.provider === 'vimeo') {
      w.postMessage(JSON.stringify({ method: 'addEventListener', value: 'ended' }), 'https://player.vimeo.com');
      w.postMessage(JSON.stringify({ method: 'addEventListener', value: 'finish' }), 'https://player.vimeo.com');
    } else if (item.source.provider === 'youtube') {
      w.postMessage(JSON.stringify({ event: 'listening', id: 'tq-video', channel: 'widget' }), 'https://www.youtube-nocookie.com');
    }
  };

  return (
    <div className="tv-modal" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={dialogRef} className="tv-dialog" role="dialog" aria-modal="true" aria-labelledby="tv-dialog-title">
        <div className="tv-dialog-head">
          <div className="min-w-0">
            <p id="tv-dialog-title" className="truncate text-sm font-semibold text-white">{item.title}</p>
            <p className="truncate text-xs text-white/60">{item.studentName} · {item.exam}</p>
          </div>
          <button ref={closeRef} type="button" className="tv-close" onClick={onClose} aria-label="Close video">
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>
        <div className="tv-player">
          {item.source.provider === 'file' ? (
            <video src={item.source.src} controls autoPlay playsInline preload="metadata" poster={item.thumbnailUrl || undefined} onEnded={onClose} className="h-full w-full bg-black" />
          ) : src ? (
            <iframe
              ref={frameRef}
              src={src}
              title={`${item.title} — ${item.studentName}`}
              allow="autoplay; fullscreen; picture-in-picture; encrypted-media"
              allowFullScreen
              referrerPolicy="strict-origin-when-cross-origin"
              onLoad={subscribe}
              className="h-full w-full"
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}
