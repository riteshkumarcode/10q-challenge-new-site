// ==============================================================================
// 10Q CHALLENGE — Marking Scheme Library + Exam Pattern Library (stores, validation, versioning).
//
// Patterns: a Published pattern is immutable. "Edit" of a published pattern = newPatternVersion()
// (a Draft copy with version + 1 in the same lineage). Tests keep the exact pattern version they
// were built from and their own published snapshot, so a new version never changes an old test.
// Publishing a pattern requires verification (status VERIFIED + source), per the platform brief.
//
// Schemes: reusable and editable; tests freeze a copy at publish, so editing a scheme never changes
// a published test or a submitted score. A scheme referenced by a pattern or test cannot be deleted
// (archive instead) and its rules can only be removed when nothing references the scheme.
// ==============================================================================
import { canonicalPatterns, canonicalSchemes, isCanonicalId } from './canonical';
import { mutateJsonStores, nextId, readJsonArraySafe } from '../academic/json-store';
import { validateScheme } from './marking';
import type { BonusRules, ExamPattern, MarkingRule, MarkingScheme, NavigationRules, PatternSection, SubmissionRules, TestPaper, TsQuestionType } from './types';
import { TS_QUESTION_TYPES } from './types';

export const SCHEMES = 'marking-schemes.json';
export const PATTERNS = 'exam-patterns.json';
export const PAPERS = 'test-papers.json';

type R<T> = { ok: true; value: T } | { ok: false; status: number; error: string; details?: string[] };
const fail = (status: number, error: string, details?: string[]): { ok: false; status: number; error: string; details?: string[] } => ({ ok: false, status, error, details });
const now = () => new Date().toISOString();
const num = (v: unknown, d: number | null = null) => (v === null || v === undefined || v === '' ? d : Number.isFinite(Number(v)) ? Number(v) : d);
const str = (v: unknown, max = 500) => String(v ?? '').trim().slice(0, max);
const bool = (v: unknown, d = false) => (typeof v === 'boolean' ? v : d);

// Built-in canonical configurations (canonical.ts) come first; they are read-only and never stored.
export const readSchemes = () => [...canonicalSchemes(), ...readJsonArraySafe<MarkingScheme>(SCHEMES).filter((s) => !isCanonicalId(s?.id))];
/** Next stored id, skipping the range reserved for built-in configurations. */
const storedId = (list: { id: number }[]) => { const id = nextId(list); return isCanonicalId(id) ? 9200 : id; };
export const readPatterns = () => [...canonicalPatterns(), ...readJsonArraySafe<ExamPattern>(PATTERNS).filter((p) => !isCanonicalId(p?.id))];
const BUILT_IN_READ_ONLY = 'This is a built-in exam configuration and cannot be changed here. New official patterns are added as a new configuration version in a reviewed release.';
export const readPapers = () => readJsonArraySafe<TestPaper>(PAPERS);
export const getScheme = (id: number) => readSchemes().find((s) => Number(s.id) === Number(id)) || null;
export const getPattern = (id: number) => readPatterns().find((p) => Number(p.id) === Number(id)) || null;

// ------------------------------------------------------------------ normalisers (never trust input shape)
function normRule(r: any, i: number): MarkingRule {
  const type = ['objective', 'multiple', 'numerical', 'any'].includes(r?.questionType) ? r.questionType : 'any';
  const out: MarkingRule = { id: str(r?.id, 40) || `r${i + 1}`, questionType: type, correct: Number(r?.correct), incorrect: Number(r?.incorrect), unanswered: Number(r?.unanswered ?? 0) };
  if (r?.partial && r.partial.mode === 'PER_CORRECT_OPTION') out.partial = { mode: 'PER_CORRECT_OPTION', marksPerOption: Number(r.partial.marksPerOption) };
  if (r?.numerical && typeof r.numerical === 'object') {
    out.numerical = {
      tolerance: Number(r.numerical.tolerance ?? 0),
      toleranceMode: r.numerical.toleranceMode === 'PERCENT' ? 'PERCENT' : 'ABSOLUTE',
      precision: r.numerical.precision === null || r.numerical.precision === '' || r.numerical.precision === undefined ? null : Number(r.numerical.precision),
      rounding: ['ROUND', 'TRUNCATE'].includes(r.numerical.rounding) ? r.numerical.rounding : 'NONE',
      integerOnly: r.numerical.integerOnly === true,
    };
  }
  return out;
}

export function normScheme(input: any): Pick<MarkingScheme, 'name' | 'description' | 'rules' | 'caps'> {
  return {
    name: str(input?.name, 120),
    description: str(input?.description, 1000),
    rules: Array.isArray(input?.rules) ? input.rules.slice(0, 20).map(normRule) : [],
    caps: { sectionMax: num(input?.caps?.sectionMax), overallMax: num(input?.caps?.overallMax), minimumTotal: num(input?.caps?.minimumTotal) },
  };
}

export const DEFAULT_NAV: NavigationRules = { mode: 'FREE', allowSectionSwitch: true, allowReturnToCompletedSections: false, allowEarlySectionSubmit: true };
export const DEFAULT_BONUS: BonusRules = { enabled: false, questionCount: 0, distribution: [], unlockRule: 'ALL_MAIN_ANSWERED', locksMainAnswers: true, canReturnToMain: true, separateTimer: false, durationMinutes: null, markingSchemeId: null, maxBonusScore: null };
export const DEFAULT_SUBMISSION: SubmissionRules = { allowEarlySubmit: true, minMinutesBeforeSubmit: 0 };

export function normNav(n: any): NavigationRules {
  return { mode: n?.mode === 'SEQUENTIAL' ? 'SEQUENTIAL' : 'FREE', allowSectionSwitch: bool(n?.allowSectionSwitch, true), allowReturnToCompletedSections: bool(n?.allowReturnToCompletedSections, false), allowEarlySectionSubmit: bool(n?.allowEarlySectionSubmit, true) };
}
export function normBonus(b: any): BonusRules {
  return {
    enabled: bool(b?.enabled, false),
    questionCount: Math.max(0, Math.floor(num(b?.questionCount, 0)!)),
    distribution: Array.isArray(b?.distribution) ? b.distribution.slice(0, 12).map((d: any) => ({ subjectId: num(d?.subjectId), label: str(d?.label, 80), count: Math.max(0, Math.floor(num(d?.count, 0)!)) })) : [],
    unlockRule: b?.unlockRule === 'ALWAYS' ? 'ALWAYS' : 'ALL_MAIN_ANSWERED',
    locksMainAnswers: bool(b?.locksMainAnswers, true),
    canReturnToMain: bool(b?.canReturnToMain, true),
    separateTimer: bool(b?.separateTimer, false),
    durationMinutes: num(b?.durationMinutes),
    markingSchemeId: num(b?.markingSchemeId),
    maxBonusScore: num(b?.maxBonusScore),
  };
}
export function normSubmission(s: any): SubmissionRules {
  return { allowEarlySubmit: bool(s?.allowEarlySubmit, true), minMinutesBeforeSubmit: Math.max(0, num(s?.minMinutesBeforeSubmit, 0)!) };
}
function normSection(s: any, i: number): PatternSection {
  const types = Array.isArray(s?.questionTypes) ? s.questionTypes.filter((t: any) => TS_QUESTION_TYPES.includes(t)) : [];
  return {
    key: str(s?.key, 24).toUpperCase().replace(/[^A-Z0-9_]/g, '') || `S${i + 1}`,
    name: str(s?.name, 80),
    subjectId: num(s?.subjectId),
    questionCount: Math.max(0, Math.floor(num(s?.questionCount, 0)!)),
    questionTypes: (types.length ? types : ['objective']) as TsQuestionType[],
    durationMinutes: num(s?.durationMinutes),
    markingSchemeId: num(s?.markingSchemeId),
  };
}

export function normPattern(input: any) {
  return {
    examId: num(input?.examId),
    name: str(input?.name, 120),
    academicYear: num(input?.academicYear),
    durationMinutes: num(input?.durationMinutes, 0)!,
    totalMarks: num(input?.totalMarks),
    sections: (Array.isArray(input?.sections) ? input.sections.slice(0, 20).map(normSection) : []) as PatternSection[],
    defaultMarkingSchemeId: num(input?.defaultMarkingSchemeId),
    navigation: normNav(input?.navigation),
    bonus: normBonus(input?.bonus),
    submission: normSubmission(input?.submission),
    palette: { showCounts: bool(input?.palette?.showCounts, true), showLegend: bool(input?.palette?.showLegend, true) },
    verification: { status: input?.verification?.status === 'VERIFIED' ? 'VERIFIED' as const : 'UNVERIFIED' as const, source: str(input?.verification?.source, 300), note: str(input?.verification?.note, 1000) },
  };
}

// ------------------------------------------------------------------ usage
export function schemeUsage(id: number, patterns = readPatterns(), papers = readPapers()) {
  const uses = (ids: Array<number | null | undefined>) => ids.some((x) => Number(x) === Number(id));
  const p = patterns.filter((x) => x.status !== 'Archived' && uses([x.defaultMarkingSchemeId, x.bonus?.markingSchemeId, ...(x.sections || []).map((s) => s.markingSchemeId)]));
  const t = papers.filter((x) => x.status !== 'Archived' && uses([x.defaultMarkingSchemeId, x.bonus?.markingSchemeId, ...(x.sections || []).map((s) => s.markingSchemeId)]));
  return { patterns: p.map((x) => ({ id: x.id, name: x.name, version: x.version })), tests: t.map((x) => ({ id: x.id, title: x.title })) };
}

export function patternUsage(id: number, papers = readPapers()) {
  return papers.filter((t) => Number(t.patternId) === Number(id)).map((t) => ({ id: t.id, title: t.title, status: t.status }));
}

// ------------------------------------------------------------------ schemes
export async function createScheme(input: any, user: string): Promise<R<MarkingScheme>> {
  const s = normScheme(input);
  const errs = validateScheme(s);
  if (errs.length) return fail(400, errs[0], errs);
  return mutateJsonStores<any>([SCHEMES], (rows) => {
    const list = rows[SCHEMES] as MarkingScheme[];
    if (list.some((x) => x.name.toLowerCase() === s.name.toLowerCase() && x.status !== 'Archived')) return { rows: null, result: fail(409, 'A marking scheme with this name already exists.') };
    const rec: MarkingScheme = { id: storedId(list), ...s, status: 'Active', version: 1, createdAt: now(), updatedAt: now(), createdBy: user, updatedBy: user };
    return { rows: { [SCHEMES]: [...list, rec] }, result: { ok: true as const, value: rec } };
  });
}

export async function updateScheme(id: number, input: any, expectedVersion: number | null, user: string): Promise<R<MarkingScheme>> {
  if (isCanonicalId(id)) return fail(409, BUILT_IN_READ_ONLY);
  const s = normScheme(input);
  const errs = validateScheme(s);
  if (errs.length) return fail(400, errs[0], errs);
  const usage = schemeUsage(id);
  return mutateJsonStores<any>([SCHEMES], (rows) => {
    const list = rows[SCHEMES] as MarkingScheme[];
    const i = list.findIndex((x) => Number(x.id) === Number(id));
    if (i < 0) return { rows: null, result: fail(404, 'Marking scheme not found.') };
    const cur = list[i];
    if (expectedVersion !== null && Number(cur.version) !== Number(expectedVersion)) return { rows: null, result: fail(409, 'This scheme was changed by someone else. Reload it before saving.') };
    if (list.some((x, j) => j !== i && x.name.toLowerCase() === s.name.toLowerCase() && x.status !== 'Archived')) return { rows: null, result: fail(409, 'A marking scheme with this name already exists.') };
    const removed = cur.rules.filter((r) => !s.rules.some((n) => n.questionType === r.questionType));
    if (removed.length && (usage.patterns.length || usage.tests.length)) {
      return { rows: null, result: fail(409, `Rule "${removed[0].questionType}" cannot be deleted: the scheme is used by ${usage.patterns.length} pattern(s) and ${usage.tests.length} test(s). Duplicate the scheme instead.`) };
    }
    const rec: MarkingScheme = { ...cur, ...s, version: Number(cur.version) + 1, updatedAt: now(), updatedBy: user };
    const next = [...list]; next[i] = rec;
    return { rows: { [SCHEMES]: next }, result: { ok: true as const, value: rec } };
  });
}

export async function duplicateScheme(id: number, user: string): Promise<R<MarkingScheme>> {
  const src = getScheme(id);
  if (!src) return fail(404, 'Marking scheme not found.');
  const names = new Set(readSchemes().map((s) => s.name.toLowerCase()));
  let name = `${src.name} (copy)`; let k = 2;
  while (names.has(name.toLowerCase())) name = `${src.name} (copy ${k++})`;
  return createScheme({ ...src, name }, user);
}

export async function setSchemeStatus(id: number, status: 'Active' | 'Archived', user: string): Promise<R<MarkingScheme>> {
  if (isCanonicalId(id)) return fail(409, BUILT_IN_READ_ONLY);
  if (status === 'Archived') {
    const u = schemeUsage(id);
    if (u.patterns.some((p: any) => readPatterns().find((x) => x.id === p.id)?.status === 'Draft') || u.tests.some((t: any) => readPapers().find((x) => x.id === t.id)?.status === 'Draft')) {
      return fail(409, 'This scheme is used by a draft pattern or test. Change those first, then archive it.');
    }
  }
  return mutateJsonStores<any>([SCHEMES], (rows) => {
    const list = rows[SCHEMES] as MarkingScheme[];
    const i = list.findIndex((x) => Number(x.id) === Number(id));
    if (i < 0) return { rows: null, result: fail(404, 'Marking scheme not found.') };
    const next = [...list]; next[i] = { ...list[i], status, version: Number(list[i].version) + 1, updatedAt: now(), updatedBy: user };
    return { rows: { [SCHEMES]: next }, result: { ok: true as const, value: next[i] } };
  });
}

export async function deleteScheme(id: number): Promise<R<{ id: number }>> {
  if (isCanonicalId(id)) return fail(409, BUILT_IN_READ_ONLY);
  const u = schemeUsage(id);
  const allRefs = schemeUsage(id, readPatterns().map((p) => ({ ...p, status: 'Draft' as const })), readPapers().map((p) => ({ ...p, status: 'Draft' as const })));
  if (u.patterns.length || u.tests.length || allRefs.patterns.length || allRefs.tests.length) return fail(409, 'This scheme is referenced by a pattern or test and cannot be deleted. Archive it instead.');
  return mutateJsonStores<any>([SCHEMES], (rows) => {
    const list = rows[SCHEMES] as MarkingScheme[];
    if (!list.some((x) => Number(x.id) === Number(id))) return { rows: null, result: fail(404, 'Marking scheme not found.') };
    return { rows: { [SCHEMES]: list.filter((x) => Number(x.id) !== Number(id)) }, result: { ok: true as const, value: { id } } };
  });
}

// ------------------------------------------------------------------ patterns
/** Validation for saving (structure) and, with forPublish, for publishing (completeness + verification). */
export function validatePattern(p: ReturnType<typeof normPattern>, forPublish: boolean, schemes = readSchemes()): string[] {
  const errs: string[] = [];
  const byId = new Map(schemes.map((s) => [Number(s.id), s]));
  if (!p.name) errs.push('Pattern name is required.');
  if (!(p.durationMinutes > 0 && p.durationMinutes <= 600)) errs.push('Total duration must be between 1 and 600 minutes.');
  const keys = new Set<string>();
  for (const s of p.sections) {
    if (keys.has(s.key)) errs.push(`Section key "${s.key}" is used twice.`);
    keys.add(s.key);
    if (!s.name) errs.push(`Section "${s.key}" needs a name.`);
    if (s.durationMinutes !== null && p.navigation.mode !== 'SEQUENTIAL') errs.push(`Section "${s.name || s.key}" has its own time; section timing needs sequential navigation.`);
    if (s.durationMinutes !== null && !(s.durationMinutes > 0)) errs.push(`Section "${s.name || s.key}": section time must be greater than 0.`);
    if (s.markingSchemeId !== null && !byId.has(s.markingSchemeId)) errs.push(`Section "${s.name || s.key}": marking scheme #${s.markingSchemeId} does not exist.`);
  }
  // "Verified" always carries its evidence: the official source must be recorded.
  if (p.verification?.status === 'VERIFIED' && !String(p.verification.source || '').trim()) errs.push('Record the official source (brochure / bulletin and page) before marking this configuration verified.');
  const timed = p.sections.filter((s) => s.durationMinutes !== null);
  const sumTimed = timed.reduce((m, s) => m + (s.durationMinutes || 0), 0);
  if (sumTimed > p.durationMinutes) errs.push(`Section times add up to ${sumTimed} minutes, more than the total ${p.durationMinutes}.`);
  if (p.navigation.mode === 'SEQUENTIAL' && timed.length && timed.length !== p.sections.length) errs.push('In sequential mode either every section has its own time or none does.');
  if (p.defaultMarkingSchemeId !== null && !byId.has(p.defaultMarkingSchemeId)) errs.push(`Default marking scheme #${p.defaultMarkingSchemeId} does not exist.`);
  const b = p.bonus;
  if (b.enabled) {
    if (!(b.questionCount > 0)) errs.push('Bonus questions are enabled: set how many.');
    const dist = b.distribution.reduce((m, d) => m + d.count, 0);
    if (b.distribution.length && dist !== b.questionCount) errs.push(`Bonus distribution adds up to ${dist}, but the bonus question count is ${b.questionCount}.`);
    if (b.separateTimer && !(Number(b.durationMinutes) > 0)) errs.push('The bonus timer is on: set the bonus time in minutes.');
    // A separate bonus timer is an exam rule: only on a configuration verified against the official source.
    if (b.separateTimer && (p.verification?.status !== 'VERIFIED' || !p.verification?.source)) errs.push('A separate bonus timer can only be switched on for an exam configuration verified against the official brochure (with its source recorded).');
    if (b.markingSchemeId !== null && !byId.has(b.markingSchemeId)) errs.push(`Bonus marking scheme #${b.markingSchemeId} does not exist.`);
    if (b.maxBonusScore !== null && !(b.maxBonusScore > 0)) errs.push('Maximum bonus score must be greater than 0 or empty.');
  }
  if (p.submission.minMinutesBeforeSubmit >= p.durationMinutes && p.durationMinutes > 0) errs.push('Minimum time before submitting must be shorter than the test.');
  if (forPublish) {
    if (!p.examId) errs.push('Choose the exam this pattern belongs to.');
    if (p.sections.length === 0) errs.push('Add at least one section.');
    for (const s of p.sections) {
      if (!(s.questionCount > 0)) errs.push(`Section "${s.name || s.key}" needs a question count.`);
      const sec = s.markingSchemeId !== null ? byId.get(s.markingSchemeId) : null;
      const def = p.defaultMarkingSchemeId !== null ? byId.get(p.defaultMarkingSchemeId) : null;
      for (const t of s.questionTypes) {
        const has = (sc?: MarkingScheme | null) => !!sc && sc.rules.some((r) => r.questionType === t || r.questionType === 'any');
        if (!has(sec) && !has(def)) errs.push(`Section "${s.name || s.key}": no marking rule for ${t} questions.`);
      }
      for (const sc of [sec, def]) if (sc && sc.status === 'Archived') errs.push(`Marking scheme "${sc.name}" is archived.`);
    }
    if (b.enabled && b.markingSchemeId === null && p.defaultMarkingSchemeId === null) errs.push('Bonus questions need a marking scheme.');
    if (p.verification.status !== 'VERIFIED' || !p.verification.source) errs.push('Verify the pattern against the official exam brochure (mark it verified and record the source) before publishing.');
  }
  return errs;
}

export function patternTotals(p: Pick<ExamPattern, 'sections' | 'bonus'>) {
  return { questions: p.sections.reduce((m, s) => m + s.questionCount, 0), bonus: p.bonus.enabled ? p.bonus.questionCount : 0 };
}

const keyOf = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'pattern';

export async function createPattern(input: any, user: string): Promise<R<ExamPattern>> {
  const p = normPattern(input);
  const errs = validatePattern(p, false);
  if (errs.length) return fail(400, errs[0], errs);
  return mutateJsonStores<any>([PATTERNS], (rows) => {
    const list = rows[PATTERNS] as ExamPattern[];
    let key = keyOf(p.name); let k = 2;
    while (list.some((x) => x.patternKey === key)) key = `${keyOf(p.name)}-${k++}`;
    const rec: ExamPattern = { id: storedId(list), patternKey: key, version: 1, status: 'Draft', ...p, publishedAt: null, createdAt: now(), updatedAt: now(), createdBy: user, updatedBy: user };
    return { rows: { [PATTERNS]: [...list, rec] }, result: { ok: true as const, value: rec } };
  });
}

export async function updatePattern(id: number, input: any, expectedUpdatedAt: string | null, user: string): Promise<R<ExamPattern>> {
  if (isCanonicalId(id)) return fail(409, BUILT_IN_READ_ONLY);
  const p = normPattern(input);
  const errs = validatePattern(p, false);
  if (errs.length) return fail(400, errs[0], errs);
  return mutateJsonStores<any>([PATTERNS], (rows) => {
    const list = rows[PATTERNS] as ExamPattern[];
    const i = list.findIndex((x) => Number(x.id) === Number(id));
    if (i < 0) return { rows: null, result: fail(404, 'Pattern not found.') };
    const cur = list[i];
    if (cur.status !== 'Draft') return { rows: null, result: fail(409, `A ${cur.status.toLowerCase()} pattern cannot be changed. Create a new version to make changes.`) };
    if (expectedUpdatedAt && cur.updatedAt !== expectedUpdatedAt) return { rows: null, result: fail(409, 'This pattern was changed by someone else. Reload it before saving.') };
    const rec: ExamPattern = { ...cur, ...p, updatedAt: now(), updatedBy: user };
    const next = [...list]; next[i] = rec;
    return { rows: { [PATTERNS]: next }, result: { ok: true as const, value: rec } };
  });
}

export async function publishPattern(id: number, user: string): Promise<R<ExamPattern>> {
  const cur = getPattern(id);
  if (!cur) return fail(404, 'Pattern not found.');
  if (cur.status !== 'Draft') return fail(409, 'Only a draft pattern can be published.');
  const errs = validatePattern(normPattern(cur), true);
  if (errs.length) return fail(400, errs[0], errs);
  return mutateJsonStores<any>([PATTERNS], (rows) => {
    const list = rows[PATTERNS] as ExamPattern[];
    const i = list.findIndex((x) => Number(x.id) === Number(id));
    if (i < 0 || list[i].status !== 'Draft' || list[i].updatedAt !== cur.updatedAt) return { rows: null, result: fail(409, 'The pattern changed while publishing. Reload and try again.') };
    const next = [...list]; next[i] = { ...list[i], status: 'Published', publishedAt: now(), updatedAt: now(), updatedBy: user };
    return { rows: { [PATTERNS]: next }, result: { ok: true as const, value: next[i] } };
  });
}

export async function newPatternVersion(id: number, user: string): Promise<R<ExamPattern>> {
  if (isCanonicalId(id)) return fail(409, BUILT_IN_READ_ONLY);
  return mutateJsonStores<any>([PATTERNS], (rows) => {
    const list = rows[PATTERNS] as ExamPattern[];
    const src = list.find((x) => Number(x.id) === Number(id));
    if (!src) return { rows: null, result: fail(404, 'Pattern not found.') };
    if (list.some((x) => x.patternKey === src.patternKey && x.status === 'Draft')) return { rows: null, result: fail(409, 'A draft version of this pattern already exists. Edit that draft instead.') };
    const version = Math.max(...list.filter((x) => x.patternKey === src.patternKey).map((x) => Number(x.version) || 1)) + 1;
    const { id: _i, publishedAt: _p, createdAt: _c, updatedAt: _u, createdBy: _cb, updatedBy: _ub, ...body } = src;
    const rec: ExamPattern = { ...body, id: storedId(list), version, status: 'Draft', verification: { ...src.verification, status: 'UNVERIFIED' }, publishedAt: null, createdAt: now(), updatedAt: now(), createdBy: user, updatedBy: user };
    return { rows: { [PATTERNS]: [...list, rec] }, result: { ok: true as const, value: rec } };
  });
}

export async function setPatternArchived(id: number, archived: boolean, user: string): Promise<R<ExamPattern>> {
  if (isCanonicalId(id)) return fail(409, BUILT_IN_READ_ONLY);
  return mutateJsonStores<any>([PATTERNS], (rows) => {
    const list = rows[PATTERNS] as ExamPattern[];
    const i = list.findIndex((x) => Number(x.id) === Number(id));
    if (i < 0) return { rows: null, result: fail(404, 'Pattern not found.') };
    const cur = list[i];
    // Archiving never changes content; restoring returns a pattern to Published if it was published before.
    const status = archived ? 'Archived' : cur.publishedAt ? 'Published' : 'Draft';
    const next = [...list]; next[i] = { ...cur, status, updatedAt: now(), updatedBy: user };
    return { rows: { [PATTERNS]: next }, result: { ok: true as const, value: next[i] } };
  });
}

export async function deletePattern(id: number): Promise<R<{ id: number }>> {
  if (isCanonicalId(id)) return fail(409, BUILT_IN_READ_ONLY);
  const cur = getPattern(id);
  if (!cur) return fail(404, 'Pattern not found.');
  if (cur.status !== 'Draft' || cur.publishedAt) return fail(409, 'Only a never-published draft can be deleted. Archive it instead.');
  if (patternUsage(id).length) return fail(409, 'Tests use this pattern. Archive it instead.');
  return mutateJsonStores<any>([PATTERNS], (rows) => ({ rows: { [PATTERNS]: (rows[PATTERNS] as ExamPattern[]).filter((x) => Number(x.id) !== Number(id)) }, result: { ok: true as const, value: { id } } }));
}

// ------------------------------------------------------------------ reference configurations (admin action; Draft + UNVERIFIED)
/**
 * Creates the reference marking schemes and draft patterns quoted in the platform brief, only when
 * they do not exist yet (matched by name). Nothing is published: each pattern stays UNVERIFIED until
 * an administrator checks it against the official brochure. COMEDK and MET are intentionally absent.
 */
export async function loadReferenceConfigurations(examIds: { BITSAT?: number | null; JEE?: number | null; VITEEE?: number | null }, user: string) {
  const want: Array<{ name: string; description: string; rules: any[] }> = [
    { name: 'Reference: +3 / -1 (single answer)', description: 'BITSAT reference: +3 correct, -1 incorrect, 0 unanswered.', rules: [{ questionType: 'any', correct: 3, incorrect: -1, unanswered: 0 }] },
    { name: 'Reference: JEE Main +4/-1 MCQ, +4/0 numerical', description: 'JEE Main reference from the brief: MCQ +4/-1, numerical +4/0.', rules: [{ questionType: 'objective', correct: 4, incorrect: -1, unanswered: 0 }, { questionType: 'numerical', correct: 4, incorrect: 0, unanswered: 0, numerical: { tolerance: 0, toleranceMode: 'ABSOLUTE', precision: null, rounding: 'NONE', integerOnly: false } }] },
    { name: 'Reference: +4 / 0 (single answer)', description: 'VITEEE reference from the brief: 100 questions, 400 marks (+4 each). The brief states no negative marking value; verify before use.', rules: [{ questionType: 'any', correct: 4, incorrect: 0, unanswered: 0 }] },
  ];
  const created: string[] = [];
  const ids: number[] = [];
  for (const w of want) {
    const existing = readSchemes().find((s) => s.name === w.name);
    if (existing) { ids.push(existing.id); continue; }
    const r = await createScheme(w, user);
    if (!r.ok) throw new Error(r.error);
    ids.push(r.value.id); created.push(`scheme: ${w.name}`);
  }
  const [s3, sJee, s4] = ids;
  const verification = { status: 'UNVERIFIED', source: '', note: 'Reference values from the platform brief. Check the official brochure before publishing.' };
  const patterns = [
    { name: 'BITSAT (reference)', examId: examIds.BITSAT ?? null, durationMinutes: 180, totalMarks: 390, defaultMarkingSchemeId: s3, navigation: { mode: 'FREE', allowSectionSwitch: true }, sections: [
      { key: 'PHY', name: 'Physics', questionCount: 30, questionTypes: ['objective'] },
      { key: 'CHE', name: 'Chemistry', questionCount: 30, questionTypes: ['objective'] },
      { key: 'MAT', name: 'Mathematics', questionCount: 40, questionTypes: ['objective'] },
      { key: 'ELR', name: 'English & Logical Reasoning', questionCount: 30, questionTypes: ['objective'] },
    ], bonus: { enabled: true, questionCount: 12, distribution: [{ label: 'Physics', count: 4 }, { label: 'Chemistry', count: 4 }, { label: 'Mathematics', count: 4 }], unlockRule: 'ALL_MAIN_ANSWERED', locksMainAnswers: true, canReturnToMain: false, separateTimer: false, markingSchemeId: s3 }, verification },
    { name: 'JEE Main (reference)', examId: examIds.JEE ?? null, durationMinutes: 180, totalMarks: 300, defaultMarkingSchemeId: sJee, navigation: { mode: 'FREE', allowSectionSwitch: true }, sections: [
      { key: 'PHY', name: 'Physics', questionCount: 25, questionTypes: ['objective', 'numerical'] },
      { key: 'CHE', name: 'Chemistry', questionCount: 25, questionTypes: ['objective', 'numerical'] },
      { key: 'MAT', name: 'Mathematics', questionCount: 25, questionTypes: ['objective', 'numerical'] },
    ], verification: { ...verification, note: `${verification.note} Each subject: 20 MCQ + 5 numerical.` } },
    { name: 'VITEEE (reference)', examId: examIds.VITEEE ?? null, durationMinutes: 150, totalMarks: 400, defaultMarkingSchemeId: s4, navigation: { mode: 'SEQUENTIAL', allowSectionSwitch: false, allowReturnToCompletedSections: false, allowEarlySectionSubmit: true }, sections: [
      { key: 'MB', name: 'Mathematics / Biology', questionCount: 40, questionTypes: ['objective'] },
      { key: 'PHY', name: 'Physics', questionCount: 25, questionTypes: ['objective'] },
      { key: 'CHE', name: 'Chemistry', questionCount: 25, questionTypes: ['objective'] },
      { key: 'APT', name: 'Aptitude', questionCount: 5, questionTypes: ['objective'] },
      { key: 'ENG', name: 'English', questionCount: 5, questionTypes: ['objective'] },
    ], verification: { ...verification, note: `${verification.note} The brief indicates sectional timing and possible section locking; the 150-minute total and section times are not confirmed.` } },
  ];
  for (const p of patterns) {
    if (readPatterns().some((x) => x.name === p.name)) continue;
    const r = await createPattern(p, user);
    if (!r.ok) throw new Error(`${p.name}: ${r.error}`);
    created.push(`pattern: ${p.name} (Draft, unverified)`);
  }
  return created;
}
