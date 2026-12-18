'use client';

import { useEffect, useState } from 'react';
import type { BlogTocNode } from '@/lib/site/blog-view';

/**
 * Table of contents with the active-section highlight. The links are plain in-page anchors, so
 * the TOC works without JavaScript; the script only adds smooth scrolling (respecting reduced
 * motion), the highlight and closing the mobile disclosure after a jump. The sticky-header offset
 * comes from the headings' CSS scroll-margin-top.
 */
export default function BlogTocNav({ toc, label }: { toc: BlogTocNode[]; label: string }) {
  const [active, setActive] = useState<string | null>(null);

  useEffect(() => {
    const ids = toc.flatMap((n) => [n.id, ...n.children.map((c) => c.id)]);
    const els = ids.map((id) => document.getElementById(id)).filter((e): e is HTMLElement => !!e);
    if (!els.length) return;
    const update = () => {
      const line = 120; // just below the fixed site header
      let current: string | null = null;
      for (const el of els) {
        if (el.getBoundingClientRect().top - line <= 0) current = el.id;
        else break;
      }
      setActive(current ?? els[0].id);
    };
    let frame = 0;
    const onScroll = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(update); };
    update();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => { cancelAnimationFrame(frame); window.removeEventListener('scroll', onScroll); window.removeEventListener('resize', onScroll); };
  }, [toc]);

  const go = (e: React.MouseEvent<HTMLAnchorElement>, id: string) => {
    const el = document.getElementById(id);
    if (!el) return;
    e.preventDefault();
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    history.replaceState(null, '', `#${id}`);
    setActive(id);
    const details = (e.currentTarget as HTMLElement).closest('details');
    if (details) details.open = false;
  };

  const item = (id: string, text: string) => (
    <a href={`#${id}`} onClick={(e) => go(e, id)} aria-current={active === id ? 'true' : undefined}>{text}</a>
  );

  return (
    <nav className="blog-toc" aria-label={label}>
      <ol>
        {toc.map((n) => (
          <li key={n.id}>
            {item(n.id, n.text)}
            {n.children.length > 0 && (
              <ol>
                {n.children.map((c) => <li key={c.id}>{item(c.id, c.text)}</li>)}
              </ol>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}
