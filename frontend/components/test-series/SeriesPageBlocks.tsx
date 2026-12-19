// Published Test Series detail-page blocks (admin "Detail Page Editor" content). Plain text only:
// React escapes everything; no HTML from the editor is ever injected. Used by the public page and
// by the admin preview so both look the same.
import React from 'react';
import { CheckCircle2, CalendarDays, Quote } from 'lucide-react';

export interface PageBlocksContent {
  fullDescription: string;
  features: string[];
  subjectsCovered: string[];
  syllabus: string;
  included: string[];
  schedule: Array<{ label: string; date: string }>;
  faqs: Array<{ q: string; a: string }>;
  testimonials: Array<{ name: string; text: string }>;
  images: string[];
  sectionOrder: string[];
}

const paras = (s: string) => s.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
const box = 'bg-white rounded-3xl p-7 sm:p-10 border border-slate-200 shadow-sm space-y-5';
const h2 = 'text-2xl sm:text-3xl font-black text-slate-900 tracking-tight';

function List({ items }: { items: string[] }) {
  return (
    <ul className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      {items.map((f, i) => (
        <li key={i} className="flex items-start gap-2.5 p-4 bg-slate-50 rounded-2xl border border-slate-200/80 text-sm font-semibold text-slate-800">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />{f}
        </li>
      ))}
    </ul>
  );
}

export function SeriesPageBlocks({ c: raw, headingLevel = 'h2' }: { c: PageBlocksContent; headingLevel?: 'h2' | 'h3' }) {
  const H = headingLevel;
  const t = (a: string[]) => (a || []).map((x) => String(x).trim()).filter(Boolean);
  const c: PageBlocksContent = { ...raw, features: t(raw.features), subjectsCovered: t(raw.subjectsCovered), included: t(raw.included), images: t(raw.images), schedule: (raw.schedule || []).filter((x) => x.label?.trim()), faqs: (raw.faqs || []).filter((x) => x.q?.trim() && x.a?.trim()), testimonials: (raw.testimonials || []).filter((x) => x.name?.trim() && x.text?.trim()), fullDescription: raw.fullDescription || '', syllabus: raw.syllabus || '' };
  const blocks: Record<string, React.ReactNode> = {
    overview: c.fullDescription ? (
      <section className={box} aria-label="Overview"><H className={h2}>Overview</H><div className="space-y-3 text-base leading-relaxed text-slate-700">{paras(c.fullDescription).map((p, i) => <p key={i} className="whitespace-pre-line">{p}</p>)}</div>
        {c.images.length > 0 && <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">{c.images.map((src, i) => <img key={i} src={src} alt="" loading="lazy" className="aspect-video w-full rounded-2xl border border-slate-200 object-cover" />)}</div>}
      </section>
    ) : null,
    features: c.features.length ? <section className={box} aria-label="Features"><H className={h2}>Features</H><List items={c.features} /></section> : null,
    subjects: c.subjectsCovered.length ? (
      <section className={box} aria-label="Subjects covered"><H className={h2}>Subjects covered</H>
        <div className="flex flex-wrap gap-2">{c.subjectsCovered.map((s, i) => <span key={i} className="rounded-full border border-purple-200 bg-purple-50 px-3.5 py-1.5 text-sm font-bold text-purple-900">{s}</span>)}</div>
      </section>
    ) : null,
    syllabus: c.syllabus ? <section className={box} aria-label="Syllabus"><H className={h2}>Syllabus</H><div className="space-y-3 text-sm leading-relaxed text-slate-700">{paras(c.syllabus).map((p, i) => <p key={i} className="whitespace-pre-line">{p}</p>)}</div></section> : null,
    included: c.included.length ? <section className={box} aria-label="What is included"><H className={h2}>What&apos;s included</H><List items={c.included} /></section> : null,
    schedule: c.schedule.length ? (
      <section className={box} aria-label="Test schedule"><H className={h2}>Test schedule</H>
        <ol className="divide-y divide-slate-100 rounded-2xl border border-slate-200">{c.schedule.map((s, i) => (
          <li key={i} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm"><span className="font-semibold text-slate-800">{s.label}</span>{s.date && <span className="flex items-center gap-1.5 text-xs font-bold text-amber-700"><CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />{s.date}</span>}</li>
        ))}</ol>
      </section>
    ) : null,
    pricing: null, // price is always the live selling price in the access card, never editor text
    faqs: c.faqs.length ? (
      <section className={box} aria-label="Frequently asked questions"><H className={h2}>Frequently asked questions</H>
        <div className="divide-y divide-slate-100">{c.faqs.map((f, i) => (
          <details key={i} className="group py-3"><summary className="cursor-pointer list-none text-base font-bold text-slate-900 marker:hidden">{f.q}</summary><p className="mt-2 whitespace-pre-line text-sm leading-relaxed text-slate-700">{f.a}</p></details>
        ))}</div>
      </section>
    ) : null,
    testimonials: c.testimonials.length ? (
      <section className={box} aria-label="Testimonials"><H className={h2}>What students say</H>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">{c.testimonials.map((t, i) => (
          <figure key={i} className="rounded-2xl border border-slate-200 bg-slate-50 p-5"><Quote className="h-5 w-5 text-amber-500" aria-hidden="true" /><blockquote className="mt-2 whitespace-pre-line text-sm text-slate-700">{t.text}</blockquote><figcaption className="mt-3 text-xs font-black text-slate-900">{t.name}</figcaption></figure>
        ))}</div>
      </section>
    ) : null,
  };
  const order = c.sectionOrder?.length ? c.sectionOrder : Object.keys(blocks);
  return <div className="space-y-8">{order.map((k) => (blocks[k] ? <React.Fragment key={k}>{blocks[k]}</React.Fragment> : null))}</div>;
}
