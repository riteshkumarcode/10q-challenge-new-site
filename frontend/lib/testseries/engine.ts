// ==============================================================================
// 10Q CHALLENGE — Student test engine v2 (sections, sectional timers, locks, bonus questions,
// server-side time accounting). Same store, lock and session guard as the existing engine
// (lib/db/test-attempts.ts); attempts carry `v2` (AttemptV2State) and `engineVersion: 2`.
//
// Every rule is enforced on the server with SERVER time:
//   * overall expiry (attempt.expiresAt) and section deadlines (SEQUENTIAL mode, advanced lazily:
//     when a section's time is over it is completed at its deadline and the next one starts then);
//   * answers only for the current section (SEQUENTIAL), never for a completed section;
//   * bonus questions only after unlocking; main answers frozen after unlocking when configured;
//   * time per question from navigation events, clamped (never after expiry, max 30 min a segment).
// The client clock is never trusted; it only receives remaining seconds.
// ==============================================================================
import { visibleRecords } from '@/lib/testseries/import-visibility';
import crypto from 'node:crypto';
import { readChaptersFromDb } from '../db/chapters';
import { readQuestionsFromDb, type QuestionRecord } from '../db/questions';
import { readSubjectsFromDb } from '../db/subjects';
import { examSessionGuard, withAttemptStoreLock, type TestAttemptRecord } from '../db/test-attempts';
import { isAnswered, parseNumericResponse, r2 } from './marking';
import { questionType } from './papers';
import { scoreAttempt, type AttemptScore } from './score';
import type { AttemptV2State, PaperSnapshot, TestPaper, TestSection } from './types';
import { chapterLabel } from '../db/question-identity';

export const ENGINE_VERSION = 2;
export const EVALUATOR_V2 = '2.0.0';
const SEGMENT_CAP_MS = 30 * 60_000;
const MAX_TRANSITIONS = 2000;

type Fail = { ok: false; status: number; code: string; error: string };
type Ok<T> = { ok: true; value: T };
const fail = (status: number, code: string, error: string): Fail => ({ ok: false, status, code, error });
const iso = (ms: number) => new Date(ms).toISOString();
const ms = (s: string | null | undefined) => (s ? new Date(s).getTime() : NaN);

export const isV2 = (a: any): a is TestAttemptRecord & { v2: AttemptV2State } => !!a?.v2 && a.v2.engineVersion === 2;

// ------------------------------------------------------------------ helpers
export function sectionOf(v2: AttemptV2State, qid: number): TestSection | null {
  return v2.snapshot.sections.find((s) => s.questionIds.includes(qid)) || null;
}
const mainSections = (snap: PaperSnapshot) => snap.sections.filter((s) => !s.isBonus);
const sequential = (snap: PaperSnapshot) => snap.navigation.mode === 'SEQUENTIAL';

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Lazily close timed-out sequential sections (each closes at its deadline; the next starts then). */
export function advanceClock(a: TestAttemptRecord & { v2: AttemptV2State }, nowMs: number): boolean {
  const v2 = a.v2;
  if (!sequential(v2.snapshot)) return false;
  let changed = false;
  const order = mainSections(v2.snapshot);
  let idx = order.findIndex((s) => s.key === v2.currentSectionKey);
  while (idx >= 0) {
    const st = v2.sections[order[idx].key];
    const dl = ms(st?.deadlineAt);
    if (!st || st.completedAt || !Number.isFinite(dl) || dl > nowMs) break;
    st.completedAt = st.deadlineAt;
    changed = true;
    const next = order[idx + 1];
    if (!next) break;
    const nst = v2.sections[next.key];
    nst.startedAt = st.deadlineAt;
    nst.deadlineAt = next.durationMinutes ? iso(Math.min(dl + next.durationMinutes * 60_000, ms(a.expiresAt))) : null;
    v2.transitions.push({ at: st.deadlineAt!, from: order[idx].key, to: next.key });
    v2.currentSectionKey = next.key;
    idx++;
  }
  return changed;
}

function closeViewing(a: TestAttemptRecord & { v2: AttemptV2State }, nowMs: number) {
  const v = a.v2.viewing;
  if (!v) return;
  const end = Math.min(nowMs, ms(a.expiresAt));
  const add = Math.max(0, Math.min(end - ms(v.since), SEGMENT_CAP_MS));
  const act = a.v2.activity[String(v.questionId)];
  if (act && Number.isFinite(add)) act.timeMs += add;
  a.v2.viewing = null;
}

/** Can the student currently VIEW this question? */
function canView(a: TestAttemptRecord & { v2: AttemptV2State }, sec: TestSection): Fail | null {
  const v2 = a.v2;
  if (sec.isBonus) {
    if (!v2.bonus.unlocked) return fail(403, 'BONUS_LOCKED', 'Bonus questions are not unlocked yet.');
    return null;
  }
  if (v2.bonus.unlocked && !v2.snapshot.bonus.canReturnToMain) return fail(403, 'MAIN_CLOSED', 'After entering the bonus section you cannot return to the main questions.');
  if (sequential(v2.snapshot) && sec.key !== v2.currentSectionKey) {
    const st = v2.sections[sec.key];
    if (st?.completedAt && v2.snapshot.navigation.allowReturnToCompletedSections) return null;
    return fail(403, st?.completedAt ? 'SECTION_COMPLETED' : 'SECTION_NOT_STARTED', st?.completedAt ? 'This section is finished and locked.' : 'This section has not started yet.');
  }
  if (!sequential(v2.snapshot) && !v2.snapshot.navigation.allowSectionSwitch && sec.key !== v2.currentSectionKey) {
    return fail(403, 'SECTION_SWITCH_DISABLED', 'Switching sections is not allowed in this test.');
  }
  return null;
}

/** Can the student currently CHANGE the answer of this question? */
function canAnswer(a: TestAttemptRecord & { v2: AttemptV2State }, sec: TestSection, nowMs: number): Fail | null {
  const v2 = a.v2;
  if (sec.isBonus) {
    if (!v2.bonus.unlocked) return fail(403, 'BONUS_LOCKED', 'Bonus questions are not unlocked yet.');
    const dl = ms(v2.bonus.deadlineAt);
    if (Number.isFinite(dl) && nowMs >= dl) return fail(403, 'BONUS_TIME_OVER', 'Bonus time is over.');
    return null;
  }
  if (v2.bonus.unlocked && v2.snapshot.bonus.locksMainAnswers) return fail(403, 'MAIN_LOCKED', 'Main answers are locked after entering the bonus section.');
  if (sequential(v2.snapshot)) {
    if (sec.key !== v2.currentSectionKey) return fail(403, 'SECTION_LOCKED', 'Only questions of the current section can be answered.');
    if (v2.sections[sec.key]?.completedAt) return fail(403, 'SECTION_COMPLETED', 'This section is finished and locked.');
  }
  return null;
}

// ------------------------------------------------------------------ start
export interface StartInput {
  studentId: number; studentName: string; studentEmail: string; studentUuid?: string | null;
  test: TestPaper; series: { id: number; title: string; examTag: string; targetYear: number };
}

function snapshotQuestion(q: QuestionRecord, n: number, sMap: Map<number, string>, cMap: Map<number, string>) {
  return {
    id: q.id,
    questionNumber: n,
    questionType: questionType(q) as any,
    subjectId: q.subjectId,
    subjectName: sMap.get(Number(q.subjectId)) || `Subject #${q.subjectId}`,
    chapterId: q.chapterId,
    chapterName: chapterLabel(q.chapterId, cMap.get(Number(q.chapterId))),
    topicId: (q as any).topicId ?? null,
    questionContent: q.questionContent,
    optionA: q.optionA, optionB: q.optionB, optionC: q.optionC, optionD: q.optionD,
    correctOption: q.correctOption,
    correctOptions: (q as any).correctOptions,
    rangeFrom: q.rangeFrom, rangeTo: q.rangeTo, tolerance: q.tolerance,
    explanation: q.explanation,
    videoSolutionUrl: (q as any).videoSolutionUrl ?? null,
    difficulty: q.difficulty,
    orderNumber: q.orderNumber,
    positiveMarks: 0,
    negativeMarks: 0,
  };
}

/** Idempotent: returns the student's live attempt on this test if there is one. Caller checks access. */
export async function startAttemptV2(input: StartInput): Promise<Ok<{ attempt: TestAttemptRecord; isExisting: boolean }> | Fail> {
  const snap = input.test.published;
  if (!snap) return fail(403, 'NOT_PUBLISHED', 'This test is not published.');
  // Questions of an unfinished (or rolled-back) import are never selectable for an attempt.
  const questions = visibleRecords(readQuestionsFromDb());
  const qmap = new Map(questions.map((q) => [Number(q.id), q]));
  const subjects = new Map(readSubjectsFromDb().map((s: any) => [Number(s.id), String(s.subjectName)]));
  const chapters = new Map(readChaptersFromDb().map((c: any) => [Number(c.id), String(c.chapterName)]));
  return withAttemptStoreLock<any>((all) => {
    const nowMs = Date.now();
    const live = all.find((a) => Number(a.studentId) === input.studentId && Number(a.paperId) === input.test.id && a.status === 'IN_PROGRESS' && ms(a.expiresAt) > nowMs);
    if (live) return { result: { ok: true, value: { attempt: live, isExisting: true } }, write: false };
    const done = all.filter((a) => Number(a.studentId) === input.studentId && Number(a.paperId) === input.test.id && a.status !== 'IN_PROGRESS').length;
    if (input.test.attemptLimit && done >= input.test.attemptLimit) return { result: fail(403, 'ATTEMPT_LIMIT', `You have used all ${input.test.attemptLimit} attempt(s) for this test.`), write: false };

    const order: Record<string, number[]> = {};
    const questionSnapshots: Record<string, any> = {};
    let n = 0;
    for (const s of snap.sections) {
      const ids = s.questionIds.filter((id) => qmap.has(id) && qmap.get(id)!.isActive !== false);
      order[s.key] = input.test.randomization?.shuffleQuestionsWithinSection ? shuffle(ids) : ids;
      for (const id of order[s.key]) questionSnapshots[String(id)] = snapshotQuestion(qmap.get(id)!, ++n, subjects, chapters);
    }
    const mainCount = mainSections(snap).reduce((m, s) => m + order[s.key].length, 0);
    if (mainCount === 0) return { result: fail(409, 'NO_QUESTIONS', 'This test has no available questions.'), write: false };

    const startedAt = iso(nowMs);
    const expiresAt = iso(nowMs + snap.durationMinutes * 60_000);
    const first = mainSections(snap)[0];
    const sections: AttemptV2State['sections'] = {};
    for (const s of snap.sections) {
      if (s.isBonus) { sections[s.key] = { startedAt: null, deadlineAt: null, completedAt: null }; continue; }
      if (sequential(snap)) {
        const isFirst = s.key === first.key;
        sections[s.key] = { startedAt: isFirst ? startedAt : null, deadlineAt: isFirst && s.durationMinutes ? iso(Math.min(nowMs + s.durationMinutes * 60_000, ms(expiresAt))) : null, completedAt: null };
      } else {
        sections[s.key] = { startedAt, deadlineAt: null, completedAt: null };
      }
    }
    const def = snap.schemes[snap.defaultSchemeKey];
    const anyRule = def?.rules.find((r) => r.questionType === 'objective') || def?.rules.find((r) => r.questionType === 'any') || def?.rules[0];
    const attempt: TestAttemptRecord = {
      id: `att_${nowMs}_${crypto.randomBytes(3).toString('hex')}`,
      studentId: input.studentId,
      studentName: input.studentName,
      studentEmail: input.studentEmail,
      ...(input.studentUuid ? { studentUuid: input.studentUuid } : {}),
      paperId: input.test.id,
      paperTitle: input.test.title,
      paperVersion: snap.version,
      examTag: input.series.examTag,
      targetYear: input.series.targetYear,
      durationMinutes: snap.durationMinutes,
      totalQuestions: mainCount,
      totalMarks: snap.maxMarks,
      // legacy summary field (list views); scoring always uses the frozen snapshot
      markingScheme: { positiveMarks: anyRule ? anyRule.correct : 0, negativeMarks: anyRule ? Math.abs(anyRule.incorrect) : 0 },
      startedAt,
      expiresAt,
      status: 'IN_PROGRESS',
      responses: {},
      visitedQuestionIds: [],
      questionSnapshots,
      createdAt: startedAt,
      updatedAt: startedAt,
    };
    (attempt as any).seriesId = input.series.id;
    (attempt as any).engineVersion = ENGINE_VERSION;
    (attempt as any).v2 = {
      engineVersion: 2,
      testId: input.test.id,
      seriesId: input.series.id,
      snapshot: snap,
      order,
      currentSectionKey: first.key,
      sections,
      bonus: { unlocked: false, unlockedAt: null, deadlineAt: null },
      activity: Object.fromEntries(Object.keys(questionSnapshots).map((k) => [k, { visits: 0, timeMs: 0, firstVisitAt: null, lastVisitAt: null, answerChanges: 0 }])),
      transitions: [{ at: startedAt, from: null, to: first.key }],
      viewing: null,
    } satisfies AttemptV2State;
    all.push(attempt);
    return { result: { ok: true, value: { attempt, isExisting: false } }, write: true };
  });
}

// ------------------------------------------------------------------ state for the client (no answer keys)
export function clientState(a: TestAttemptRecord & { v2: AttemptV2State }, nowMs = Date.now()) {
  const v2 = a.v2;
  const snap = v2.snapshot;
  const remaining = (d: string | null) => (d ? Math.max(0, Math.floor((ms(d) - nowMs) / 1000)) : null);
  const qs = a.questionSnapshots || {};
  const sections = snap.sections.map((s) => {
    const st = v2.sections[s.key] || { startedAt: null, deadlineAt: null, completedAt: null };
    return {
      key: s.key, name: s.name, isBonus: !!s.isBonus, subjectId: s.subjectId,
      questionIds: v2.order[s.key] || [],
      status: st.completedAt ? 'COMPLETED' : s.isBonus ? (v2.bonus.unlocked ? 'OPEN' : 'LOCKED') : sequential(snap) ? (s.key === v2.currentSectionKey ? 'CURRENT' : 'UPCOMING') : 'OPEN',
      viewable: !canView(a, s),
      answerable: !canAnswer(a, s, nowMs),
      remainingSeconds: s.isBonus ? remaining(v2.bonus.deadlineAt) : remaining(st.deadlineAt),
      durationMinutes: s.durationMinutes,
      locked: !!canView(a, s),
    };
  });
  const mainIds = mainSections(snap).flatMap((s) => v2.order[s.key] || []);
  const answeredMain = mainIds.filter((id) => isAnswered({ questionType: (qs[String(id)] as any)?.questionType || 'objective' }, (a.responses || {})[String(id)] as any)).length;
  const sinceStartMin = (nowMs - ms(a.startedAt)) / 60_000;
  return {
    engineVersion: 2,
    currentSectionKey: v2.currentSectionKey,
    navigation: snap.navigation,
    sections,
    remainingSeconds: Math.max(0, Math.floor((ms(a.expiresAt) - nowMs) / 1000)),
    serverTime: iso(nowMs),
    bonus: {
      enabled: !!snap.bonus.enabled && snap.sections.some((s) => s.isBonus),
      unlocked: v2.bonus.unlocked,
      unlockRule: snap.bonus.unlockRule,
      canUnlock: !!snap.bonus.enabled && !v2.bonus.unlocked && (snap.bonus.unlockRule === 'ALWAYS' || answeredMain === mainIds.length),
      locksMainAnswers: snap.bonus.locksMainAnswers,
      canReturnToMain: snap.bonus.canReturnToMain,
      remainingSeconds: remaining(v2.bonus.deadlineAt),
      answeredMain, totalMain: mainIds.length,
    },
    submission: {
      allowEarlySubmit: snap.submission.allowEarlySubmit,
      minMinutesBeforeSubmit: snap.submission.minMinutesBeforeSubmit,
      canSubmitNow: snap.submission.allowEarlySubmit && sinceStartMin >= snap.submission.minMinutesBeforeSubmit,
    },
  };
}

// ------------------------------------------------------------------ operations (all locked)
interface Actor { studentId: number; sessionId?: string | null }

function load(all: TestAttemptRecord[], attemptId: string, actor: Actor, nowMs: number): (TestAttemptRecord & { v2: AttemptV2State }) | Fail {
  const a = all.find((x) => x.id === attemptId);
  if (!a) return fail(404, 'NOT_FOUND', 'Test attempt not found.');
  if (Number(a.studentId) !== Number(actor.studentId)) return fail(403, 'FORBIDDEN', 'This test attempt belongs to another student.');
  if (!isV2(a)) return fail(409, 'ENGINE_MISMATCH', 'This attempt uses the previous test engine.');
  if (a.status !== 'IN_PROGRESS') return fail(409, 'NOT_IN_PROGRESS', 'This test attempt is already submitted.');
  if (nowMs >= ms(a.expiresAt)) return fail(410, 'EXPIRED', 'Time is over for this test.');
  const g = examSessionGuard(a, actor.sessionId, nowMs);
  if (!g.ok) return fail(g.status, g.code, g.error);
  return a;
}

export interface AnswerInput { questionId: number; selectedOption?: unknown; selectedOptions?: unknown; numericalValue?: unknown; isMarkedForReview?: unknown }

/** Validate and normalise a response for a question type. null = clear. */
export function normaliseResponse(type: string, input: AnswerInput): { ok: true; value: { selectedOption: string | null; selectedOptions: string[] | null; numericalValue: string | null } } | Fail {
  if (type === 'objective') {
    const v = input.selectedOption === null || input.selectedOption === undefined || input.selectedOption === '' ? null : String(input.selectedOption).trim().toUpperCase();
    if (v !== null && !/^[A-D]$/.test(v)) return fail(400, 'BAD_ANSWER', 'Choose option A, B, C or D.');
    return { ok: true, value: { selectedOption: v, selectedOptions: null, numericalValue: null } };
  }
  if (type === 'multiple') {
    if (input.selectedOptions !== null && input.selectedOptions !== undefined && !Array.isArray(input.selectedOptions)) return fail(400, 'BAD_ANSWER', 'selectedOptions must be a list.');
    const arr = [...new Set(((input.selectedOptions as unknown[]) || []).map((o) => String(o).trim().toUpperCase()))].sort();
    if (arr.some((o) => !/^[A-D]$/.test(o))) return fail(400, 'BAD_ANSWER', 'Options must be A, B, C or D.');
    return { ok: true, value: { selectedOption: null, selectedOptions: arr.length ? arr : null, numericalValue: null } };
  }
  const raw = input.numericalValue === null || input.numericalValue === undefined ? '' : String(input.numericalValue).trim();
  if (raw.length > 20) return fail(400, 'BAD_ANSWER', 'The answer is too long.');
  if (raw !== '' && parseNumericResponse(raw) === null) return fail(400, 'BAD_ANSWER', 'Enter a number (digits, optional sign and decimal point).');
  return { ok: true, value: { selectedOption: null, selectedOptions: null, numericalValue: raw === '' ? null : raw } };
}

export async function saveAnswerV2(actor: Actor, attemptId: string, input: AnswerInput) {
  return withAttemptStoreLock<any>((all) => {
    const nowMs = Date.now();
    const a = load(all, attemptId, actor, nowMs);
    if ('ok' in a && a.ok === false) return { result: a, write: false };
    const at = a as TestAttemptRecord & { v2: AttemptV2State };
    const clocked = advanceClock(at, nowMs);
    const qid = Number(input.questionId);
    const snapQ: any = (at.questionSnapshots || {})[String(qid)];
    const sec = sectionOf(at.v2, qid);
    if (!snapQ || !sec) return { result: fail(404, 'QUESTION_NOT_IN_TEST', 'This question is not part of the test.'), write: clocked };
    const block = canAnswer(at, sec, nowMs);
    if (block) return { result: { ...block, state: clientState(at, nowMs) }, write: clocked };
    const norm = normaliseResponse(snapQ.questionType, input);
    if (!norm.ok) return { result: norm, write: clocked };
    const prev: any = (at.responses || {})[String(qid)];
    const sig = (r: any) => JSON.stringify([r?.selectedOption ?? null, r?.selectedOptions ?? null, r?.numericalValue ?? null]);
    const changed = sig(prev) !== sig(norm.value);
    const nowIso = iso(nowMs);
    at.responses = at.responses || {};
    at.responses[String(qid)] = {
      questionId: qid,
      questionType: snapQ.questionType,
      selectedOption: norm.value.selectedOption as any,
      ...(snapQ.questionType === 'multiple' ? { selectedOptions: norm.value.selectedOptions } : {}),
      numericalValue: norm.value.numericalValue,
      isMarkedForReview: input.isMarkedForReview === true,
      version: (prev?.version || 0) + 1,
      firstAnsweredAt: prev?.firstAnsweredAt || (isAnswered(snapQ, norm.value) ? nowIso : undefined),
      updatedAt: nowIso,
    } as any;
    const act = at.v2.activity[String(qid)];
    if (act && changed && prev && isAnswered(snapQ, prev)) act.answerChanges++;
    at.updatedAt = nowIso;
    return { result: { ok: true, value: { questionId: qid, version: (at.responses[String(qid)] as any).version, state: clientState(at, nowMs) } }, write: true };
  });
}

export async function navigateV2(actor: Actor, attemptId: string, questionId: number) {
  return withAttemptStoreLock<any>((all) => {
    const nowMs = Date.now();
    const a = load(all, attemptId, actor, nowMs);
    if ('ok' in a && a.ok === false) return { result: a, write: false };
    const at = a as TestAttemptRecord & { v2: AttemptV2State };
    advanceClock(at, nowMs);
    const qid = Number(questionId);
    const sec = sectionOf(at.v2, qid);
    if (!sec || !(at.questionSnapshots || {})[String(qid)]) return { result: fail(404, 'QUESTION_NOT_IN_TEST', 'This question is not part of the test.'), write: true };
    const block = canView(at, sec);
    if (block) return { result: { ...block, state: clientState(at, nowMs) }, write: true };
    closeViewing(at, nowMs);
    const nowIso = iso(nowMs);
    const act = at.v2.activity[String(qid)] || (at.v2.activity[String(qid)] = { visits: 0, timeMs: 0, firstVisitAt: null, lastVisitAt: null, answerChanges: 0 });
    act.visits++;
    act.firstVisitAt = act.firstVisitAt || nowIso;
    act.lastVisitAt = nowIso;
    at.v2.viewing = { questionId: qid, since: nowIso };
    at.visitedQuestionIds = at.visitedQuestionIds || [];
    if (!at.visitedQuestionIds.includes(qid)) at.visitedQuestionIds.push(qid);
    const last = at.v2.transitions[at.v2.transitions.length - 1];
    if (!last || last.to !== sec.key) {
      if (at.v2.transitions.length < MAX_TRANSITIONS) at.v2.transitions.push({ at: nowIso, from: last?.to ?? null, to: sec.key });
      if (!sequential(at.v2.snapshot)) at.v2.currentSectionKey = sec.key;
    }
    at.updatedAt = nowIso;
    return { result: { ok: true, value: { questionId: qid, state: clientState(at, nowMs) } }, write: true };
  });
}

/** SEQUENTIAL: finish the current section early (when allowed) and start the next one. */
export async function finishSectionV2(actor: Actor, attemptId: string, sectionKey: string) {
  return withAttemptStoreLock<any>((all) => {
    const nowMs = Date.now();
    const a = load(all, attemptId, actor, nowMs);
    if ('ok' in a && a.ok === false) return { result: a, write: false };
    const at = a as TestAttemptRecord & { v2: AttemptV2State };
    const clocked = advanceClock(at, nowMs);
    const snap = at.v2.snapshot;
    if (!sequential(snap)) return { result: fail(409, 'NOT_SEQUENTIAL', 'This test has no section order.'), write: clocked };
    if (at.v2.currentSectionKey !== sectionKey) return { result: { ...fail(409, 'NOT_CURRENT', 'That section is not the current section.'), state: clientState(at, nowMs) }, write: clocked };
    if (!snap.navigation.allowEarlySectionSubmit) return { result: fail(403, 'EARLY_SECTION_SUBMIT_DISABLED', 'Sections cannot be finished early in this test.'), write: clocked };
    const order = mainSections(snap);
    const idx = order.findIndex((s) => s.key === sectionKey);
    const nowIso = iso(nowMs);
    closeViewing(at, nowMs);
    at.v2.sections[sectionKey].completedAt = nowIso;
    const next = order[idx + 1];
    if (next) {
      at.v2.sections[next.key].startedAt = nowIso;
      at.v2.sections[next.key].deadlineAt = next.durationMinutes ? iso(Math.min(nowMs + next.durationMinutes * 60_000, ms(at.expiresAt))) : null;
      at.v2.currentSectionKey = next.key;
      at.v2.transitions.push({ at: nowIso, from: sectionKey, to: next.key });
    }
    at.updatedAt = nowIso;
    return { result: { ok: true, value: { finished: sectionKey, next: next?.key ?? null, state: clientState(at, nowMs) } }, write: true };
  });
}

export async function unlockBonusV2(actor: Actor, attemptId: string) {
  return withAttemptStoreLock<any>((all) => {
    const nowMs = Date.now();
    const a = load(all, attemptId, actor, nowMs);
    if ('ok' in a && a.ok === false) return { result: a, write: false };
    const at = a as TestAttemptRecord & { v2: AttemptV2State };
    const snap = at.v2.snapshot;
    const bonusSec = snap.sections.find((s) => s.isBonus);
    if (!snap.bonus.enabled || !bonusSec) return { result: fail(409, 'NO_BONUS', 'This test has no bonus questions.'), write: false };
    if (at.v2.bonus.unlocked) return { result: { ok: true, value: { alreadyUnlocked: true, state: clientState(at, nowMs) } }, write: false };
    const st = clientState(at, nowMs);
    if (!st.bonus.canUnlock) return { result: { ...fail(403, 'BONUS_CONDITION', `Answer all main questions first (${st.bonus.answeredMain} of ${st.bonus.totalMain} answered).`), state: st }, write: false };
    const nowIso = iso(nowMs);
    closeViewing(at, nowMs);
    at.v2.bonus = {
      unlocked: true,
      unlockedAt: nowIso,
      deadlineAt: snap.bonus.separateTimer && snap.bonus.durationMinutes ? iso(Math.min(nowMs + snap.bonus.durationMinutes * 60_000, ms(at.expiresAt))) : null,
    };
    at.v2.sections[bonusSec.key] = { startedAt: nowIso, deadlineAt: at.v2.bonus.deadlineAt, completedAt: null };
    at.v2.transitions.push({ at: nowIso, from: at.v2.currentSectionKey, to: bonusSec.key });
    at.v2.currentSectionKey = bonusSec.key;
    at.updatedAt = nowIso;
    return { result: { ok: true, value: { unlocked: true, state: clientState(at, nowMs) } }, write: true };
  });
}

// ------------------------------------------------------------------ submit (called inside submitTestAttempt's lock)
export function scoreV2(a: TestAttemptRecord & { v2: AttemptV2State }): AttemptScore {
  const qs = new Map(Object.values(a.questionSnapshots || {}).map((q: any) => [Number(q.id), { id: Number(q.id), questionType: q.questionType, correctOption: q.correctOption, correctOptions: q.correctOptions, rangeFrom: q.rangeFrom, rangeTo: q.rangeTo, tolerance: q.tolerance }]));
  // Score only questions that exist in the attempt's snapshot (inactive/missing questions were never shown).
  const snap: PaperSnapshot = { ...a.v2.snapshot, sections: a.v2.snapshot.sections.map((s) => ({ ...s, questionIds: (a.v2.order[s.key] || []).filter((id) => qs.has(id)) })) };
  return scoreAttempt(snap, qs as any, (a.responses || {}) as any, { bonusUnlocked: a.v2.bonus.unlocked });
}

/**
 * Pre-submit checks for a MANUAL v2 submit (timeouts are never blocked). Returns an error or null.
 */
export function v2SubmitBlock(a: TestAttemptRecord & { v2: AttemptV2State }, nowMs: number): { status: number; error: string } | null {
  const sub = a.v2.snapshot.submission;
  if (!sub.allowEarlySubmit) return { status: 403, error: 'This test is submitted automatically when the time is over.' };
  const mins = (nowMs - ms(a.startedAt)) / 60_000;
  if (mins < sub.minMinutesBeforeSubmit) return { status: 403, error: `You can submit after ${sub.minMinutesBeforeSubmit} minutes.` };
  return null;
}

/** Builds the stored result (v1-compatible summary + v2 detail). Pure apart from the clock. */
export function finalizeV2(a: TestAttemptRecord & { v2: AttemptV2State }, reason: 'MANUAL' | 'TIMEOUT', nowMs = Date.now()) {
  advanceClock(a, Math.min(nowMs, ms(a.expiresAt)));
  closeViewing(a, nowMs);
  const s = scoreV2(a);
  const counted = s.questions.filter((q) => q.status !== 'LOCKED');
  const correct = counted.filter((q) => q.status === 'CORRECT').length;
  const incorrect = counted.filter((q) => q.status === 'INCORRECT').length;
  const partial = counted.filter((q) => q.status === 'PARTIAL').length;
  const unattempted = counted.filter((q) => q.status === 'UNATTEMPTED').length;
  const attempted = correct + incorrect + partial;
  const positive = r2(counted.filter((q) => q.marks > 0).reduce((m, q) => m + q.marks, 0));
  const negative = r2(Math.abs(counted.filter((q) => q.marks < 0).reduce((m, q) => m + q.marks, 0)));
  const nowIso = iso(nowMs);
  return {
    attemptId: a.id,
    studentId: a.studentId,
    paperId: a.paperId,
    paperTitle: a.paperTitle,
    examTag: a.examTag,
    submittedAt: nowIso,
    submissionReason: reason,
    evaluationStatus: 'COMPLETED' as const,
    totalQuestions: counted.length,
    attemptedQuestions: attempted,
    correctQuestions: correct,
    incorrectQuestions: incorrect,
    unattemptedQuestions: unattempted,
    positiveMarks: positive,
    negativeMarks: negative,
    finalScore: s.total,
    maximumMarks: s.maxMarks,
    accuracy: attempted > 0 ? r2((correct / attempted) * 100) : 0,
    evaluatedAt: nowIso,
    evaluatorVersion: EVALUATOR_V2,
    questionDetails: s.questions.filter((q) => q.status !== 'LOCKED').map((q) => {
      const r: any = (a.responses || {})[String(q.questionId)] || {};
      return {
        questionId: q.questionId,
        questionType: (a.questionSnapshots as any)?.[String(q.questionId)]?.questionType,
        studentResponse: { selectedOption: r.selectedOption ?? null, selectedOptions: r.selectedOptions ?? null, numericalValue: r.numericalValue ?? null, isMarkedForReview: !!r.isMarkedForReview },
        evaluationStatus: q.status as any,
        marksAwarded: q.marks,
        maxMarks: q.maxMarks,
        sectionKey: q.sectionKey,
        isBonus: q.isBonus,
        ruleSource: q.ruleSource,
      };
    }),
    v2: {
      sections: s.sections, mainScore: s.mainScore, bonusScore: s.bonusScore, bonusMaxMarks: s.bonusMaxMarks,
      bonusUnlocked: a.v2.bonus.unlocked, overallCapped: s.overallCapped, floored: s.floored, partialQuestions: partial,
      snapshotVersion: a.v2.snapshot.version, missingRules: s.missingRules,
    },
  };
}
