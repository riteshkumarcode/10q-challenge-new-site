// ==============================================================================
// 10Q CHALLENGE — downloadable attempt analysis PDF. Built ONLY from buildReport() (the same data
// object the web report renders), so the two can never disagree.
// ==============================================================================
import type { AttemptReport } from './analytics';
import { C, PdfDoc, wrap, type RGB } from './pdf-kit';

const fmtDate = (s?: string | null) => {
  if (!s) return '—';
  const d = new Date(s);
  return Number.isFinite(d.getTime()) ? d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) + ' IST' : '—';
};
const mmss = (sec: number | null | undefined) => (sec === null || sec === undefined ? '—' : `${Math.floor(sec / 60)}m ${String(Math.round(sec % 60)).padStart(2, '0')}s`);
const p = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${v}%`);
const STATUS: Record<string, string> = { CORRECT: 'Correct', INCORRECT: 'Incorrect', PARTIAL: 'Partial', UNATTEMPTED: 'Not answered', NOT_VISITED: 'Not visited' };
const statusColor = (s: string): RGB => (s === 'CORRECT' ? C.green : s === 'INCORRECT' ? C.red : s === 'PARTIAL' ? C.amber : C.grey);

export function renderReportPdf(r: AttemptReport): Buffer {
  const doc = new PdfDoc();
  doc.footerText = `10Q Challenge  |  ${r.attempt.title}  |  ${r.attempt.studentName}  |  Attempt ${r.attempt.id}`;
  doc.header = (d, page) => {
    if (page === 1) return;
    d.rect(0, d.H - 44, d.W, 44, C.navy);
    d.text(d.M, d.H - 27, '10Q CHALLENGE', 11, 'B', C.white);
    d.textRight(d.W - d.M, d.H - 27, 'Test Analysis Report', 9, 'R', C.white);
  };
  const q = r.quick;

  // 1. Cover and test details
  doc.addPage();
  doc.rect(0, doc.H - 250, doc.W, 250, C.navy);
  doc.text(doc.M, doc.H - 70, '10Q CHALLENGE', 13, 'B', C.accent);
  wrap(r.attempt.title, doc.contentWidth, 24, 'B').slice(0, 3).forEach((l, i) => doc.text(doc.M, doc.H - 115 - i * 30, l, 24, 'B', C.white));
  doc.text(doc.M, doc.H - 225, 'Test Analysis Report', 13, 'R', C.white);
  doc.y = doc.H - 285;
  doc.table([{ title: 'Detail', width: 35 }, { title: 'Value', width: 65 }], [
    ['Student', r.attempt.studentName],
    ['Exam', r.attempt.examTag || '—'],
    ['Test', r.attempt.title],
    ['Started', fmtDate(r.attempt.startedAt)],
    ['Submitted', `${fmtDate(r.attempt.submittedAt)}${r.attempt.submissionReason === 'TIMEOUT' ? ' (time over)' : ''}`],
    ['Duration', `${r.attempt.durationMinutes} minutes (used ${q.minutesUsed} min)`],
    ['Attempt ID', r.attempt.id],
  ], { size: 9.5 });
  doc.gap(10);
  doc.stats([
    { label: 'SCORE', value: `${q.score} / ${(q as any).totalMaxMarks ?? q.maxMarks}` },
    { label: 'ACCURACY', value: p(q.accuracy) },
    { label: 'ATTEMPT RATE', value: p(q.attemptRate) },
    { label: 'TIME USED', value: `${q.minutesUsed} min` },
  ]);
  if (q.bonusScore !== null && q.bonusMaxMarks) doc.paragraph(`Bonus: ${q.bonusUnlocked ? `${q.bonusScore} of ${q.bonusMaxMarks} marks (included in the score)` : 'not unlocked in this attempt'}.`, 9, C.muted);

  // 2. Performance overview
  doc.addPage();
  doc.heading('1. Performance overview');
  doc.stats([
    { label: 'CORRECT', value: String(q.correct), color: C.green },
    { label: 'INCORRECT', value: String(q.incorrect), color: C.red },
    { label: 'PARTIALLY CORRECT', value: String(q.partial), color: C.amber },
    { label: 'NOT ANSWERED', value: String(q.unattempted), color: C.muted },
    { label: 'NOT VISITED', value: String(q.notVisited), color: C.muted },
    { label: 'MARKS LOST (PENALTY)', value: String(q.marksLost), color: C.red },
    { label: 'IMPROVEMENT OPPORTUNITY', value: `${q.improvementOpportunity} marks` },
    { label: 'TIME EFFICIENCY', value: q.timeEfficiency === null ? '—' : `${q.timeEfficiency} marks/min` },
  ]);

  // 3. Subject-wise analysis
  doc.heading('2. Subject-wise analysis');
  doc.table([{ title: 'Subject', width: 26 }, { title: 'Qs', width: 7, align: 'R' }, { title: 'Attempted', width: 11, align: 'R' }, { title: 'Correct', width: 10, align: 'R' }, { title: 'Incorrect', width: 10, align: 'R' }, { title: 'Accuracy', width: 11, align: 'R' }, { title: 'Marks', width: 13, align: 'R' }, { title: 'Time', width: 12, align: 'R' }],
    r.subjects.map((s) => [s.name, s.questions, s.attempted, s.correct, s.incorrect, p(s.accuracy), `${s.marks} / ${s.maxMarks}`, mmss(s.timeSec)]));
  if (r.sections.length > 1) {
    doc.subheading('Section-wise');
    doc.table([{ title: 'Section', width: 34 }, { title: 'Qs', width: 8, align: 'R' }, { title: 'Attempted', width: 12, align: 'R' }, { title: 'Accuracy', width: 12, align: 'R' }, { title: 'Marks', width: 18, align: 'R' }, { title: 'Time', width: 16, align: 'R' }],
      r.sections.map((s) => [s.name, s.questions, s.attempted, p(s.accuracy), `${s.marks} / ${s.maxMarks}`, mmss(s.timeSec)]));
  }

  // 4. Graphical overview
  doc.heading('3. Graphical overview');
  doc.stackedBar('Question outcome', [
    { label: 'Correct', value: q.correct, color: C.green },
    { label: 'Partial', value: q.partial, color: C.amber },
    { label: 'Incorrect', value: q.incorrect, color: C.red },
    { label: 'Not answered', value: q.unattempted, color: C.grey },
    { label: 'Not visited', value: q.notVisited, color: C.line },
  ]);
  doc.barChart('Marks obtained by subject (% of subject maximum)', r.subjects.map((s) => ({ label: s.name, value: Math.max(0, s.marks), max: s.maxMarks, text: `${s.marks} / ${s.maxMarks}`, color: C.blue })), [{ label: 'Marks obtained', color: C.blue }]);

  // 5. Time and accuracy
  doc.heading('4. Time and accuracy');
  if (q.timeOnQuestionsSec === null) {
    doc.paragraph('Time per question was not recorded for this attempt (it was taken on the previous test engine). Only the overall time is available.', 9.5, C.muted);
  } else {
    doc.stats([
      { label: 'TIME ON QUESTIONS', value: mmss(q.timeOnQuestionsSec) },
      { label: 'AVG TIME / QUESTION OPENED', value: mmss(q.avgTimePerQuestionSec) },
      { label: 'MEDIAN TIME (ANSWERED)', value: mmss(r.behaviour?.medianAnsweredSec ?? null) },
      { label: 'ANSWER CHANGES', value: String(r.behaviour?.answerChanges ?? 0) },
    ]);
    const maxT = Math.max(1, ...r.subjects.map((s) => s.timeSec || 0));
    doc.barChart('Time spent by subject', r.subjects.map((s) => ({ label: s.name, value: s.timeSec || 0, max: maxT, text: `${mmss(s.timeSec)} | acc ${p(s.accuracy)}`, color: C.accent })), [{ label: 'Time spent (bar), accuracy (text)', color: C.accent }]);
  }

  // 6. Attempt behaviour
  doc.heading('5. Attempt behaviour');
  if (!r.behaviour) doc.paragraph('Navigation behaviour is recorded only by the current test engine.', 9.5, C.muted);
  else {
    doc.paragraph(`Section / subject switches: ${r.behaviour.switches}. Questions over the time limit (more than 2 x your median and over 120 s): ${r.behaviour.overTime.length}. Inefficient attempts (over time and incorrect): ${r.behaviour.overTime.filter((o) => o.status === 'INCORRECT').length}.`);
    if (r.behaviour.bonus) doc.paragraph(`Bonus questions: ${r.behaviour.bonus.unlocked ? `unlocked at ${fmtDate(r.behaviour.bonus.unlockedAt)}` : 'not unlocked'}.`);
    if (r.behaviour.overTime.length) {
      doc.subheading('Over-time questions');
      doc.table([{ title: 'Question', width: 20, align: 'R' }, { title: 'Time', width: 40, align: 'R' }, { title: 'Result', width: 40 }], r.behaviour.overTime.map((o) => [`Q${o.n}`, mmss(o.timeSec), STATUS[o.status] || o.status]));
    }
  }

  // 7. Difficulty analysis
  doc.heading('6. Difficulty analysis');
  doc.table([{ title: 'Difficulty', width: 25 }, { title: 'Qs', width: 10, align: 'R' }, { title: 'Attempted', width: 15, align: 'R' }, { title: 'Correct', width: 15, align: 'R' }, { title: 'Accuracy', width: 15, align: 'R' }, { title: 'Marks', width: 20, align: 'R' }],
    r.difficulty.map((d) => [d.name, d.questions, d.attempted, d.correct, p(d.accuracy), `${d.marks} / ${d.maxMarks}`]));

  // 8. Time progression
  doc.heading('7. Time progression');
  if (r.behaviour?.firstVisits?.length) doc.lineChart('When each question was first opened', r.behaviour.firstVisits.map((v, i) => ({ x: i + 1, y: v.minute })), 'Questions opened (in order)', 'Minute of the test');
  else doc.paragraph('Not recorded for this attempt.', 9.5, C.muted);

  // 9. Question movement history
  doc.heading('8. Question movement history');
  if (r.behaviour?.transitions?.length) {
    doc.table([{ title: 'Time', width: 30 }, { title: 'From', width: 35 }, { title: 'To', width: 35 }], r.behaviour.transitions.slice(0, 200).map((t: any) => [fmtDate(t.at), t.fromName || 'Start', t.toName]));
    if (r.behaviour.transitions.length > 200) doc.paragraph(`… ${r.behaviour.transitions.length - 200} more movements not listed.`, 8.5, C.muted);
  } else doc.paragraph('Not recorded for this attempt.', 9.5, C.muted);

  // 10. Missed concepts
  doc.heading('9. Missed concepts');
  if (!r.missed.length) doc.paragraph('Every question was answered.');
  else doc.table([{ title: 'Question', width: 12, align: 'R' }, { title: 'Status', width: 16 }, { title: 'Chapter', width: 30 }, { title: 'Topic', width: 30 }, { title: 'Marks', width: 12, align: 'R' }], r.missed.map((m) => [`Q${m.n}`, STATUS[m.status], m.chapterName, m.topicName, m.maxMarks]));

  // 11. Chapter and topic analysis
  doc.heading('10. Chapter and topic analysis');
  doc.subheading('Chapters');
  doc.table([{ title: 'Chapter', width: 36 }, { title: 'Qs', width: 8, align: 'R' }, { title: 'Correct', width: 11, align: 'R' }, { title: 'Incorrect', width: 11, align: 'R' }, { title: 'Accuracy', width: 12, align: 'R' }, { title: 'Marks', width: 22, align: 'R' }],
    r.chapters.map((c) => [c.name, c.questions, c.correct, c.incorrect, p(c.accuracy), `${c.marks} / ${c.maxMarks}`]));
  doc.subheading('Topics');
  const CLASS: Record<string, string> = { STRONG: 'Strong', WEAK: 'Weak', CRITICAL: 'Critical', AVERAGE: 'Average', NOT_ENOUGH_DATA: 'Not enough data' };
  doc.table([{ title: 'Topic', width: 36 }, { title: 'Qs', width: 8, align: 'R' }, { title: 'Accuracy', width: 12, align: 'R' }, { title: 'Mastery', width: 12, align: 'R' }, { title: 'Marks', width: 16, align: 'R' }, { title: 'Level', width: 16 }],
    r.topics.map((t) => [t.name, t.questions, p(t.accuracy), p(t.mastery), `${t.marks} / ${t.maxMarks}`, CLASS[t.class]]),
    { rowColor: (i) => (r.topics[i].class === 'CRITICAL' ? [1, 0.93, 0.93] : r.topics[i].class === 'STRONG' ? [0.92, 0.98, 0.93] : null) });

  // 12–14. Question-wise analysis, answers and explanations, video solutions
  doc.addPage();
  doc.heading('11. Complete question-wise analysis');
  doc.table([{ title: 'Q', width: 6, align: 'R' }, { title: 'Subject', width: 16 }, { title: 'Topic', width: 20 }, { title: 'Your answer', width: 12 }, { title: 'Correct', width: 12 }, { title: 'Result', width: 12 }, { title: 'Marks', width: 9, align: 'R' }, { title: 'Time', width: 9, align: 'R' }],
    r.questions.map((x) => [x.n, x.subjectName, x.topicName, x.yourAnswer, r.solutionsShown ? x.correctAnswer ?? '—' : 'Hidden', STATUS[x.status], x.marks, mmss(x.timeSec)]),
    { size: 7.5, rowColor: (i) => (r.questions[i].status === 'INCORRECT' ? [1, 0.95, 0.95] : null) });

  doc.heading('12. Correct answers and explanations');
  if (!r.solutionsShown) doc.paragraph('Solutions for this test are not released yet.', 9.5, C.muted);
  else for (const x of r.questions) {
    doc.ensure(60);
    doc.gap(6);
    doc.rect(doc.M, doc.y - 16, doc.contentWidth, 16, C.soft);
    doc.text(doc.M + 6, doc.y - 11.5, `Q${x.n}  |  ${x.subjectName}  |  ${x.topicName}`, 8.5, 'B', C.navy);
    doc.textRight(doc.M + doc.contentWidth - 6, doc.y - 11.5, `${STATUS[x.status]}  ${x.marks >= 0 ? '+' : ''}${x.marks}`, 8.5, 'B', statusColor(x.status));
    doc.gap(18);
    doc.paragraph(x.content || '(question text unavailable)', 9);
    for (const o of x.options) doc.paragraph(`${o.key}. ${o.text}`, 8.5, C.text, 'R', 10);
    doc.paragraph(`Your answer: ${x.yourAnswer}  |  Correct answer: ${x.correctAnswer ?? '—'}`, 8.5, C.navy, 'B');
    if (x.explanation) doc.paragraph(`Explanation: ${x.explanation}`, 8.5, C.muted);
    if (x.videoSolutionUrl) doc.paragraph(`Video solution: ${x.videoSolutionUrl}`, 8.5, C.blue);
  }

  doc.heading('13. Video solution links');
  const vids = r.questions.filter((x) => x.videoSolutionUrl);
  if (!vids.length) doc.paragraph('No video solutions are linked to the questions of this test.', 9.5, C.muted);
  else doc.table([{ title: 'Question', width: 15, align: 'R' }, { title: 'Link', width: 85 }], vids.map((x) => [`Q${x.n}`, x.videoSolutionUrl]));

  // 15. Personalised improvement plan
  doc.addPage();
  doc.heading('14. Personalised improvement plan');
  doc.subheading('Measured from this attempt');
  doc.bullets([
    `Strong topics: ${r.improvement.strong.join(', ') || 'none identified'}`,
    `Weak topics: ${r.improvement.weak.join(', ') || 'none identified'}`,
    `Critical topics: ${r.improvement.critical.join(', ') || 'none identified'}`,
  ]);
  if (r.improvement.priorities.length) {
    doc.subheading('Revision priorities (marks lost + marks missed)');
    doc.table([{ title: 'Topic', width: 46 }, { title: 'Lost to penalty', width: 18, align: 'R' }, { title: 'Missed', width: 18, align: 'R' }, { title: 'Total', width: 18, align: 'R' }], r.improvement.priorities.map((x) => [x.name, x.lost, x.missed, x.total]));
  }
  if (r.improvement.comparison) {
    const c = r.improvement.comparison;
    doc.subheading('Compared with your previous test');
    doc.paragraph(`${c.previousTitle}: ${p(c.previousScorePct)} of maximum, accuracy ${p(c.previousAccuracy)}. This test: ${p(c.currentScorePct)}, accuracy ${p(c.currentAccuracy)}.`);
  }
  if (r.improvement.trend.length > 1) doc.lineChart('Score trend (% of maximum)', r.improvement.trend.map((t, i) => ({ x: i + 1, y: Math.max(0, t.scorePct ?? 0) })), 'Test number', 'Score %');
  doc.subheading('Suggestions (rule-based)');
  doc.bullets(r.improvement.suggestions);
  doc.subheading('Targets for the next test');
  doc.bullets(r.improvement.targets);
  doc.paragraph(r.improvement.note, 8, C.muted);
  doc.subheading('How the figures are calculated');
  const DEF: Record<string, string> = { attempted: 'Attempted', accuracy: 'Accuracy', attemptRate: 'Attempt rate', avgTime: 'Average time per question', timeEfficiency: 'Time efficiency', mastery: 'Topic mastery', improvement: 'Improvement opportunity', overTime: 'Over-time question' };
  doc.bullets(Object.entries(r.definitions).map(([k, v]) => `${DEF[k] || k}: ${v}`), 8);
  return doc.render();
}
