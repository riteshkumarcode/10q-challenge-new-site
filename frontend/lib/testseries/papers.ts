// ==============================================================================
// 10Q CHALLENGE — Individual tests (test-papers.json): builder, question assignment, publish snapshot,
// legacy migration planning.
//
// Working copy vs published snapshot: the test record is the admin's working copy. Students only ever
// use `published` (frozen pattern rules, marking schemes, sections and question ids). Publishing again
// creates a new snapshot version; attempts already started keep the snapshot they copied at start.
// Question content is snapshotted per attempt at start (unchanged behaviour of the existing engine).
// Questions are referenced by id; reuse never copies a question.
// ==============================================================================
import { visibleRecords } from '@/lib/testseries/import-visibility';
import { mutateJsonStores, readJsonArraySafe } from '../academic/json-store';
import { readQuestionsFromDb, type QuestionRecord } from '../db/questions';
import { readTestSeriesFromDb, type TestSeriesRecord } from '../db/test-series';
import { validateOverride } from './marking';
import { snapshotMaxMarks } from './score';
import { DEFAULT_BONUS, DEFAULT_NAV, DEFAULT_SUBMISSION, PAPERS, getPattern, normBonus, normNav, normSubmission, readSchemes } from './library';
import type { MarkingScheme, PaperSnapshot, QuestionMarkOverride, TestPaper, TestSection, TestType, TsQuestionType } from './types';
import { TEST_TYPES } from './types';

type R<T> = { ok: true; value: T } | { ok: false; status: number; error: string; details?: string[] };
const fail = (status: number, error: string, details?: string[]): { ok: false; status: number; error: string; details?: string[] } => ({ ok: false, status, error, details });
const now = () => new Date().toISOString();
const num = (v: unknown, d: number | null = null) => (v === null || v === undefined || v === '' ? d : Number.isFinite(Number(v)) ? Number(v) : d);
const str = (v: unknown, max = 500) => String(v ?? '').trim().slice(0, max);

export const readPapersStore = () => readJsonArraySafe<TestPaper>(PAPERS);
export const getPaper = (id: number) => readPapersStore().find((p) => Number(p.id) === Number(id)) || null;
export const papersForSeries = (seriesId: number) =>
  readPapersStore().filter((p) => Number(p.seriesId) === Number(seriesId)).sort((a, b) => (a.displayOrder ?? 1e9) - (b.displayOrder ?? 1e9) || a.id - b.id);

export function questionType(q: Pick<QuestionRecord, 'questionType'>): TsQuestionType {
  const t = String(q.questionType);
  return t === 'numerical' ? 'numerical' : t === 'multiple' ? 'multiple' : 'objective';
}

/** Next id: above every series id AND every test id, so a new test id never equals a series id. */
function nextPaperId(papers: TestPaper[], series: TestSeriesRecord[]) {
  return Math.max(0, ...papers.map((p) => Number(p.id) || 0), ...series.map((s) => Number(s.id) || 0)) + 1;
}

function normSections(input: any): TestSection[] {
  if (!Array.isArray(input)) return [];
  return input.slice(0, 20).map((s: any, i: number) => ({
    key: str(s?.key, 24).toUpperCase().replace(/[^A-Z0-9_]/g, '') || `S${i + 1}`,
    name: str(s?.name, 80) || `Section ${i + 1}`,
    subjectId: num(s?.subjectId),
    durationMinutes: num(s?.durationMinutes),
    markingSchemeId: num(s?.markingSchemeId),
    ...(s?.isBonus ? { isBonus: true } : {}),
    questionIds: Array.isArray(s?.questionIds) ? [...new Set<number>(s.questionIds.map(Number).filter((n: number) => Number.isInteger(n) && n > 0))] : [],
  }));
}

function normOverrides(input: any): { value: Record<string, QuestionMarkOverride>; error: string | null } {
  const out: Record<string, QuestionMarkOverride> = {};
  if (!input || typeof input !== 'object') return { value: out, error: null };
  for (const [k, v] of Object.entries(input)) {
    const o = { correct: Number((v as any)?.correct), incorrect: Number((v as any)?.incorrect), unanswered: Number((v as any)?.unanswered ?? 0) };
    const e = validateOverride(o);
    if (e) return { value: out, error: `Question #${k}: ${e}` };
    out[String(Number(k))] = o;
  }
  return { value: out, error: null };
}

/** Fields an administrator may set on a test. Structure (sections) is set here; question ids per section too. */
export function normPaperInput(input: any) {
  const ov = normOverrides(input?.questionOverrides);
  const testType = TEST_TYPES.includes(input?.testType) ? (input.testType as TestType) : 'CUSTOM';
  return {
    error: ov.error,
    value: {
      title: str(input?.title, 200),
      testType,
      durationMinutes: num(input?.durationMinutes, 0)!,
      instructions: str(input?.instructions, 5000),
      sections: normSections(input?.sections),
      defaultMarkingSchemeId: num(input?.defaultMarkingSchemeId),
      questionOverrides: ov.value,
      navigation: normNav(input?.navigation),
      bonus: normBonus(input?.bonus),
      submission: normSubmission(input?.submission),
      randomization: { shuffleQuestionsWithinSection: input?.randomization?.shuffleQuestionsWithinSection === true },
      availability: { startsAt: str(input?.availability?.startsAt, 40) || null, endsAt: str(input?.availability?.endsAt, 40) || null },
      attemptLimit: num(input?.attemptLimit) && Number(input.attemptLimit) > 0 ? Math.floor(Number(input.attemptLimit)) : null,
      resultVisibility: ['AFTER_WINDOW', 'HIDDEN'].includes(input?.resultVisibility) ? input.resultVisibility : 'IMMEDIATE',
      solutionVisibility: ['AFTER_WINDOW', 'HIDDEN'].includes(input?.solutionVisibility) ? input.solutionVisibility : 'WITH_RESULT',
    } as Omit<TestPaper, 'id' | 'seriesId' | 'patternId' | 'patternVersion' | 'status' | 'version' | 'published' | 'createdAt' | 'updatedAt'>,
  };
}

/** Structural validation of a working copy (always) and completeness (forPublish). */
export function validatePaper(p: Pick<TestPaper, 'title' | 'durationMinutes' | 'sections' | 'defaultMarkingSchemeId' | 'navigation' | 'bonus' | 'availability' | 'testType' | 'patternId' | 'legacyMarking'> & { questionOverrides?: Record<string, QuestionMarkOverride> }, forPublish: boolean, ctx?: { questions?: QuestionRecord[]; schemes?: MarkingScheme[] }): string[] {
  const errs: string[] = [];
  if (!p.title) errs.push('Test title is required.');
  if (!(p.durationMinutes > 0 && p.durationMinutes <= 600)) errs.push('Duration must be between 1 and 600 minutes.');
  const keys = new Set<string>();
  const seen = new Map<number, string>();
  for (const s of p.sections) {
    if (keys.has(s.key)) errs.push(`Section key "${s.key}" is used twice.`);
    keys.add(s.key);
    if (s.durationMinutes !== null && p.navigation.mode !== 'SEQUENTIAL') errs.push(`Section "${s.name}" has its own time; section timing needs sequential navigation.`);
    for (const q of s.questionIds) {
      if (seen.has(q)) errs.push(`Question #${q} appears in both "${seen.get(q)}" and "${s.name}".`);
      seen.set(q, s.name);
    }
  }
  const bonusSections = p.sections.filter((s) => s.isBonus);
  if (bonusSections.length > 1) errs.push('Only one bonus section is allowed.');
  if (bonusSections.length && !p.bonus.enabled) errs.push('A bonus section exists but bonus questions are switched off.');
  if (bonusSections.length && p.navigation.mode === 'SEQUENTIAL') errs.push('Bonus questions are only supported with free navigation.');
  const timed = p.sections.filter((s) => !s.isBonus && s.durationMinutes !== null);
  const sumTimed = timed.reduce((m, s) => m + (s.durationMinutes || 0), 0);
  if (sumTimed > p.durationMinutes) errs.push(`Section times add up to ${sumTimed} minutes, more than the test duration ${p.durationMinutes}.`);
  if (p.navigation.mode === 'SEQUENTIAL' && timed.length && timed.length !== p.sections.filter((s) => !s.isBonus).length) errs.push('In sequential mode either every section has its own time or none does.');
  if (p.availability.startsAt && p.availability.endsAt && new Date(p.availability.startsAt) >= new Date(p.availability.endsAt)) errs.push('The availability window ends before it starts.');
  if (p.bonus.enabled && p.bonus.separateTimer) {
    const pv = p.patternId ? getPattern(p.patternId) : null;
    if (!pv || pv.verification?.status !== 'VERIFIED' || !pv.verification?.source) errs.push('A separate bonus timer can only be used when the test is built from an exam configuration verified against the official brochure.');
  }
  for (const d of [p.availability.startsAt, p.availability.endsAt]) if (d && !Number.isFinite(new Date(d).getTime())) errs.push(`"${d}" is not a valid date.`);
  if (forPublish) {
    const qs = new Map(visibleRecords(ctx?.questions || readQuestionsFromDb()).map((q) => [Number(q.id), q]));
    const schemes = new Map((ctx?.schemes || readSchemes()).map((s) => [Number(s.id), s]));
    const main = p.sections.filter((s) => !s.isBonus);
    if (!main.length || main.every((s) => s.questionIds.length === 0)) errs.push('Assign at least one question.');
    // A question of an unfinished import (or a deleted question) can never be published.
    const unavailable = p.sections.flatMap((s) => s.questionIds).filter((qid) => !qs.has(Number(qid)));
    if (unavailable.length) errs.push(`Question(s) ${unavailable.slice(0, 10).map((x) => `#${x}`).join(', ')} are not available (deleted, or part of an import that has not finished). Remove them or wait for the import to finish.`);
    if (p.bonus.enabled && bonusSections[0] && p.bonus.questionCount && bonusSections[0].questionIds.length !== p.bonus.questionCount) errs.push(`The bonus section needs exactly ${p.bonus.questionCount} questions (it has ${bonusSections[0].questionIds.length}).`);
    if (p.bonus.enabled && !bonusSections.length) errs.push('Bonus questions are switched on: add the bonus section and its questions.');
    if (p.patternId && p.testType === 'FULL_MOCK') {
      const pat = getPattern(p.patternId);
      if (!pat) errs.push(`Pattern #${p.patternId} no longer exists.`);
      else for (const ps of pat.sections) {
        const s = p.sections.find((x) => x.key === ps.key);
        if (!s) errs.push(`Full mock: section "${ps.name}" from the pattern is missing.`);
        else if (s.questionIds.length !== ps.questionCount) errs.push(`Full mock: "${ps.name}" needs ${ps.questionCount} questions (it has ${s.questionIds.length}).`);
      }
      // Built-in exam configurations (BITSAT / JEE Main / VITEEE): the full mock must match the official structure.
      if (pat && (pat as any).builtIn) {
        if (p.durationMinutes !== pat.durationMinutes) errs.push(`Full mock: the duration must be ${pat.durationMinutes} minutes for ${pat.name} (it is ${p.durationMinutes}).`);
        if (!p.legacyMarking && p.defaultMarkingSchemeId !== pat.defaultMarkingSchemeId) errs.push(`Full mock: the marking scheme must be the one of ${pat.name}.`);
        if (Object.keys(p.questionOverrides || {}).length) errs.push('Full mock: per-question mark overrides are not allowed on a built-in exam configuration.');
        if (p.navigation.mode !== pat.navigation.mode) errs.push(`Full mock: navigation must be ${pat.navigation.mode.toLowerCase()} for ${pat.name}.`);
        for (const ps of pat.sections) {
          const s = p.sections.find((x) => x.key === ps.key);
          if (s && (s.durationMinutes ?? null) !== (ps.durationMinutes ?? null)) errs.push(`Full mock: "${ps.name}" must have ${ps.durationMinutes ? `${ps.durationMinutes} minutes` : 'no separate time'}.`);
          if (!ps.subjectId) { errs.push(`Full mock: "${ps.name}" has no subject linked; create the subject first.`); continue; }
          for (const qid of s?.questionIds || []) { const q = qs.get(qid); if (q && Number(q.subjectId) !== Number(ps.subjectId)) errs.push(`Full mock: question #${qid} in "${ps.name}" belongs to another subject.`); }
        }
        if (pat.bonus.enabled !== p.bonus.enabled) errs.push(`Full mock: bonus questions must be ${pat.bonus.enabled ? 'on' : 'off'} for ${pat.name}.`);
        if (pat.bonus.enabled && bonusSections[0]) {
          const want = new Map<number, number>();
          for (const d of pat.bonus.distribution) if (d.subjectId && d.count > 0) want.set(Number(d.subjectId), (want.get(Number(d.subjectId)) || 0) + d.count);
          const have = new Map<number, number>();
          for (const qid of bonusSections[0].questionIds) { const q = qs.get(qid); if (q) have.set(Number(q.subjectId), (have.get(Number(q.subjectId)) || 0) + 1); }
          for (const [sid, n] of have) if (!want.has(sid)) errs.push(`Full mock: the bonus has ${n} question(s) of a subject that has no bonus questions.`);
          for (const d of pat.bonus.distribution) {
            if (!d.count) continue;
            if (!d.subjectId) { errs.push(`Full mock: bonus "${d.label}" has no subject linked.`); continue; }
            const got = have.get(Number(d.subjectId)) || 0, need = want.get(Number(d.subjectId)) || 0;
            if (got !== need) errs.push(`Full mock: the bonus needs ${need} ${d.label} question(s) (it has ${got}).`);
          }
          if (pat.bonus.locksMainAnswers !== p.bonus.locksMainAnswers || pat.bonus.canReturnToMain !== p.bonus.canReturnToMain || pat.bonus.unlockRule !== p.bonus.unlockRule || p.bonus.separateTimer !== pat.bonus.separateTimer) errs.push(`Full mock: the bonus rules must match ${pat.name}.`);
        }
      }
    }
    const pat = p.patternId ? getPattern(p.patternId) : null;
    for (const s of p.sections) {
      const allowed = pat?.sections.find((x) => x.key === s.key)?.questionTypes;
      const secScheme = s.isBonus ? schemes.get(Number(p.bonus.markingSchemeId ?? s.markingSchemeId)) : s.markingSchemeId !== null ? schemes.get(s.markingSchemeId) : null;
      const defScheme = p.defaultMarkingSchemeId !== null ? schemes.get(p.defaultMarkingSchemeId) : null;
      if (s.markingSchemeId !== null && !schemes.has(s.markingSchemeId)) errs.push(`Section "${s.name}": marking scheme #${s.markingSchemeId} does not exist.`);
      for (const sc of [secScheme, defScheme]) if (sc && sc.status === 'Archived') errs.push(`Marking scheme "${sc.name}" is archived.`);
      for (const qid of s.questionIds) {
        const q = qs.get(qid);
        if (!q) { errs.push(`Question #${qid} (section "${s.name}") does not exist.`); continue; }
        if (q.isActive === false) errs.push(`Question #${qid} (section "${s.name}") is inactive.`);
        const t = questionType(q);
        if (allowed && !allowed.includes(t)) errs.push(`Question #${qid} is ${t}, which section "${s.name}" of the pattern does not allow.`);
        if (p.legacyMarking) continue;
        if (p.questionOverrides?.[String(qid)]) continue;
        const has = (sc?: MarkingScheme | null) => !!sc && sc.rules.some((r) => r.questionType === t || r.questionType === 'any');
        if (!has(secScheme) && !has(defScheme)) errs.push(`Question #${qid} (${t}, section "${s.name}") has no marking rule. Choose a marking scheme that covers ${t} questions.`);
      }
    }
    if (!p.legacyMarking && p.defaultMarkingSchemeId === null && p.sections.some((s) => s.markingSchemeId === null && !(s.isBonus && p.bonus.markingSchemeId !== null))) errs.push('Choose a default marking scheme (or one for every section).');
  }
  return errs;
}

/** The frozen snapshot students use. Pure apart from reading schemes. */
export function buildSnapshot(p: TestPaper, user: string, schemes = readSchemes(), questions = readQuestionsFromDb()): PaperSnapshot {
  const used: Record<string, MarkingScheme> = {};
  let defaultSchemeKey: string;
  if (p.legacyMarking) {
    const lm = p.legacyMarking;
    used.legacy = { id: 0, name: `Migrated marking (+${lm.positiveMarks} / -${lm.negativeMarks})`, status: 'Active', rules: [{ id: 'legacy', questionType: 'any', correct: lm.positiveMarks, incorrect: -Math.abs(lm.negativeMarks), unanswered: 0 }], caps: { sectionMax: null, overallMax: null, minimumTotal: null }, version: 1, createdAt: p.createdAt, updatedAt: p.createdAt };
    defaultSchemeKey = 'legacy';
  } else {
    defaultSchemeKey = String(p.defaultMarkingSchemeId ?? '');
  }
  const byId = new Map(schemes.map((s) => [String(s.id), s]));
  for (const id of [p.defaultMarkingSchemeId, p.bonus.markingSchemeId, ...p.sections.map((s) => s.markingSchemeId)]) {
    if (id === null || id === undefined) continue;
    const s = byId.get(String(id));
    if (s) used[String(id)] = JSON.parse(JSON.stringify(s));
  }
  const pat = p.patternId ? getPattern(p.patternId) : null;
  const snap: PaperSnapshot = {
    version: (p.published?.version || 0) + 1,
    publishedAt: now(),
    publishedBy: user,
    durationMinutes: p.durationMinutes,
    sections: JSON.parse(JSON.stringify(p.sections)),
    navigation: { ...p.navigation },
    bonus: JSON.parse(JSON.stringify(p.bonus)),
    submission: { ...p.submission },
    schemes: used,
    defaultSchemeKey,
    questionOverrides: { ...(p.questionOverrides || {}) },
    pattern: pat ? { id: pat.id, patternKey: pat.patternKey, version: pat.version, name: pat.name } : null,
    maxMarks: 0,
  };
  const qmap = new Map(questions.map((q) => [Number(q.id), q]));
  snap.maxMarks = snapshotMaxMarks(snap, (qid) => (qmap.get(qid) ? questionType(qmap.get(qid)!) : null)).main;
  return snap;
}

function sectionsFromPattern(patternId: number | null) {
  const pat = patternId ? getPattern(patternId) : null;
  if (!pat) return null;
  const sections: TestSection[] = pat.sections.map((s) => ({ key: s.key, name: s.name, subjectId: s.subjectId, durationMinutes: s.durationMinutes, markingSchemeId: s.markingSchemeId, questionIds: [] }));
  if (pat.bonus.enabled) sections.push({ key: 'BONUS', name: 'Bonus questions', subjectId: null, durationMinutes: null, markingSchemeId: pat.bonus.markingSchemeId, isBonus: true, questionIds: [] });
  return { pat, sections };
}

// ------------------------------------------------------------------ mutations
export async function createPaper(input: any, user: string, opts: { importId?: string } = {}): Promise<R<TestPaper>> {
  const seriesId = num(input?.seriesId);
  const series = readTestSeriesFromDb();
  if (!seriesId || !series.some((s) => Number(s.id) === seriesId)) return fail(400, 'Choose an existing test series.');
  const { value, error } = normPaperInput(input);
  if (error) return fail(400, error);
  const patternId = num(input?.patternId);
  let fromPattern = null as ReturnType<typeof sectionsFromPattern>;
  if (patternId) {
    fromPattern = sectionsFromPattern(patternId);
    if (!fromPattern) return fail(400, 'The selected pattern does not exist.');
    if (fromPattern.pat.status === 'Archived') return fail(400, 'The selected pattern is archived.');
  }
  const rec: Omit<TestPaper, 'id'> = {
    seriesId,
    ...value,
    patternId: fromPattern ? fromPattern.pat.id : null,
    patternVersion: fromPattern ? fromPattern.pat.version : null,
    ...(fromPattern ? {
      durationMinutes: value.durationMinutes || fromPattern.pat.durationMinutes,
      sections: value.sections.length ? value.sections : fromPattern.sections,
      defaultMarkingSchemeId: value.defaultMarkingSchemeId ?? fromPattern.pat.defaultMarkingSchemeId,
      navigation: input?.navigation ? value.navigation : { ...fromPattern.pat.navigation },
      bonus: input?.bonus ? value.bonus : { ...fromPattern.pat.bonus },
      submission: input?.submission ? value.submission : { ...fromPattern.pat.submission },
    } : {}),
    status: 'Draft',
    version: 1,
    published: null,
    createdAt: now(), updatedAt: now(), createdBy: user, updatedBy: user,
  };
  if (!rec.sections.length) rec.sections = [{ key: 'MAIN', name: 'Questions', subjectId: null, durationMinutes: null, markingSchemeId: null, questionIds: [] }];
  const errs = validatePaper(rec, false);
  if (errs.length) return fail(400, errs[0], errs);
  return mutateJsonStores<any>([PAPERS], (rows) => {
    const list = rows[PAPERS] as TestPaper[];
    const paper: TestPaper = { id: nextPaperId(list, series), ...rec, ...(opts.importId ? { importId: opts.importId } : {}) };
    return { rows: { [PAPERS]: [...list, paper] }, result: { ok: true as const, value: paper } };
  });
}

export async function updatePaper(id: number, input: any, expectedVersion: number | null, user: string): Promise<R<TestPaper>> {
  const { value, error } = normPaperInput(input);
  if (error) return fail(400, error);
  return mutateJsonStores<any>([PAPERS], (rows) => {
    const list = rows[PAPERS] as TestPaper[];
    const i = list.findIndex((x) => Number(x.id) === Number(id));
    if (i < 0) return { rows: null, result: fail(404, 'Test not found.') };
    const cur = list[i];
    if (cur.status === 'Archived') return { rows: null, result: fail(409, 'Restore the test before editing it.') };
    if (expectedVersion !== null && Number(cur.version) !== Number(expectedVersion)) return { rows: null, result: fail(409, 'This test was changed by someone else. Reload it before saving.', [`current version ${cur.version}`]) };
    const next: TestPaper = { ...cur, ...value, version: Number(cur.version) + 1, updatedAt: now(), updatedBy: user, ...(cur.legacy ? { detached: true } : {}) };
    if (cur.legacy && cur.legacyMarking) next.legacyMarking = cur.legacyMarking; // migrated marking is kept until a scheme is chosen
    if (next.defaultMarkingSchemeId !== null) delete next.legacyMarking;
    const errs = validatePaper(next, false);
    if (errs.length) return { rows: null, result: fail(400, errs[0], errs) };
    const out = [...list]; out[i] = next;
    return { rows: { [PAPERS]: out }, result: { ok: true as const, value: next } };
  });
}

/** Replace the question ids of one section (ordered). Questions are referenced, never copied. */
export async function setSectionQuestions(id: number, sectionKey: string, questionIds: unknown, expectedVersion: number | null, user: string, opts: { importId?: string } = {}): Promise<R<TestPaper>> {
  const ids = Array.isArray(questionIds) ? questionIds.map(Number).filter((n) => Number.isInteger(n) && n > 0) : null;
  if (!ids) return fail(400, 'questionIds must be a list of question ids.');
  if (new Set(ids).size !== ids.length) return fail(400, 'A question can appear only once in a section.');
  // Questions of an unfinished import cannot be placed in a test, except by that import itself.
  const all = readQuestionsFromDb();
  const visible = new Set(visibleRecords(all).map((q) => Number(q.id)));
  const qs = new Map(all.filter((q) => visible.has(Number(q.id)) || (opts.importId && q.importId === opts.importId)).map((q) => [Number(q.id), q]));
  const missing = ids.filter((q) => !qs.has(q));
  if (missing.length) return fail(400, `Question(s) not found: ${missing.slice(0, 10).join(', ')}.`);
  const inactive = ids.filter((q) => qs.get(q)!.isActive === false);
  if (inactive.length) return fail(400, `Inactive question(s) cannot be assigned: ${inactive.slice(0, 10).join(', ')}.`);
  return mutateJsonStores<any>([PAPERS], (rows) => {
    const list = rows[PAPERS] as TestPaper[];
    const i = list.findIndex((x) => Number(x.id) === Number(id));
    if (i < 0) return { rows: null, result: fail(404, 'Test not found.') };
    const cur = list[i];
    if (cur.status === 'Archived') return { rows: null, result: fail(409, 'Restore the test before editing it.') };
    if (expectedVersion !== null && Number(cur.version) !== Number(expectedVersion)) return { rows: null, result: fail(409, 'This test was changed by someone else. Reload it before saving.') };
    const si = cur.sections.findIndex((s) => s.key === sectionKey);
    if (si < 0) return { rows: null, result: fail(404, `Section "${sectionKey}" not found.`) };
    const elsewhere = ids.filter((q) => cur.sections.some((s, j) => j !== si && s.questionIds.includes(q)));
    if (elsewhere.length) return { rows: null, result: fail(409, `Question(s) already in another section of this test: ${elsewhere.slice(0, 10).join(', ')}.`) };
    const pat = cur.patternId ? getPattern(cur.patternId) : null;
    const allowed = pat?.sections.find((s) => s.key === sectionKey)?.questionTypes;
    if (allowed) {
      const bad = ids.filter((q) => !allowed.includes(questionType(qs.get(q)!)));
      if (bad.length) return { rows: null, result: fail(400, `Question(s) ${bad.slice(0, 10).join(', ')} have a type this section does not allow (${allowed.join(', ')}).`) };
    }
    const sections = cur.sections.map((s, j) => (j === si ? { ...s, questionIds: ids } : s));
    const next: TestPaper = { ...cur, sections, version: Number(cur.version) + 1, updatedAt: now(), updatedBy: user, ...(cur.legacy ? { detached: true } : {}) };
    const out = [...list]; out[i] = next;
    return { rows: { [PAPERS]: out }, result: { ok: true as const, value: next } };
  });
}

export async function publishPaper(id: number, user: string): Promise<R<TestPaper>> {
  const cur = getPaper(id);
  if (!cur) return fail(404, 'Test not found.');
  if (cur.status === 'Archived') return fail(409, 'Restore the test before publishing it.');
  const errs = validatePaper(cur, true);
  if (errs.length) return fail(400, errs[0], errs);
  const snap = buildSnapshot(cur, user);
  return mutateJsonStores<any>([PAPERS], (rows) => {
    const list = rows[PAPERS] as TestPaper[];
    const i = list.findIndex((x) => Number(x.id) === Number(id));
    if (i < 0 || Number(list[i].version) !== Number(cur.version)) return { rows: null, result: fail(409, 'The test changed while publishing. Reload and try again.') };
    const next: TestPaper = { ...list[i], status: 'Published', published: snap, version: Number(list[i].version) + 1, updatedAt: now(), updatedBy: user };
    const out = [...list]; out[i] = next;
    return { rows: { [PAPERS]: out }, result: { ok: true as const, value: next } };
  });
}

/** Unpublish: students can no longer START it; attempts in progress continue on their own snapshot. */
export async function setPaperStatus(id: number, status: 'Draft' | 'Archived' | 'Restore', user: string): Promise<R<TestPaper>> {
  return mutateJsonStores<any>([PAPERS], (rows) => {
    const list = rows[PAPERS] as TestPaper[];
    const i = list.findIndex((x) => Number(x.id) === Number(id));
    if (i < 0) return { rows: null, result: fail(404, 'Test not found.') };
    const cur = list[i];
    const target = status === 'Restore' ? 'Draft' : status;
    const next: TestPaper = { ...cur, status: target, version: Number(cur.version) + 1, updatedAt: now(), updatedBy: user };
    const out = [...list]; out[i] = next;
    return { rows: { [PAPERS]: out }, result: { ok: true as const, value: next } };
  });
}

export async function duplicatePaper(id: number, user: string, targetSeriesId?: number | null): Promise<R<TestPaper>> {
  const cur = getPaper(id);
  if (!cur) return fail(404, 'Test not found.');
  const { id: _id, published: _p, legacy: _l, createdAt: _c, updatedAt: _u, createdBy: _cb, updatedBy: _ub, displayOrder: _d, ...body } = cur;
  return createPaper({ ...body, seriesId: targetSeriesId || cur.seriesId, title: `${cur.title} (copy)`, patternId: null }, user).then((r) => {
    if (!r.ok) return r;
    // keep the pattern reference of the source (createPaper re-derives sections only when patternId is passed)
    return mutateJsonStores<any>([PAPERS], (rows) => {
      const list = rows[PAPERS] as TestPaper[];
      const i = list.findIndex((x) => x.id === r.value.id);
      const next = { ...list[i], patternId: cur.patternId, patternVersion: cur.patternVersion, ...(cur.legacyMarking ? { legacyMarking: cur.legacyMarking } : {}) };
      const out = [...list]; out[i] = next;
      return { rows: { [PAPERS]: out }, result: { ok: true as const, value: next } };
    });
  });
}

/**
 * Rollback of an unfinished import: take the given questions out of every DRAFT test (migrated tests
 * follow the series list by themselves). A published / archived test that holds one of them is never
 * changed; it is reported, and the caller then keeps the questions.
 */
export async function stripQuestionsFromDraftPapers(ids: Set<number>, user: string): Promise<{ changed: number[]; blocked: Array<{ id: number; status: string }> }> {
  return mutateJsonStores<any>([PAPERS], (rows) => {
    const list = rows[PAPERS] as TestPaper[];
    const changed: number[] = [], blocked: Array<{ id: number; status: string }> = [];
    const next = list.map((p) => {
      if (p.legacy && !p.detached) return p;
      const hit = p.sections.some((s) => s.questionIds.some((q) => ids.has(Number(q))));
      if (!hit) return p;
      if (p.status !== 'Draft' || p.published) { blocked.push({ id: Number(p.id), status: p.status }); return p; }
      changed.push(Number(p.id));
      return { ...p, sections: p.sections.map((s) => ({ ...s, questionIds: s.questionIds.filter((q) => !ids.has(Number(q))) })), version: Number(p.version) + 1, updatedAt: now(), updatedBy: user };
    });
    return { rows: changed.length ? { [PAPERS]: next } : null, result: { changed, blocked } };
  });
}

export async function deletePaper(id: number, attemptCount: number): Promise<R<{ id: number }>> {
  const cur = getPaper(id);
  if (!cur) return fail(404, 'Test not found.');
  if (cur.published || cur.legacy) return fail(409, 'A test that has been published (or migrated) cannot be deleted. Archive it instead.');
  if (attemptCount > 0) return fail(409, 'This test has attempts and cannot be deleted. Archive it instead.');
  return mutateJsonStores<any>([PAPERS], (rows) => ({ rows: { [PAPERS]: (rows[PAPERS] as TestPaper[]).filter((x) => Number(x.id) !== Number(id)) }, result: { ok: true as const, value: { id } } }));
}

/**
 * Rollback of an import step: put a test back exactly as it was, but only while it is still at the
 * version the import left it at (someone else's later edit is never overwritten).
 */
export async function restorePaperRecord(before: TestPaper, expectedVersion: number): Promise<R<TestPaper>> {
  return mutateJsonStores<any>([PAPERS], (rows) => {
    const list = rows[PAPERS] as TestPaper[];
    const i = list.findIndex((x) => Number(x.id) === Number(before.id));
    if (i < 0) return { rows: null, result: fail(404, 'Test not found.') };
    if (Number(list[i].version) !== Number(expectedVersion)) return { rows: null, result: fail(409, `Test #${before.id} was changed meanwhile (version ${list[i].version}).`) };
    const out = [...list]; out[i] = before;
    return { rows: { [PAPERS]: out }, result: { ok: true as const, value: before } };
  });
}

// ------------------------------------------------------------------ legacy migration (pure planner)
export interface LegacyPlanProblem { seriesId: number | null; code: string; detail: string }

/**
 * One migrated test per existing series (id = seriesId). Exactly reproduces what the previous engine
 * did: question order = series.questionIds, marking = series.markingScheme or the engine's default
 * (+3 BITSAT / +4 otherwise, -1), free navigation, no bonus. Stops (problems) instead of guessing.
 */
export function planLegacyPapers(series: TestSeriesRecord[], questions: QuestionRecord[], papers: TestPaper[]) {
  const problems: LegacyPlanProblem[] = [];
  const create: TestPaper[] = [];
  const ids = series.map((s) => Number(s.id));
  for (const d of ids.filter((x, i) => ids.indexOf(x) !== i)) problems.push({ seriesId: d, code: 'DUPLICATE_SERIES_ID', detail: `Series id ${d} appears more than once.` });
  const qmap = new Map(questions.map((q) => [Number(q.id), q]));
  const owner = new Map<number, number>();
  for (const s of series) {
    for (const qid of (s.questionIds || []).map(Number)) {
      if (owner.has(qid) && owner.get(qid) !== Number(s.id)) problems.push({ seriesId: Number(s.id), code: 'QUESTION_IN_TWO_SERIES', detail: `Question #${qid} is listed by series ${owner.get(qid)} and ${s.id}.` });
      owner.set(qid, Number(s.id));
    }
  }
  for (const s of series) {
    const sid = Number(s.id);
    const existing = papers.find((p) => Number(p.id) === sid);
    if (existing) {
      if (Number(existing.seriesId) !== sid) problems.push({ seriesId: sid, code: 'TEST_ID_TAKEN', detail: `Test #${sid} exists but belongs to series ${existing.seriesId}.` });
      continue; // already migrated
    }
    if (papers.some((p) => Number(p.seriesId) === sid && p.legacy)) continue;
    const qids = (s.questionIds || []).map(Number);
    const missing = qids.filter((q) => !qmap.has(q));
    if (missing.length) { problems.push({ seriesId: sid, code: 'MISSING_QUESTIONS', detail: `Series ${sid} lists question(s) that do not exist: ${missing.join(', ')}.` }); continue; }
    const dupe = qids.filter((q, i) => qids.indexOf(q) !== i);
    if (dupe.length) { problems.push({ seriesId: sid, code: 'DUPLICATE_QUESTIONS', detail: `Series ${sid} lists question(s) twice: ${[...new Set(dupe)].join(', ')}.` }); continue; }
    const ms: any = s.markingScheme || null;
    const overrides = ms?.sectionOverrides && typeof ms.sectionOverrides === 'object' ? ms.sectionOverrides : {};
    if (Object.keys(overrides).length) { problems.push({ seriesId: sid, code: 'SUBJECT_OVERRIDES', detail: `Series ${sid} has subject marking overrides that the previous engine never applied to attempts; decide manually.` }); continue; }
    const isBitsat = String(s.examTag || '').toLowerCase().includes('bitsat');
    const pos = ms && Number.isFinite(Number(ms.positiveMarks)) ? Number(ms.positiveMarks) : isBitsat ? 3 : 4;
    const neg = ms && Number.isFinite(Number(ms.negativeMarks)) ? Number(ms.negativeMarks) : 1;
    const anyS: any = s;
    const limit = Number(anyS.maxAttempts || anyS.allowedAttempts);
    const paper: TestPaper = {
      id: sid,
      seriesId: sid,
      title: s.title,
      testType: 'CUSTOM',
      patternId: null,
      patternVersion: null,
      durationMinutes: Number(s.durationMinutes) || 0,
      instructions: Array.isArray(s.instructions) ? s.instructions.join('\n') : String(s.instructions || ''),
      sections: [{ key: 'MAIN', name: 'All questions', subjectId: null, durationMinutes: null, markingSchemeId: null, questionIds: qids }],
      defaultMarkingSchemeId: null,
      legacyMarking: { positiveMarks: pos, negativeMarks: neg, subjectOverrides: {}, source: ms ? 'series.markingScheme' : `engine default (${isBitsat ? 'BITSAT +3' : '+4'} / -1)` },
      questionOverrides: {},
      navigation: { ...DEFAULT_NAV, allowSectionSwitch: true },
      bonus: { ...DEFAULT_BONUS },
      submission: { ...DEFAULT_SUBMISSION },
      randomization: { shuffleQuestionsWithinSection: false },
      availability: { startsAt: s.startDate || null, endsAt: s.endDate || null },
      attemptLimit: Number.isInteger(limit) && limit > 0 ? limit : null,
      resultVisibility: 'IMMEDIATE',
      solutionVisibility: 'WITH_RESULT',
      status: s.status === 'Archived' ? 'Archived' : s.status === 'Published' ? 'Published' : 'Draft',
      version: 1,
      published: null,
      legacy: true,
      createdAt: s.createdAt || now(),
      updatedAt: now(),
      createdBy: 'migration',
      updatedBy: 'migration',
    };
    create.push(paper);
  }
  return { create, problems };
}

/**
 * Migrated tests that were not edited in the Test Builder mirror their series exactly as the previous
 * engine read it (question list, duration, marking, window, status), and their published snapshot is
 * refreshed when that changes — so linker edits keep reaching NEW attempts as before. Attempts
 * already started keep their own snapshot. Called after every successful series write.
 */
export async function syncLegacyTestFromSeries(series: TestSeriesRecord): Promise<void> {
  const cur = getPaper(series.id);
  if (!cur || !cur.legacy || cur.detached || Number(cur.seriesId) !== Number(series.id)) return;
  // Questions of an unfinished import are not visible: while one is in the series list the plan reports
  // a missing question and the live test keeps its last good state; the import re-syncs after its commit.
  const plan = planLegacyPapers([series], visibleRecords(readQuestionsFromDb()), []);
  const fresh = plan.create[0];
  if (!fresh) return; // problem (e.g. missing question): keep the last good state, never guess
  const pick = (p: TestPaper) => JSON.stringify([p.title, p.durationMinutes, p.sections[0]?.questionIds, p.legacyMarking?.positiveMarks, p.legacyMarking?.negativeMarks, p.availability, p.attemptLimit, p.status, p.instructions]);
  if (pick(fresh) === pick(cur) && (cur.status !== 'Published' || cur.published)) return;
  await mutateJsonStores<any>([PAPERS], (rows) => {
    const list = rows[PAPERS] as TestPaper[];
    const i = list.findIndex((x) => Number(x.id) === Number(series.id));
    if (i < 0 || !list[i].legacy || list[i].detached) return { rows: null, result: null };
    const base = list[i];
    const next: TestPaper = { ...base, title: fresh.title, durationMinutes: fresh.durationMinutes, instructions: fresh.instructions, sections: fresh.sections, legacyMarking: fresh.legacyMarking, availability: fresh.availability, attemptLimit: fresh.attemptLimit, status: fresh.status, version: Number(base.version) + 1, updatedAt: now(), updatedBy: 'series-sync' };
    if (next.status === 'Published' && next.sections[0].questionIds.length) next.published = buildSnapshot(next, 'series-sync', []);
    const out = [...list]; out[i] = next;
    return { rows: { [PAPERS]: out }, result: null };
  });
}

/** Snapshot for a migrated Published test, built from the same data the old engine read. */
export function legacySnapshotFor(p: TestPaper, questions: QuestionRecord[]): PaperSnapshot | null {
  if (p.status !== 'Published' || !p.sections.some((s) => s.questionIds.length)) return null;
  return buildSnapshot(p, 'migration', [], questions);
}
