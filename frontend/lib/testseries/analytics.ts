// ==============================================================================
// 10Q CHALLENGE — attempt analytics (one builder for the web report AND the PDF).
// Uses only saved attempt data (responses, frozen snapshots, server-side activity, stored result).
//
// METRIC DEFINITIONS (also shown in the report):
//   attempted          = correct + incorrect + partially correct (a saved answer). Not visited or
//                        visited-without-answer is never attempted and never incorrect.
//   accuracy           = correct / attempted x 100 (partially correct counts as attempted, not correct).
//   attempt rate       = attempted / questions in the test x 100.
//   avg time / question= time on questions / questions visited (server-measured; engine v2 only).
//   time efficiency    = score / minutes used (minutes used = submit time - start time, max duration).
//   topic mastery      = marks obtained / maximum marks of the topic's questions x 100.
//                        Strong >= 75 %, Weak < 40 %, Critical = net negative marks or (Weak with 2+
//                        incorrect). Topics with fewer than 2 questions are "not enough data".
//   marks lost         = sum of negative marks from incorrect answers.
//   improvement opportunity = marks lost (avoidable by skipping guesses) + maximum marks of the
//                        questions that were visited but left unanswered.
//   over-time question = time > 2 x the median time of answered questions AND > 120 s.
//   inefficient attempt= an over-time question answered incorrectly.
// Suggestions are rule-based (no AI provider is configured) and are labelled as suggestions; no
// ranks, percentiles or admission chances are produced.
// ==============================================================================
import { readTopicsFromDb } from '../db/topics';
import { r2 } from './marking';
import { isV2 } from './engine';
import { resultDisplayMax } from './score-display';
import type { TestAttemptRecord } from '../db/test-attempts';

export const ANALYTICS_VERSION = '1.0.0';

export type QStatus = 'CORRECT' | 'INCORRECT' | 'PARTIAL' | 'UNATTEMPTED' | 'NOT_VISITED';

export interface ReportQuestion {
  n: number;
  questionId: number;
  sectionKey: string | null;
  sectionName: string | null;
  isBonus: boolean;
  subjectId: number | null;
  subjectName: string;
  chapterId: number | null;
  chapterName: string;
  topicId: number | null;
  topicName: string;
  difficulty: string;
  type: string;
  status: QStatus;
  marks: number;
  maxMarks: number;
  yourAnswer: string;
  correctAnswer: string | null;
  explanation: string | null;
  videoSolutionUrl: string | null;
  content: string;
  options: Array<{ key: string; text: string }>;
  markedForReview: boolean;
  visited: boolean;
  timeSec: number | null;
  visits: number | null;
  answerChanges: number | null;
  overTime: boolean;
}

export interface GroupRow { key: string; name: string; questions: number; attempted: number; correct: number; incorrect: number; partial: number; unattempted: number; notVisited: number; marks: number; maxMarks: number; accuracy: number | null; mastery: number | null; timeSec: number | null }

const pct = (a: number, b: number) => (b > 0 ? r2((a / b) * 100) : null);
const plain = (html: unknown) => String(html ?? '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/[ \t]+/g, ' ').trim();

function median(xs: number[]) {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function answerText(type: string, r: any): string {
  if (!r) return '—';
  if (type === 'numerical') return r.numericalValue ? String(r.numericalValue) : '—';
  if (type === 'multiple') return Array.isArray(r.selectedOptions) && r.selectedOptions.length ? r.selectedOptions.join(', ') : '—';
  return r.selectedOption ? String(r.selectedOption) : '—';
}

function correctText(q: any): string | null {
  if (!q) return null;
  if (q.questionType === 'numerical') {
    const from = q.rangeFrom, to = q.rangeTo;
    if (from === undefined || from === null || from === '') return null;
    const base = to !== undefined && to !== null && String(to) !== '' && String(to) !== String(from) ? `${from} to ${to}` : String(from);
    return q.tolerance && Number(q.tolerance) > 0 ? `${base} (± ${q.tolerance})` : base;
  }
  if (q.questionType === 'multiple') return Array.isArray(q.correctOptions) ? q.correctOptions.join(', ') : null;
  return q.correctOption ? String(q.correctOption) : null;
}

function group(rows: ReportQuestion[], keyOf: (q: ReportQuestion) => string, nameOf: (q: ReportQuestion) => string, withTime: boolean): GroupRow[] {
  const m = new Map<string, GroupRow>();
  for (const q of rows) {
    const k = keyOf(q);
    const g = m.get(k) || { key: k, name: nameOf(q), questions: 0, attempted: 0, correct: 0, incorrect: 0, partial: 0, unattempted: 0, notVisited: 0, marks: 0, maxMarks: 0, accuracy: null, mastery: null, timeSec: withTime ? 0 : null };
    g.questions++;
    if (q.status === 'CORRECT') g.correct++;
    else if (q.status === 'INCORRECT') g.incorrect++;
    else if (q.status === 'PARTIAL') g.partial++;
    else if (q.status === 'NOT_VISITED') g.notVisited++;
    else g.unattempted++;
    g.marks = r2(g.marks + q.marks);
    g.maxMarks = r2(g.maxMarks + q.maxMarks);
    if (withTime && g.timeSec !== null) g.timeSec += q.timeSec || 0;
    m.set(k, g);
  }
  for (const g of m.values()) {
    g.attempted = g.correct + g.incorrect + g.partial;
    g.accuracy = pct(g.correct, g.attempted);
    g.mastery = pct(g.marks, g.maxMarks);
  }
  return [...m.values()];
}

export interface PreviousAttempt { attemptId: string; title: string; submittedAt: string; score: number; maxMarks: number; accuracy: number }

/** Build the full report. `previous` = the student's other completed attempts (same exam), oldest first. */
export function buildReport(a: TestAttemptRecord, opts: { showSolutions: boolean; previous?: PreviousAttempt[] }) {
  const res: any = a.result;
  if (!res) throw new Error('Attempt has no result.');
  const v2 = isV2(a) ? (a as any).v2 : null;
  const snaps: Record<string, any> = (a.questionSnapshots as any) || {};
  const topicNames = new Map(readTopicsFromDb().map((t: any) => [Number(t.id), String(t.topicName || t.name || `Topic #${t.id}`)]));
  const details = new Map<number, any>((res.questionDetails || []).map((d: any) => [Number(d.questionId), d]));
  const visited = new Set((a.visitedQuestionIds || []).map(Number));
  const secName = new Map<string, string>(v2 ? v2.snapshot.sections.map((s: any) => [s.key, s.name]) : []);

  // Question order: engine v2 = section order as shown; legacy = snapshot numbering.
  let ids: Array<{ id: number; sectionKey: string | null; isBonus: boolean }>;
  if (v2) {
    ids = v2.snapshot.sections.flatMap((s: any) => (s.isBonus && !v2.bonus.unlocked ? [] : (v2.order[s.key] || []).map((id: number) => ({ id, sectionKey: s.key, isBonus: !!s.isBonus }))));
  } else {
    ids = Object.values(snaps).sort((x: any, y: any) => (x.questionNumber || 0) - (y.questionNumber || 0)).map((q: any) => ({ id: Number(q.id), sectionKey: null, isBonus: false }));
  }

  const rows: ReportQuestion[] = ids.map(({ id, sectionKey, isBonus }, i) => {
    const q = snaps[String(id)] || {};
    const d = details.get(id);
    const r: any = (a.responses || {})[String(id)];
    const act = v2?.activity?.[String(id)];
    const wasVisited = v2 ? !!act && act.visits > 0 : visited.has(id) || !!r;
    let status: QStatus = (d?.evaluationStatus as QStatus) || 'UNATTEMPTED';
    if (status === 'UNATTEMPTED' && !wasVisited) status = 'NOT_VISITED';
    const marks = Number(d?.marksAwarded ?? 0);
    const maxMarks = Number(d?.maxMarks ?? (a.markingScheme?.positiveMarks ?? 0));
    return {
      n: i + 1,
      questionId: id,
      sectionKey,
      sectionName: sectionKey ? secName.get(sectionKey) || sectionKey : null,
      isBonus,
      subjectId: q.subjectId ?? null,
      subjectName: q.subjectName || 'Unmapped subject',
      chapterId: q.chapterId ?? null,
      chapterName: q.chapterName || 'Unmapped chapter',
      topicId: q.topicId ?? null,
      topicName: q.topicId ? topicNames.get(Number(q.topicId)) || `Topic #${q.topicId}` : 'Unmapped topic',
      difficulty: q.difficulty || 'Unrated',
      type: q.questionType || 'objective',
      status,
      marks,
      maxMarks,
      yourAnswer: answerText(q.questionType, r),
      correctAnswer: opts.showSolutions ? correctText(q) : null,
      explanation: opts.showSolutions && q.explanation ? plain(q.explanation) : null,
      videoSolutionUrl: opts.showSolutions ? q.videoSolutionUrl || null : null,
      content: plain(q.questionContent),
      options: q.questionType === 'numerical' ? [] : (['A', 'B', 'C', 'D'] as const).filter((k) => q[`option${k}`]).map((k) => ({ key: k, text: plain(q[`option${k}`]) })),
      markedForReview: !!r?.isMarkedForReview,
      visited: wasVisited,
      timeSec: act ? Math.round(act.timeMs / 1000) : null,
      visits: act ? act.visits : null,
      answerChanges: act ? act.answerChanges : null,
      overTime: false,
    };
  });

  const hasTime = !!v2;
  const answeredTimes = rows.filter((q) => ['CORRECT', 'INCORRECT', 'PARTIAL'].includes(q.status) && q.timeSec !== null).map((q) => q.timeSec as number);
  const med = median(answeredTimes);
  if (hasTime) for (const q of rows) q.overTime = q.timeSec !== null && q.timeSec > 120 && q.timeSec > 2 * med;

  const count = (s: QStatus) => rows.filter((q) => q.status === s).length;
  const correct = count('CORRECT'), incorrect = count('INCORRECT'), partial = count('PARTIAL'), unattempted = count('UNATTEMPTED'), notVisited = count('NOT_VISITED');
  const attempted = correct + incorrect + partial;
  const totalQ = rows.length;
  const startMs = new Date(a.startedAt).getTime();
  const endMs = Math.min(new Date(a.submittedAt || res.submittedAt).getTime(), new Date(a.expiresAt).getTime());
  const minutesUsed = Math.max(0, r2((endMs - startMs) / 60_000));
  const timeOnQuestions = hasTime ? rows.reduce((m, q) => m + (q.timeSec || 0), 0) : null;
  const visitedCount = rows.filter((q) => q.visited).length;
  const marksLost = r2(Math.abs(rows.filter((q) => q.marks < 0).reduce((m, q) => m + q.marks, 0)));
  const missedMarks = r2(rows.filter((q) => q.status === 'UNATTEMPTED').reduce((m, q) => m + q.maxMarks, 0));

  const subjects = group(rows, (q) => String(q.subjectId ?? 'none'), (q) => q.subjectName, hasTime);
  const chapters = group(rows, (q) => String(q.chapterId ?? 'none'), (q) => q.chapterName, hasTime);
  const topics = group(rows, (q) => String(q.topicId ?? 'none'), (q) => q.topicName, hasTime);
  const difficulty = group(rows, (q) => q.difficulty, (q) => q.difficulty, hasTime);
  const sections = v2 ? group(rows, (q) => q.sectionKey || 'MAIN', (q) => q.sectionName || 'Questions', hasTime) : [];

  const classify = (t: GroupRow): 'STRONG' | 'WEAK' | 'CRITICAL' | 'AVERAGE' | 'NOT_ENOUGH_DATA' => {
    if (t.key === 'none' || t.questions < 2 || t.mastery === null) return 'NOT_ENOUGH_DATA';
    if (t.marks < 0 || (t.mastery < 40 && t.incorrect >= 2)) return 'CRITICAL';
    if (t.mastery < 40) return 'WEAK';
    if (t.mastery >= 75) return 'STRONG';
    return 'AVERAGE';
  };
  const topicClass = topics.map((t) => ({ ...t, class: classify(t) }));

  // Revision priorities: topics ordered by marks lost + marks missed (measured), top 5.
  const priority = topics
    .filter((t) => t.key !== 'none')
    .map((t) => ({ name: t.name, lost: r2(Math.abs(rows.filter((q) => String(q.topicId) === t.key && q.marks < 0).reduce((m, q) => m + q.marks, 0))), missed: r2(rows.filter((q) => String(q.topicId) === t.key && (q.status === 'UNATTEMPTED' || q.status === 'NOT_VISITED')).reduce((m, q) => m + q.maxMarks, 0)) }))
    .map((t) => ({ ...t, total: r2(t.lost + t.missed) }))
    .filter((t) => t.total > 0)
    .sort((x, y) => y.total - x.total)
    .slice(0, 5);

  const accuracy = pct(correct, attempted);
  const suggestions: string[] = [];
  if (accuracy !== null && accuracy < 60 && marksLost > 0) suggestions.push(`Accuracy was ${accuracy}%. Incorrect answers cost ${marksLost} marks: answer only when you can eliminate at least two options.`);
  if (notVisited > 0) suggestions.push(`${notVisited} question(s) were never opened. Do a quick first pass through every section before solving in depth.`);
  const overTimeWrong = rows.filter((q) => q.overTime && q.status === 'INCORRECT').length;
  if (overTimeWrong > 0) suggestions.push(`${overTimeWrong} question(s) took more than twice your usual time and were still incorrect. Set a time limit per question and move on.`);
  for (const t of topicClass.filter((x) => x.class === 'CRITICAL').slice(0, 3)) suggestions.push(`Revise "${t.name}" first (mastery ${t.mastery}%, ${t.incorrect} incorrect).`);
  for (const t of topicClass.filter((x) => x.class === 'WEAK').slice(0, 2)) suggestions.push(`Practise more questions on "${t.name}" (mastery ${t.mastery}%).`);
  const marked = rows.filter((q) => q.markedForReview).length;
  if (marked > 0) suggestions.push(`${marked} question(s) were left marked for review. Review them before submitting next time.`);
  if (!suggestions.length) suggestions.push('No weak areas stood out in this attempt. Keep practising with full-length mocks.');

  const prev = (opts.previous || []).filter((p) => p.attemptId !== a.id);
  const pctOf = (s: number, m: number) => (m > 0 ? r2((s / m) * 100) : null);
  const trend = [...prev, { attemptId: a.id, title: a.paperTitle, submittedAt: a.submittedAt || res.submittedAt, score: res.finalScore, maxMarks: resultDisplayMax(res), accuracy: res.accuracy }].map((p) => ({ ...p, scorePct: pctOf(p.score, p.maxMarks) }));
  const last = prev[prev.length - 1];
  const targets: string[] = [];
  if (accuracy !== null) targets.push(`Accuracy: from ${accuracy}% to ${Math.min(100, Math.ceil(accuracy / 5) * 5 + 10)}% in the next test.`);
  if (marksLost > 0) targets.push(`Penalty marks: keep them below ${r2(marksLost / 2)} (this attempt: ${marksLost}).`);
  if (notVisited + unattempted > 0) targets.push(`Attempt rate: from ${pct(attempted, totalQ)}% upward, without lowering accuracy.`);

  return {
    version: ANALYTICS_VERSION,
    attempt: { id: a.id, testId: a.paperId, seriesId: (a as any).seriesId ?? a.paperId, title: a.paperTitle, examTag: a.examTag, studentName: a.studentName, startedAt: a.startedAt, submittedAt: a.submittedAt || res.submittedAt, submissionReason: a.submissionReason || res.submissionReason, durationMinutes: a.durationMinutes, engineVersion: v2 ? 2 : 1 },
    quick: {
      score: res.finalScore, maxMarks: res.maximumMarks, totalMaxMarks: resultDisplayMax(res),
      bonusScore: res.v2?.bonusScore ?? null, bonusMaxMarks: res.v2?.bonusMaxMarks ?? null, bonusUnlocked: res.v2?.bonusUnlocked ?? null,
      accuracy, attemptRate: pct(attempted, totalQ),
      totalQuestions: totalQ, attempted, correct, incorrect, partial, unattempted, notVisited,
      minutesUsed, timeOnQuestionsSec: timeOnQuestions,
      avgTimePerQuestionSec: hasTime && visitedCount ? Math.round((timeOnQuestions || 0) / visitedCount) : null,
      timeEfficiency: minutesUsed > 0 ? r2(res.finalScore / minutesUsed) : null,
      marksLost, missedMarks, improvementOpportunity: r2(marksLost + missedMarks),
    },
    subjects, sections, chapters, topics: topicClass, difficulty,
    questions: rows,
    behaviour: hasTime ? {
      transitions: (v2.transitions || []).map((t: any) => ({ ...t, fromName: t.from ? secName.get(t.from) || t.from : null, toName: secName.get(t.to) || t.to })),
      switches: Math.max(0, (v2.transitions || []).length - 1),
      overTime: rows.filter((q) => q.overTime).map((q) => ({ n: q.n, questionId: q.questionId, timeSec: q.timeSec, status: q.status })),
      medianAnsweredSec: Math.round(med),
      answerChanges: rows.reduce((m, q) => m + (q.answerChanges || 0), 0),
      bonus: v2.snapshot.bonus.enabled ? { unlocked: v2.bonus.unlocked, unlockedAt: v2.bonus.unlockedAt } : null,
      // time progression: cumulative minutes at which each question was first opened
      firstVisits: rows.filter((q) => q.visited).map((q) => ({ n: q.n, at: v2.activity?.[String(q.questionId)]?.firstVisitAt })).filter((x: any) => x.at).sort((x: any, y: any) => String(x.at).localeCompare(String(y.at))).map((x: any) => ({ n: x.n, minute: r2((new Date(x.at).getTime() - startMs) / 60_000) })),
    } : null,
    missed: rows.filter((q) => q.status === 'NOT_VISITED' || q.status === 'UNATTEMPTED').map((q) => ({ n: q.n, questionId: q.questionId, status: q.status, topicName: q.topicName, chapterName: q.chapterName, maxMarks: q.maxMarks })),
    review: rows.filter((q) => q.markedForReview).map((q) => q.n),
    improvement: {
      strong: topicClass.filter((t) => t.class === 'STRONG').map((t) => t.name),
      weak: topicClass.filter((t) => t.class === 'WEAK').map((t) => t.name),
      critical: topicClass.filter((t) => t.class === 'CRITICAL').map((t) => t.name),
      priorities: priority,
      suggestions,
      targets,
      comparison: last ? { previousTitle: last.title, previousScorePct: pctOf(last.score, last.maxMarks), currentScorePct: pctOf(res.finalScore, resultDisplayMax(res)), previousAccuracy: last.accuracy, currentAccuracy: res.accuracy } : null,
      trend,
      note: 'Suggestions are generated by fixed rules from this attempt’s measured data. They are not AI predictions; no rank, percentile or admission chance is estimated.',
    },
    definitions: {
      attempted: 'Correct + incorrect + partially correct. Not visited or skipped questions are never counted as attempted.',
      accuracy: 'Correct ÷ attempted × 100. Partially correct answers count as attempted but not correct.',
      attemptRate: 'Attempted ÷ questions in the test × 100.',
      avgTime: 'Server-measured time on questions ÷ questions opened.',
      timeEfficiency: 'Score ÷ minutes used.',
      mastery: 'Marks obtained ÷ maximum marks of the topic’s questions × 100. Strong ≥ 75 %, Weak < 40 %, Critical: net negative or weak with 2+ incorrect. Fewer than 2 questions: not enough data.',
      improvement: 'Marks lost to incorrect answers + maximum marks of questions opened but left unanswered.',
      overTime: 'More than 2 × your median time on answered questions and more than 120 seconds.',
    },
    solutionsShown: opts.showSolutions,
  };
}

export type AttemptReport = ReturnType<typeof buildReport>;
