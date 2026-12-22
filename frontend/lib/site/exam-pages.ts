// ==============================================================================
// 10Q CHALLENGE — exam landing-page content (Exam Master > Website Content), store exam-pages.json.
//
//   { examId, draft, published, status, revisions[], ... }
//
// * Marketing / presentation content ONLY. The exam record (exams.json) keeps name, slug and SEO
//   defaults, and the CBT configuration lives in the Test Series exam patterns; nothing here is
//   read by the test engine, and saving a page can never change marking, duration or questions.
// * Draft -> publish: the public page shows the PUBLISHED document (or built-in defaults when an
//   exam has never been published). Admins preview the draft.
// * Every value is sanitised on save (plain text trimmed / length-limited, rich text through
//   sanitizeHtml, links and images validated) and again when rendered.
// * Storage through the locked json-store helpers (atomic writes; a corrupted store is never reset).
// ==============================================================================
import { mutateJsonStores, readJsonArray, readJsonArraySafe } from '@/lib/academic/json-store';
import { sanitizeHtml } from '@/lib/content/security';
import { safeHref, safeImageUrl } from '@/lib/db/course-pages';

export const EXAM_PAGES_STORE = 'exam-pages.json';
export const MAX_EXAM_PAGE_REVISIONS = 30;

export const BENEFIT_ICONS = ['target', 'book', 'test', 'chart', 'solution', 'refresh', 'video', 'doubt', 'mentor', 'calendar', 'trophy', 'shield'] as const;
export type BenefitIcon = (typeof BENEFIT_ICONS)[number];

/** Built-in sections of an exam page, in the default order. */
export const EXAM_SECTION_KEYS = ['intro', 'benefits', 'courses', 'resources', 'testSeries', 'testimonials', 'blogs', 'faqs', 'cta'] as const;
export type ExamSectionKey = (typeof EXAM_SECTION_KEYS)[number];
export const EXAM_SECTION_LABELS: Record<ExamSectionKey, string> = {
  intro: 'Exam introduction',
  benefits: 'Preparation benefits',
  courses: 'Courses',
  resources: 'Chapter-wise practice & resources',
  testSeries: 'Test Series',
  testimonials: 'Student video testimonials',
  blogs: 'Related blogs',
  faqs: 'FAQs',
  cta: 'Final call to action',
};

export interface ExamPageDoc {
  hero: {
    targetYear: string;
    headline: string;
    description: string;
    image: string;
    imageAlt: string;
    primaryCta: { label: string; href: string };
    secondaryCta: { label: string; href: string };
  };
  introHtml: string;
  benefits: Array<{ id: string; icon: BenefitIcon; title: string; text: string; active: boolean }>;
  /** Chapter-wise practice / learning resource blocks (rich text). */
  resources: Array<{ id: string; title: string; bodyHtml: string; active: boolean }>;
  /** Extra admin sections (rich text) placed anywhere in the layout as "custom:<id>". */
  custom: Array<{ id: string; title: string; bodyHtml: string }>;
  /** null = automatic (published courses whose exam is this exam). */
  courseIds: number[] | null;
  /** null = automatic (public series tagged with this exam). */
  testSeriesIds: number[] | null;
  /** Admin-selected blogs shown first; related-by-tag articles fill the rest. */
  blogIds: number[];
  faqs: Array<{ id: string; question: string; answer: string; active: boolean }>;
  cta: { headline: string; text: string; label: string; href: string };
  /** Section order and visibility. Built-in keys or "custom:<id>". */
  layout: Array<{ key: string; active: boolean }>;
  seo: { title: string; description: string; canonical: string; ogImage: string };
}

export interface ExamPageRevision { id: number; at: string; by: string; action: 'SAVE' | 'PUBLISH' | 'UNPUBLISH' | 'RESTORE'; doc: ExamPageDoc }

export interface ExamPageRecord {
  examId: number;
  draft: ExamPageDoc;
  published: ExamPageDoc | null;
  status: 'PUBLISHED' | 'UNPUBLISHED';
  draftUpdatedAt: string;
  draftUpdatedBy: string;
  publishedAt: string | null;
  publishedBy: string | null;
  revisions: ExamPageRevision[];
  createdAt: string;
  createdBy: string;
}

export interface ExamPageIssue { field: string; message: string }

export class ExamPageError extends Error {
  constructor(message: string, public status = 400, public issues: ExamPageIssue[] = []) { super(message); }
}

/** Default benefit cards: what the 10Q platform actually provides (no statistics, no claims). */
export function defaultBenefits(examName: string): ExamPageDoc['benefits'] {
  const b = (id: string, icon: BenefitIcon, title: string, text: string) => ({ id, icon, title, text, active: true });
  return [
    b('b1', 'target', 'Structured Exam Preparation', `A clear, step-by-step plan that follows the ${examName} syllabus subject by subject.`),
    b('b2', 'book', 'Chapter-wise Practice', 'Practise every chapter with focused questions before moving to full syllabus tests.'),
    b('b3', 'test', 'Full-Length Mock Tests', `Computer-based tests that mirror the ${examName} format, timing and navigation.`),
    b('b4', 'chart', 'Performance Analysis', 'Section-wise scores, accuracy and time spent after every attempt.'),
    b('b5', 'solution', 'Detailed Solutions', 'Step-by-step explanations for every question to learn from each mistake.'),
    b('b6', 'refresh', 'Revision and Improvement', 'Revisit weak chapters and track how your accuracy improves over time.'),
  ];
}

export function defaultLayout(): ExamPageDoc['layout'] {
  return EXAM_SECTION_KEYS.map((key) => ({ key, active: true }));
}

/** The document used when an exam page was never published (built-in, exam-neutral defaults). */
export function defaultExamPageDoc(examName: string): ExamPageDoc {
  return {
    hero: {
      targetYear: '',
      headline: '',
      description: '',
      image: '',
      imageAlt: '',
      primaryCta: { label: 'Explore Courses', href: '#exam-courses' },
      secondaryCta: { label: 'Explore Test Series', href: '#exam-test-series' },
    },
    introHtml: '',
    benefits: defaultBenefits(examName),
    resources: [],
    custom: [],
    courseIds: null,
    testSeriesIds: null,
    blogIds: [],
    faqs: [],
    cta: { headline: '', text: '', label: '', href: '' },
    layout: defaultLayout(),
    seo: { title: '', description: '', canonical: '', ogImage: '' },
  };
}

// ------------------------------------------------------------------ sanitising
const text = (v: unknown, max: number): string =>
  typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replace(/<[^>]*>/g, '').trim().slice(0, max) : '';

function richText(v: unknown, max = 20000): string {
  if (typeof v !== 'string' || !v.trim()) return '';
  const html = sanitizeHtml(v.slice(0, max * 2)).trim();
  const visible = html.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim();
  return visible || /<img\s/i.test(html) ? html.slice(0, max) : '';
}

const ids = (v: unknown, max = 24): number[] =>
  Array.from(new Set((Array.isArray(v) ? v : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))).slice(0, max);
const itemId = (v: unknown, i: number, prefix: string): string => {
  const t = text(v, 40);
  return /^[A-Za-z0-9_-]{1,40}$/.test(t) ? t : `${prefix}${i + 1}`;
};

/** Normalise an untrusted document. Unsafe links / images are reported and cleared, never stored. */
export function sanitizeExamPageDoc(input: unknown, examName = 'the exam'): { doc: ExamPageDoc; issues: ExamPageIssue[] } {
  const s: any = input && typeof input === 'object' ? input : {};
  const issues: ExamPageIssue[] = [];
  const href = (field: string, v: unknown): string => {
    const t = text(v, 500);
    if (t && !safeHref(t)) { issues.push({ field, message: 'Use a site path (/courses), an in-page anchor (#exam-courses) or an https:// link.' }); return ''; }
    return t;
  };
  const img = (field: string, v: unknown): string => {
    const t = text(v, 500);
    if (t && !safeImageUrl(t)) { issues.push({ field, message: 'Use an uploaded image, a site image path or an https:// image URL.' }); return ''; }
    return t;
  };
  const h = s.hero || {};
  const cta = (field: string, c: any, fallback: { label: string; href: string }) => {
    const label = text(c?.label, 40);
    const target = href(`${field}.href`, c?.href);
    return label && target ? { label, href: target } : label || target ? (issues.push({ field, message: 'A button needs both a label and a destination.' }), fallback) : fallback;
  };
  const defaults = defaultExamPageDoc(examName);
  const doc: ExamPageDoc = {
    hero: {
      targetYear: /^(20[2-4]\d)?$/.test(text(h.targetYear, 4)) ? text(h.targetYear, 4) : (issues.push({ field: 'hero.targetYear', message: 'Target year must be a year such as 2027.' }), ''),
      headline: text(h.headline, 140),
      description: text(h.description, 400),
      image: img('hero.image', h.image),
      imageAlt: text(h.imageAlt, 200),
      primaryCta: cta('hero.primaryCta', h.primaryCta, defaults.hero.primaryCta),
      secondaryCta: cta('hero.secondaryCta', h.secondaryCta, defaults.hero.secondaryCta),
    },
    introHtml: richText(s.introHtml, 12000),
    benefits: (Array.isArray(s.benefits) ? s.benefits : []).slice(0, 12)
      .map((x: any, i: number) => ({
        id: itemId(x?.id, i, 'b'),
        icon: (BENEFIT_ICONS as readonly string[]).includes(x?.icon) ? x.icon : 'target',
        title: text(x?.title, 80),
        text: text(x?.text, 260),
        active: x?.active !== false,
      }))
      .filter((x: any) => x.title),
    resources: (Array.isArray(s.resources) ? s.resources : []).slice(0, 12)
      .map((x: any, i: number) => ({ id: itemId(x?.id, i, 'r'), title: text(x?.title, 120), bodyHtml: richText(x?.bodyHtml, 8000), active: x?.active !== false }))
      .filter((x: any) => x.title || x.bodyHtml),
    custom: (Array.isArray(s.custom) ? s.custom : []).slice(0, 10)
      .map((x: any, i: number) => ({ id: itemId(x?.id, i, 'c'), title: text(x?.title, 120), bodyHtml: richText(x?.bodyHtml, 15000) }))
      .filter((x: any) => x.title || x.bodyHtml),
    courseIds: s.courseIds === null || s.courseIds === undefined ? null : ids(s.courseIds, 12),
    testSeriesIds: s.testSeriesIds === null || s.testSeriesIds === undefined ? null : ids(s.testSeriesIds, 12),
    blogIds: ids(s.blogIds, 6),
    faqs: (Array.isArray(s.faqs) ? s.faqs : []).slice(0, 40)
      .map((x: any, i: number) => ({ id: itemId(x?.id, i, 'f'), question: text(x?.question, 300), answer: text(x?.answer, 3000), active: x?.active !== false })),
    cta: { headline: text(s.cta?.headline, 120), text: text(s.cta?.text, 300), label: text(s.cta?.label, 40), href: href('cta.href', s.cta?.href) },
    layout: [],
    seo: { title: text(s.seo?.title, 120), description: text(s.seo?.description, 320), canonical: '', ogImage: img('seo.ogImage', s.seo?.ogImage) },
  };
  doc.faqs.forEach((f, i) => { if (!f.question || !f.answer) issues.push({ field: `faqs.${i}`, message: `FAQ ${i + 1} needs both a question and an answer.` }); });
  doc.faqs = doc.faqs.filter((f) => f.question && f.answer);
  if (doc.hero.image && !doc.hero.imageAlt) issues.push({ field: 'hero.imageAlt', message: 'Add alternative text for the hero image.' });
  if ((doc.cta.label && !doc.cta.href) || (!doc.cta.label && doc.cta.href)) issues.push({ field: 'cta', message: 'The final button needs both a label and a destination.' });
  const canonical = text(s.seo?.canonical, 300);
  if (canonical) {
    if (/^\/(?!\/)[A-Za-z0-9/_.\-]*$/.test(canonical) && !canonical.includes('..')) doc.seo.canonical = canonical;
    else issues.push({ field: 'seo.canonical', message: 'The canonical URL must be a path on this site, e.g. /exam/bitsat.' });
  }
  // Layout: known keys and existing custom sections, each once; anything missing is appended (active).
  const known = new Set<string>([...EXAM_SECTION_KEYS, ...doc.custom.map((c) => `custom:${c.id}`)]);
  const seen = new Set<string>();
  for (const it of Array.isArray(s.layout) ? s.layout : []) {
    const key = text(it?.key, 60);
    if (!known.has(key) || seen.has(key)) continue;
    seen.add(key);
    doc.layout.push({ key, active: it?.active !== false });
  }
  for (const key of known) if (!seen.has(key)) doc.layout.push({ key, active: true });
  return { doc, issues };
}

// ------------------------------------------------------------------ reads
export function readExamPages(): ExamPageRecord[] {
  return readJsonArray<ExamPageRecord>(EXAM_PAGES_STORE);
}

export function getExamPageRecord(examId: number): ExamPageRecord | null {
  return readExamPages().find((r) => Number(r.examId) === Number(examId)) || null;
}

/** Published document for the public page, else the built-in defaults. Never throws. */
export function getPublishedExamPage(examId: number, examName: string): { doc: ExamPageDoc; published: boolean } {
  try {
    const r = readJsonArraySafe<ExamPageRecord>(EXAM_PAGES_STORE).find((x) => Number(x.examId) === Number(examId));
    if (r && r.status === 'PUBLISHED' && r.published) return { doc: sanitizeExamPageDoc(r.published, examName).doc, published: true };
  } catch (err) {
    console.error('[exam-pages] unreadable:', (err as Error).message);
  }
  return { doc: defaultExamPageDoc(examName), published: false };
}

// ------------------------------------------------------------------ mutations
function pushRevision(rec: ExamPageRecord, action: ExamPageRevision['action'], by: string, doc: ExamPageDoc) {
  const id = rec.revisions.reduce((m, r) => Math.max(m, Number(r.id) || 0), 0) + 1;
  rec.revisions.unshift({ id, at: new Date().toISOString(), by, action, doc: JSON.parse(JSON.stringify(doc)) });
  if (rec.revisions.length > MAX_EXAM_PAGE_REVISIONS) rec.revisions.length = MAX_EXAM_PAGE_REVISIONS;
}

function mutate(examId: number, examName: string, actor: string, fn: (rec: ExamPageRecord, isNew: boolean) => void): Promise<ExamPageRecord> {
  if (!Number.isInteger(examId) || examId <= 0) return Promise.reject(new ExamPageError('Invalid exam id.'));
  return mutateJsonStores<ExamPageRecord>([EXAM_PAGES_STORE], (rows) => {
    const list = rows[EXAM_PAGES_STORE] as ExamPageRecord[];
    let rec = list.find((r) => Number(r.examId) === examId);
    const isNew = !rec;
    if (!rec) {
      const now = new Date().toISOString();
      rec = { examId, draft: defaultExamPageDoc(examName), published: null, status: 'UNPUBLISHED', draftUpdatedAt: now, draftUpdatedBy: actor, publishedAt: null, publishedBy: null, revisions: [], createdAt: now, createdBy: actor };
      list.push(rec);
    } else {
      rec = { ...rec, revisions: Array.isArray(rec.revisions) ? [...rec.revisions] : [] };
      list[list.findIndex((r) => Number(r.examId) === examId)] = rec;
    }
    fn(rec, isNew);
    return { rows: { [EXAM_PAGES_STORE]: list }, result: rec };
  });
}

/** Save the draft (with a revision). Issues are returned; unsafe values were cleared. */
export async function saveExamPageDraft(examId: number, examName: string, input: unknown, actor: string): Promise<{ record: ExamPageRecord; issues: ExamPageIssue[] }> {
  const { doc, issues } = sanitizeExamPageDoc(input, examName);
  const record = await mutate(examId, examName, actor, (rec) => {
    rec.draft = doc;
    rec.draftUpdatedAt = new Date().toISOString();
    rec.draftUpdatedBy = actor;
    pushRevision(rec, 'SAVE', actor, doc);
  });
  return { record, issues };
}

/** Publish the given document (also saved as the draft). Refused while validation issues remain. */
export async function publishExamPage(examId: number, examName: string, input: unknown, actor: string): Promise<ExamPageRecord> {
  const { doc, issues } = sanitizeExamPageDoc(input, examName);
  if (issues.length) throw new ExamPageError('Fix the highlighted problems before publishing.', 422, issues);
  return mutate(examId, examName, actor, (rec) => {
    const now = new Date().toISOString();
    rec.draft = doc;
    rec.published = JSON.parse(JSON.stringify(doc));
    rec.status = 'PUBLISHED';
    rec.draftUpdatedAt = now;
    rec.draftUpdatedBy = actor;
    rec.publishedAt = now;
    rec.publishedBy = actor;
    pushRevision(rec, 'PUBLISH', actor, doc);
  });
}

/** The public page returns to the built-in defaults; the draft and history are kept. */
export async function unpublishExamPage(examId: number, examName: string, actor: string): Promise<ExamPageRecord> {
  const r = getExamPageRecord(examId);
  if (!r || r.status !== 'PUBLISHED') throw new ExamPageError('This page is not published.', 409);
  return mutate(examId, examName, actor, (rec) => {
    rec.status = 'UNPUBLISHED';
    pushRevision(rec, 'UNPUBLISH', actor, rec.published || rec.draft);
  });
}

/** Copy a revision into the draft (publishing it is a separate step). */
export async function restoreExamPageRevision(examId: number, examName: string, revisionId: number, actor: string): Promise<ExamPageRecord> {
  const r = getExamPageRecord(examId);
  const rev = r?.revisions?.find((x) => Number(x.id) === Number(revisionId));
  if (!rev) throw new ExamPageError(`Revision #${revisionId} was not found.`, 404);
  const { doc } = sanitizeExamPageDoc(rev.doc, examName);
  return mutate(examId, examName, actor, (rec) => {
    rec.draft = doc;
    rec.draftUpdatedAt = new Date().toISOString();
    rec.draftUpdatedBy = actor;
    pushRevision(rec, 'RESTORE', actor, doc);
  });
}
