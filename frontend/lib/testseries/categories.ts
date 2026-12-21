// ==============================================================================
// 10Q CHALLENGE — Test Series exam categories (simplified admin + student navigation).
//
// A category groups test series by their existing `examTag` (exact, case-insensitive match) and names
// the exam configuration (pattern) new tests start from. BITSAT, JEE Main and COMEDK are built in;
// more can be added without code changes. Stored in exam-categories.json (additive; the store is
// created on the first save, built-in defaults apply until then).
//
// Safety rules
//  * Nothing is linked automatically: series are matched only by the examTag they already have; a
//    series whose tag no category lists is reported as uncategorised, never re-tagged.
//  * The Exam Master link (examId) is optional and set only by an explicit administrator choice.
//  * The configuration's verification status is shown as is; an UNVERIFIED configuration is labelled
//    "requires verification" everywhere. No exam pattern values are created here.
// ==============================================================================
import { mutateJsonStores, readJsonArraySafe } from '../academic/json-store';
import { readPatterns, readSchemes } from './library';
import { CANONICAL_DEFAULTS } from './canonical';
import type { ExamPattern } from './types';

export const CATEGORIES = 'exam-categories.json';

export interface ExamCategory {
  key: string;
  name: string;
  /** series.examTag values that belong to this category (compared trimmed, case-insensitive). */
  examTags: string[];
  /** Exam configuration (pattern) new tests in this category start from. null = not configured. */
  defaultPatternId: number | null;
  /** Optional, reviewed Exam Master link. Never set automatically. */
  examId: number | null;
  displayOrder: number;
  status: 'Active' | 'Hidden';
  builtIn?: boolean;
  createdAt?: string;
  updatedAt?: string;
  updatedBy?: string;
}

export const BUILT_IN_CATEGORIES: ReadonlyArray<ExamCategory> = Object.freeze([
  { key: 'BITSAT', name: 'BITSAT', examTags: ['BITSAT'], defaultPatternId: CANONICAL_DEFAULTS.BITSAT, examId: null, displayOrder: 1, status: 'Active', builtIn: true },
  { key: 'JEE_MAIN', name: 'JEE Main', examTags: ['JEE Main'], defaultPatternId: CANONICAL_DEFAULTS.JEE_MAIN, examId: null, displayOrder: 2, status: 'Active', builtIn: true },
  { key: 'VITEEE', name: 'VITEEE', examTags: ['VITEEE'], defaultPatternId: CANONICAL_DEFAULTS.VITEEE, examId: null, displayOrder: 3, status: 'Active', builtIn: true },
  // No longer offered for new series. Hidden never deletes or revokes: existing COMEDK series, questions,
  // purchases, attempts and reports stay, and students who already have access keep it.
  { key: 'COMEDK', name: 'COMEDK', examTags: ['COMEDK'], defaultPatternId: null, examId: null, displayOrder: 9, status: 'Hidden', builtIn: true },
] as ExamCategory[]);

type R<T> = { ok: true; value: T } | { ok: false; status: number; error: string; details?: string[] };
const fail = (status: number, error: string): { ok: false; status: number; error: string } => ({ ok: false, status, error });
const norm = (s: unknown) => String(s ?? '').trim().toLowerCase();

/** Built-in defaults overlaid by stored rows (by key), plus stored custom categories; ordered. */
export function listCategories(stored: ExamCategory[] = readJsonArraySafe<ExamCategory>(CATEGORIES)): ExamCategory[] {
  const byKey = new Map<string, ExamCategory>();
  for (const b of BUILT_IN_CATEGORIES) byKey.set(b.key, { ...b, examTags: [...b.examTags] });
  for (const s of stored) {
    if (!s || typeof s.key !== 'string') continue;
    const base = byKey.get(s.key);
    byKey.set(s.key, { ...(base || {}), ...s, builtIn: !!base });
  }
  return [...byKey.values()].sort((a, b) => a.displayOrder - b.displayOrder || a.name.localeCompare(b.name));
}

/** The category whose examTags contain the tag (exact after trim + case fold), or null. */
export function categoryForTag(tag: unknown, cats: ExamCategory[] = listCategories()): ExamCategory | null {
  const t = norm(tag);
  if (!t) return null;
  return cats.find((c) => c.examTags.some((x) => norm(x) === t)) || null;
}

/**
 * Is this series in a Hidden exam category? Hidden means "no longer offered": the series is left out of
 * the public catalogue, student discovery and new purchases. It never revokes anything: students who
 * already hold access (purchase, course enrolment, grant) keep their tests, results and reports.
 */
export function isInHiddenCategory(series: { examTag?: unknown } | null | undefined, cats: ExamCategory[] = listCategories()): boolean {
  return categoryForTag(series?.examTag, cats)?.status === 'Hidden';
}

/**
 * Student lists: a hidden-category series stays listed only for a student who already uses it: own
 * purchase / grant or course enrolment, or any earlier attempt (free series). Everything else in a
 * hidden category is discovery and is left out.
 */
export function keepHiddenForStudent(s: { group?: string; access?: { canStart?: boolean } }, hasAttempt: boolean): boolean {
  if (!s.access?.canStart) return false;
  return s.group === 'PURCHASED' || s.group === 'COURSE' || hasAttempt;
}

export type ConfigurationState = 'NOT_CONFIGURED' | 'MISSING' | 'ARCHIVED' | 'UNVERIFIED' | 'VERIFIED';

/** What an administrator needs to know about a category's exam configuration. */
export function configurationOf(cat: ExamCategory, patterns: ExamPattern[] = readPatterns()) {
  if (!cat.defaultPatternId) return { state: 'NOT_CONFIGURED' as ConfigurationState, pattern: null };
  const p = patterns.find((x) => Number(x.id) === Number(cat.defaultPatternId));
  if (!p) return { state: 'MISSING' as ConfigurationState, pattern: null };
  const state: ConfigurationState = p.status === 'Archived' ? 'ARCHIVED' : p.verification?.status === 'VERIFIED' && String(p.verification?.source || '').trim() ? 'VERIFIED' : 'UNVERIFIED';
  return {
    state,
    pattern: {
      id: p.id, name: p.name, version: p.version, status: p.status, durationMinutes: p.durationMinutes, totalMarks: p.totalMarks,
      verification: p.verification,
      navigation: p.navigation?.mode || 'FREE',
      sections: (p.sections || []).map((s) => ({ key: s.key, name: s.name, subjectId: s.subjectId ?? null, questionCount: s.questionCount, questionTypes: s.questionTypes, durationMinutes: s.durationMinutes ?? null })),
      bonus: { enabled: !!p.bonus?.enabled, questionCount: p.bonus?.questionCount || 0, separateTimer: !!p.bonus?.separateTimer, unlockRule: p.bonus?.unlockRule || null, locksMainAnswers: !!p.bonus?.locksMainAnswers, canReturnToMain: !!p.bonus?.canReturnToMain, maxBonusScore: p.bonus?.maxBonusScore ?? null, distribution: (p.bonus?.distribution || []).map((d) => ({ label: d.label, count: d.count, subjectId: d.subjectId ?? null })) },
      marking: (() => { const sc = readSchemes().find((x) => Number(x.id) === Number(p.defaultMarkingSchemeId)); return sc ? { id: sc.id, name: sc.name, rules: sc.rules.map((r) => ({ questionType: r.questionType, correct: r.correct, incorrect: r.incorrect, unanswered: r.unanswered, integerOnly: !!r.numerical?.integerOnly })) } : null; })(),
      builtIn: !!(p as any).builtIn,
      source: (p as any).source || null,
      lifecycle: (p as any).source?.lifecycle || (state === 'VERIFIED' ? 'VERIFIED' : 'PENDING_VERIFICATION'),
      academicYear: p.academicYear ?? null,
      alternatives: patterns.filter((x) => x.patternKey !== p.patternKey && x.patternKey.split('-')[0] === p.patternKey.split('-')[0] && (x as any).builtIn && x.status !== 'Archived').map((x) => ({ id: x.id, name: x.name, version: x.version, durationMinutes: x.durationMinutes, totalMarks: x.totalMarks, sections: (x.sections || []).map((s) => ({ key: s.key, name: s.name, subjectId: s.subjectId ?? null, questionCount: s.questionCount, questionTypes: s.questionTypes, durationMinutes: s.durationMinutes ?? null })), bonus: { enabled: !!x.bonus?.enabled, questionCount: x.bonus?.questionCount || 0, distribution: (x.bonus?.distribution || []).map((d) => ({ label: d.label, count: d.count, subjectId: d.subjectId ?? null })) } })),
      submission: p.submission || null,
      defaultMarkingSchemeId: p.defaultMarkingSchemeId ?? null,
    },
  };
}

/** Group series by category; anything not matched is returned as uncategorised (never re-tagged). */
export function groupSeries<T extends { id: number; examTag?: string }>(series: T[], cats: ExamCategory[] = listCategories()) {
  const groups = new Map<string, number[]>(cats.map((c) => [c.key, []]));
  const uncategorised: number[] = [];
  for (const s of series) {
    const c = categoryForTag(s.examTag, cats);
    if (c) groups.get(c.key)!.push(Number(s.id)); else uncategorised.push(Number(s.id));
  }
  return { groups, uncategorised };
}

const KEY_RE = /^[A-Z][A-Z0-9_]{1,19}$/;

/** Validated fields for a create / update. Returns an error string or the clean value. */
export function normCategoryInput(input: any, existing: ExamCategory | null, all: ExamCategory[], ctx: { patterns: ExamPattern[]; examIds: Set<number> }): { error: string | null; value: Partial<ExamCategory> } {
  const v: Partial<ExamCategory> = {};
  if (!existing) {
    const key = String(input?.key ?? '').trim().toUpperCase();
    if (!KEY_RE.test(key)) return { error: 'Key must be 2–20 characters: capital letters, digits or _ (for example VITEEE).', value: v };
    if (all.some((c) => c.key === key)) return { error: `A category with key ${key} already exists.`, value: v };
    v.key = key;
  }
  if (input?.name !== undefined || !existing) {
    const name = String(input?.name ?? '').trim();
    if (name.length < 2 || name.length > 60) return { error: 'Name must be 2–60 characters.', value: v };
    v.name = name;
  }
  if (input?.examTags !== undefined || !existing) {
    if (existing?.builtIn && input?.examTags !== undefined && JSON.stringify(input.examTags) !== JSON.stringify(existing.examTags)) {
      return { error: 'The exam tags of a built-in category cannot be changed here (existing series are matched by them).', value: v };
    }
    const tags = Array.isArray(input?.examTags) ? input.examTags.map((t: unknown) => String(t ?? '').trim()).filter(Boolean) : [];
    if (!existing?.builtIn) {
      if (!tags.length || tags.length > 5 || tags.some((t: string) => t.length > 40)) return { error: 'Give 1–5 exam tags of up to 40 characters.', value: v };
      const mine = existing?.key ?? v.key;
      const clash = tags.find((t: string) => all.some((c) => c.key !== mine && c.examTags.some((x) => norm(x) === norm(t))));
      if (clash) return { error: `The exam tag "${clash}" already belongs to another category.`, value: v };
      v.examTags = tags;
    }
  }
  if (input?.defaultPatternId !== undefined) {
    if (input.defaultPatternId === null || input.defaultPatternId === '') v.defaultPatternId = null;
    else {
      const id = Number(input.defaultPatternId);
      const p = ctx.patterns.find((x) => Number(x.id) === id);
      if (!p) return { error: 'The selected exam configuration does not exist.', value: v };
      if (p.status === 'Archived') return { error: 'The selected exam configuration is archived.', value: v };
      v.defaultPatternId = id;
    }
  }
  if (input?.examId !== undefined) {
    if (input.examId === null || input.examId === '') v.examId = null;
    else {
      const id = Number(input.examId);
      if (!ctx.examIds.has(id)) return { error: 'The selected Exam Master record does not exist.', value: v };
      v.examId = id;
    }
  }
  if (input?.status !== undefined) {
    if (!['Active', 'Hidden'].includes(input.status)) return { error: 'Status must be Active or Hidden.', value: v };
    v.status = input.status;
  }
  if (input?.displayOrder !== undefined) {
    const n = Number(input.displayOrder);
    if (!Number.isInteger(n) || n < 0 || n > 999) return { error: 'Display order must be a whole number 0–999.', value: v };
    v.displayOrder = n;
  }
  return { error: null, value: v };
}

/** Create (no existing key) or update a category. Built-in categories are stored on their first save. */
export async function saveCategory(key: string | null, input: any, user: string, ctx: { examIds: Set<number> }): Promise<R<ExamCategory>> {
  const patterns = readPatterns();
  return mutateJsonStores<any>([CATEGORIES], (rows) => {
    const stored = (rows[CATEGORIES] as ExamCategory[]) || [];
    const all = listCategories(stored);
    const existing = key ? all.find((c) => c.key === key) || null : null;
    if (key && !existing) return { rows: null, result: fail(404, 'Category not found.') };
    const { error, value } = normCategoryInput(input, existing, all, { patterns, examIds: ctx.examIds });
    if (error) return { rows: null, result: fail(400, error) };
    const at = new Date().toISOString();
    const next: ExamCategory = existing
      ? { ...existing, ...value, key: existing.key, builtIn: existing.builtIn, updatedAt: at, updatedBy: user }
      : { key: value.key!, name: value.name!, examTags: value.examTags!, defaultPatternId: value.defaultPatternId ?? null, examId: value.examId ?? null,
          displayOrder: value.displayOrder ?? Math.max(0, ...all.map((c) => c.displayOrder)) + 1, status: value.status ?? 'Active', createdAt: at, updatedAt: at, updatedBy: user };
    const { builtIn: _b, ...persist } = next;
    const out = stored.filter((c) => c.key !== next.key).concat(persist as ExamCategory);
    return { rows: { [CATEGORIES]: out }, result: { ok: true as const, value: next } };
  });
}
