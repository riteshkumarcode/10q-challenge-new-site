// ==============================================================================
// 10Q CHALLENGE — Blog article view model (server).
//
// One pipeline for the public article page, the token preview and the admin editor preview:
//   PublicBlog (sanitised HTML with heading ids, see toPublicBlog) + admin-entered editorial
//   fields → BlogArticleView (render-ready) + JSON-LD.
//
// Rules:
// * Article content is never rewritten: the only HTML changes are presentation wrappers
//   (scrollable table containers, lazy images) and admin-entered callouts at the end of the
//   chosen H2 section.
// * Author: admin-entered profile, else the record's author name, else the 10Q Challenge
//   Editorial Team. Designation / bio / image only when an administrator entered them.
// * Dates: Published = admin override or publishedAt. "Updated" only from the explicit
//   editorial contentUpdatedAt (never the migration/import updatedAt). dateModified falls back
//   to the published date.
// * FAQPage: only from a visible FAQ section whose questions and answers are unambiguous.
// ==============================================================================
import { publicBlogPath } from '@/lib/site/paths';
import { absoluteUrl, SITE_NAME, type PublicBlog } from '@/lib/site/public-data';
import { CALLOUT_LABELS, DEFAULT_AUTHOR_NAME, safeImagePath } from '@/lib/content/blog-editorial';
import type { BlogCalloutType } from '@/lib/content/types';

export interface BlogTocNode { id: string; text: string; children: Array<{ id: string; text: string }> }
export interface BlogPersonView { name: string; designation: string | null; bio: string | null; image: string | null }
export interface BlogLinkView { slug: string; href: string; title: string }
export interface BlogRelatedView extends BlogLinkView { excerpt: string; category: string | null; coverImage: string | null; readingMinutes: number }

export interface BlogArticleView {
  id: number;
  slug: string;
  href: string;
  url: string;
  title: string;
  excerpt: string;
  category: string | null;
  categoryHref: string | null;
  readingMinutes: number;
  coverImage: string | null;
  coverImageAlt: string;
  coverImageCaption: string | null;
  author: BlogPersonView & { isDefault: boolean };
  reviewer: BlogPersonView | null;
  publishedAt: string | null;
  contentUpdatedAt: string | null;
  keyTakeaways: string[];
  toc: BlogTocNode[];
  contentHtml: string;
  faqs: Array<{ question: string; answer: string }>;
  tags: string[];
  related: BlogRelatedView[];
  previous: BlogLinkView | null;
  next: BlogLinkView | null;
  breadcrumbs: Array<{ name: string; href: string | null }>;
  share: Array<{ label: string; href: string }>;
  /** Admin preview only: callouts whose target section no longer exists (not rendered). */
  unplacedCallouts: number;
}

// ------------------------------------------------------------------ helpers
const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘',
  rdquo: '”', ldquo: '“', hellip: '…', times: '×', minus: '−', middot: '·', rarr: '→', larr: '←', deg: '°', plusmn: '±',
  sup1: '¹', sup2: '²', sup3: '³', frac12: '½', frac14: '¼', frac34: '¾', divide: '÷', le: '≤', ge: '≥', ne: '≠',
  asymp: '≈', infin: '∞', radic: '√', pi: 'π', theta: 'θ', alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', lambda: 'λ',
  mu: 'μ', omega: 'ω', Delta: 'Δ', Omega: 'Ω', sum: '∑', prime: '′', bull: '•', copy: '©', reg: '®', trade: '™',
  int: '∫', rArr: '⇒', lArr: '⇐', phi: 'φ', nu: 'ν', eta: 'η', sigma: 'σ', rho: 'ρ', icirc: 'î', thinsp: ' ', ensp: ' ', emsp: ' ',
  sbquo: '‚', bdquo: '„', laquo: '«', raquo: '»', rupee: '₹', inr: '₹', euro: '€', pound: '£', cent: '¢', sect: '§',
};
export function htmlToText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (m, e: string) => {
      if (e[0] === '#') {
        const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ' ';
      }
      return ENTITIES[e] ?? ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/\s+/g, ' ')
    .trim();
}
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const isoOrNull = (v: unknown) => {
  if (typeof v !== 'string' || !v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
const image = (v: unknown) => (typeof v === 'string' && v && safeImagePath(v) ? v : null);

/** Nest H3 entries under the preceding H2 (an H3 before any H2 becomes a top-level entry). */
export function nestToc(toc: PublicBlog['toc']): BlogTocNode[] {
  const out: BlogTocNode[] = [];
  for (const t of toc) {
    if (t.level === 2 || out.length === 0) out.push({ id: t.id, text: t.text, children: [] });
    else out[out.length - 1].children.push({ id: t.id, text: t.text });
  }
  return out;
}

const FAQ_HEADING = /\bfaqs?\b|frequently asked questions/i;

/**
 * Visible FAQ extraction. Supported (unambiguous) layouts inside an H2 whose text mentions FAQs:
 *   A. <h3>Question?</h3> followed by answer blocks, for EVERY h3 of the section;
 *   B. <p><strong>Question?</strong> answer</p> paragraphs (inline answers), all of them questions.
 * Anything else (mixed headings, list layouts, missing answers, fewer than 2 pairs) → [].
 */
export function extractVisibleFaqs(html: string): Array<{ question: string; answer: string }> {
  const h2s = [...html.matchAll(/<h2(?: id="[^"]*")?>([\s\S]*?)<\/h2>/g)];
  const head = h2s.find((m) => FAQ_HEADING.test(htmlToText(m[1])));
  if (!head) return [];
  const start = head.index! + head[0].length;
  const nextH2 = html.slice(start).search(/<h2[\s>]/);
  const section = nextH2 < 0 ? html.slice(start) : html.slice(start, start + nextH2);
  const pairs: Array<{ question: string; answer: string }> = [];

  const h3s = [...section.matchAll(/<h3(?: id="[^"]*")?>([\s\S]*?)<\/h3>/g)];
  if (h3s.length) {
    for (let i = 0; i < h3s.length; i++) {
      const q = htmlToText(h3s[i][1]);
      const from = h3s[i].index! + h3s[i][0].length;
      const to = i + 1 < h3s.length ? h3s[i + 1].index! : section.length;
      const answerHtml = section.slice(from, to).replace(/<aside class="blog-callout[\s\S]*?<\/aside>/g, '');
      const a = htmlToText(answerHtml);
      if (!/\?$/.test(q) || !a || /<h[4-6][\s>]/.test(answerHtml)) return [];
      pairs.push({ question: q, answer: a });
    }
  } else {
    const paras = [...section.matchAll(/<p>([\s\S]*?)<\/p>/g)];
    for (const p of paras) {
      const m = p[1].match(/^\s*<(strong|b)>([\s\S]*?)<\/\1>([\s\S]*)$/);
      if (!m) {
        if (pairs.length) return []; // prose between questions: ambiguous
        continue; // introductory text before the first question
      }
      const q = htmlToText(m[2]).replace(/\s*:$/, '');
      const a = htmlToText(m[3]).replace(/^[:\-–—]\s*/, '');
      if (!/\?$/.test(q) || !a) return [];
      pairs.push({ question: q, answer: a });
    }
    if (/<(ol|ul|table)[\s>]/.test(section)) return [];
  }
  // An entity the decoder does not know would leak into structured data: treat as ambiguous.
  if (pairs.some((p) => /&[a-z][a-z0-9]*;/i.test(p.question + p.answer))) return [];
  return pairs.length >= 2 ? pairs : [];
}

/** Presentation-only HTML adjustments + admin callouts at the end of their chosen H2 section. */
function presentHtml(html: string, callouts: NonNullable<PublicBlog['editorial']>['callouts']): { html: string; unplaced: number } {
  let out = html
    .replace(/<table>/g, '<div class="blog-table" role="region" tabindex="0" aria-label="Table (scrolls horizontally)"><table>')
    .replace(/<\/table>/g, '</table></div>')
    .replace(/<img (?![^>]*\bloading=)/g, '<img loading="lazy" decoding="async" ');
  let unplaced = 0;
  for (const c of callouts || []) {
    const marker = `<h2 id="${c.afterHeadingId}">`;
    const at = out.indexOf(marker);
    if (at < 0) { unplaced++; continue; }
    const after = at + marker.length;
    const next = out.slice(after).search(/<h2[\s>]/);
    const insertAt = next < 0 ? out.length : after + next;
    const label = CALLOUT_LABELS[c.type as BlogCalloutType] || 'Note';
    const paras = c.text.split(/\n{2,}/).map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`).join('');
    const block = `<aside class="blog-callout blog-callout--${c.type}" role="note" aria-label="${escapeHtml(label)}"><p class="blog-callout__label">${escapeHtml(label)}${c.title ? `: ${escapeHtml(c.title)}` : ''}</p>${paras}</aside>`;
    out = out.slice(0, insertAt) + block + out.slice(insertAt);
  }
  return { html: out, unplaced };
}

/** Effective publication date (admin override, else the record's publishedAt). */
export function effectivePublishedAt(b: PublicBlog): string | null {
  return isoOrNull(b.editorial?.publishedAtOverride) || isoOrNull(b.publishedAt);
}

/** Newest first; ties broken by id (higher id first) so the order is deterministic. */
export function chronological(all: PublicBlog[]): PublicBlog[] {
  return [...all].sort((a, b) => {
    const d = (effectivePublishedAt(b) || '').localeCompare(effectivePublishedAt(a) || '');
    return d !== 0 ? d : b.id - a.id;
  });
}

const link = (b: PublicBlog): BlogLinkView => ({ slug: b.slug, href: publicBlogPath(b.slug), title: b.title });

// ------------------------------------------------------------------ view
export function buildBlogArticleView(blog: PublicBlog, allPublished: PublicBlog[]): BlogArticleView {
  const ed = blog.editorial || {};
  const href = publicBlogPath(blog.slug);
  const url = absoluteUrl(href);

  const a = ed.author;
  const legacyName = blog.author && blog.author.trim() ? blog.author.trim() : null;
  const author = a?.name
    ? { name: a.name, designation: a.designation || null, bio: a.bio || null, image: image(a.image), isDefault: false }
    : { name: legacyName || DEFAULT_AUTHOR_NAME, designation: null, bio: null, image: null, isDefault: !legacyName };
  const r = ed.reviewer;
  const reviewer = r?.name ? { name: r.name, designation: r.designation || null, bio: null, image: image(r.image) } : null;

  const publishedAt = effectivePublishedAt(blog);
  const updated = isoOrNull(ed.contentUpdatedAt);
  const contentUpdatedAt = updated && (!publishedAt || updated.slice(0, 10) > publishedAt.slice(0, 10)) ? updated : null;

  const { html, unplaced } = presentHtml(blog.contentHtml, ed.callouts);

  // Previous (older) / next (newer) across all published articles by publication date.
  const order = chronological(allPublished.some((x) => x.id === blog.id) ? allPublished : [...allPublished, blog]);
  const pos = order.findIndex((x) => x.id === blog.id);
  const newer = pos > 0 ? order[pos - 1] : null;
  const older = pos >= 0 && pos < order.length - 1 ? order[pos + 1] : null;

  // Related: same category first (newest first), then other articles; never the article itself.
  const others = chronological(allPublished.filter((x) => x.id !== blog.id));
  const same = others.filter((x) => blog.categorySlug && x.categorySlug === blog.categorySlug);
  const related = [...same, ...others.filter((x) => !same.includes(x))].slice(0, 3).map((x) => ({
    ...link(x), excerpt: x.excerpt, category: x.category, coverImage: x.coverImage, readingMinutes: x.readingMinutes,
  }));

  const categoryHref = blog.categorySlug ? `/blog/category/${blog.categorySlug}` : null;
  const enc = encodeURIComponent;
  return {
    id: blog.id,
    slug: blog.slug,
    href,
    url,
    title: blog.title,
    excerpt: blog.excerpt,
    category: blog.category,
    categoryHref,
    readingMinutes: blog.readingMinutes,
    coverImage: blog.coverImage,
    coverImageAlt: blog.coverImageAlt || blog.title,
    coverImageCaption: blog.coverImageCaption,
    author,
    reviewer,
    publishedAt,
    contentUpdatedAt,
    keyTakeaways: Array.isArray(ed.keyTakeaways) ? ed.keyTakeaways.filter(Boolean) : [],
    toc: nestToc(blog.toc),
    contentHtml: html,
    faqs: extractVisibleFaqs(html),
    tags: blog.tags,
    related,
    previous: older ? link(older) : null,
    next: newer ? link(newer) : null,
    breadcrumbs: [
      { name: 'Home', href: '/' },
      { name: 'Blog', href: '/blog' },
      ...(blog.category ? [{ name: blog.category, href: categoryHref }] : []),
      { name: blog.title, href: null },
    ],
    share: [
      { label: 'WhatsApp', href: `https://api.whatsapp.com/send?text=${enc(`${blog.title} ${url}`)}` },
      { label: 'Telegram', href: `https://t.me/share/url?url=${enc(url)}&text=${enc(blog.title)}` },
      { label: 'X', href: `https://twitter.com/intent/tweet?url=${enc(url)}&text=${enc(blog.title)}` },
      { label: 'LinkedIn', href: `https://www.linkedin.com/sharing/share-offsite/?url=${enc(url)}` },
      { label: 'Facebook', href: `https://www.facebook.com/sharer/sharer.php?u=${enc(url)}` },
    ],
    unplacedCallouts: unplaced,
  };
}

/** BlogPosting + BreadcrumbList (+ FAQPage only for visible, unambiguous FAQs). */
export function blogJsonLd(view: BlogArticleView): Record<string, unknown>[] {
  const authorLd = view.author.isDefault
    ? { '@type': 'Organization', name: DEFAULT_AUTHOR_NAME, url: absoluteUrl('/') }
    : { '@type': 'Person', name: view.author.name, ...(view.author.designation ? { jobTitle: view.author.designation } : {}) };
  const posting: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'BlogPosting',
    headline: view.title,
    description: view.excerpt,
    mainEntityOfPage: { '@type': 'WebPage', '@id': view.url },
    url: view.url,
    ...(view.coverImage ? { image: [absoluteUrl(view.coverImage)] } : {}),
    ...(view.publishedAt ? { datePublished: view.publishedAt, dateModified: view.contentUpdatedAt || view.publishedAt } : {}),
    author: authorLd,
    ...(view.reviewer ? { editor: { '@type': 'Person', name: view.reviewer.name } } : {}),
    ...(view.category ? { articleSection: view.category } : {}),
    ...(view.tags.length ? { keywords: view.tags.join(', ') } : {}),
    publisher: { '@type': 'Organization', name: SITE_NAME, logo: { '@type': 'ImageObject', url: absoluteUrl('/site/assets/logo.png') } },
  };
  const crumbs = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: view.breadcrumbs.map((c, i) => ({
      '@type': 'ListItem', position: i + 1, name: c.name, item: absoluteUrl(c.href ?? view.href),
    })),
  };
  const out: Record<string, unknown>[] = [posting, crumbs];
  if (view.faqs.length) {
    out.push({
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: view.faqs.map((f) => ({ '@type': 'Question', name: f.question, acceptedAnswer: { '@type': 'Answer', text: f.answer } })),
    });
  }
  return out;
}
