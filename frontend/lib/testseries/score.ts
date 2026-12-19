// ==============================================================================
// 10Q CHALLENGE — attempt scoring over a frozen PaperSnapshot (pure).
// The ONLY place engine-v2 scores are computed; used by submit, the result report and the PDF.
// ==============================================================================
import { applyCaps, evaluateQuestion, r2, resolveRule, type EvalStatus, type ScorableQuestion, type ScorableResponse } from './marking';
import type { PaperSnapshot } from './types';

export interface ScoredQuestion {
  questionId: number;
  sectionKey: string;
  isBonus: boolean;
  status: EvalStatus | 'LOCKED';
  marks: number;
  maxMarks: number;
  ruleSource: 'OVERRIDE' | 'SECTION' | 'DEFAULT' | null;
}

export interface ScoredSection {
  key: string;
  name: string;
  isBonus: boolean;
  raw: number;
  score: number;
  capped: boolean;
  maxMarks: number;
  correct: number;
  incorrect: number;
  partial: number;
  unattempted: number;
  locked: number;
}

export interface AttemptScore {
  questions: ScoredQuestion[];
  sections: ScoredSection[];
  total: number;
  mainScore: number;
  bonusScore: number;
  maxMarks: number;
  bonusMaxMarks: number;
  overallCapped: boolean;
  floored: boolean;
  missingRules: number[];
}

/** Rule context for one question of a snapshot. */
export function ruleContext(snap: PaperSnapshot, sectionKey: string, questionId: number) {
  const sec = snap.sections.find((s) => s.key === sectionKey);
  const sectionSchemeKey = sec?.isBonus
    ? (snap.bonus.markingSchemeId !== null ? String(snap.bonus.markingSchemeId) : sec?.markingSchemeId !== null && sec?.markingSchemeId !== undefined ? String(sec.markingSchemeId) : null)
    : sec?.markingSchemeId !== null && sec?.markingSchemeId !== undefined ? String(sec.markingSchemeId) : null;
  return {
    override: snap.questionOverrides[String(questionId)] || null,
    sectionScheme: sectionSchemeKey ? snap.schemes[sectionSchemeKey] || null : null,
    sectionSchemeKey,
    defaultScheme: snap.schemes[snap.defaultSchemeKey] || null,
    defaultSchemeKey: snap.defaultSchemeKey,
  };
}

/** Highest marks one question can earn (its resolved correct marks). */
export function questionMax(snap: PaperSnapshot, sectionKey: string, q: Pick<ScorableQuestion, 'id' | 'questionType'>): number {
  const rr = resolveRule(q, ruleContext(snap, sectionKey, q.id));
  return rr ? r2(rr.rule.correct) : 0;
}

/** Maximum marks of the main (non-bonus) part, after section and overall caps. */
export function snapshotMaxMarks(snap: PaperSnapshot, typeOf: (qid: number) => ScorableQuestion['questionType'] | null): { main: number; bonus: number } {
  let main = 0, bonus = 0;
  for (const s of snap.sections) {
    let sum = 0;
    for (const qid of s.questionIds) {
      const t = typeOf(qid);
      if (t) sum += questionMax(snap, s.key, { id: qid, questionType: t });
    }
    const ctxCap = ruleContext(snap, s.key, -1).sectionScheme?.caps?.sectionMax ?? null;
    const cap = s.isBonus ? snap.bonus.maxBonusScore ?? ctxCap : ctxCap;
    const v = cap !== null && sum > cap ? cap : sum;
    if (s.isBonus) bonus += v; else main += v;
  }
  const overall = snap.schemes[snap.defaultSchemeKey]?.caps?.overallMax ?? null;
  if (overall !== null && main > overall) main = overall;
  return { main: r2(main), bonus: r2(bonus) };
}

export function scoreAttempt(
  snap: PaperSnapshot,
  questions: Map<number, ScorableQuestion>,
  responses: Record<string, ScorableResponse | undefined>,
  opts: { bonusUnlocked: boolean }
): AttemptScore {
  const scored: ScoredQuestion[] = [];
  const sections: ScoredSection[] = [];
  const missingRules: number[] = [];
  const capInputs: Array<{ key: string; raw: number; cap: number | null }> = [];

  for (const s of snap.sections) {
    const isBonus = !!s.isBonus;
    const row: ScoredSection = { key: s.key, name: s.name, isBonus, raw: 0, score: 0, capped: false, maxMarks: 0, correct: 0, incorrect: 0, partial: 0, unattempted: 0, locked: 0 };
    for (const qid of s.questionIds) {
      const q = questions.get(qid);
      if (!q) { missingRules.push(qid); continue; }
      if (isBonus && !opts.bonusUnlocked) {
        scored.push({ questionId: qid, sectionKey: s.key, isBonus, status: 'LOCKED', marks: 0, maxMarks: questionMax(snap, s.key, q), ruleSource: null });
        row.locked++;
        continue;
      }
      const rr = resolveRule(q, ruleContext(snap, s.key, qid));
      if (!rr) { missingRules.push(qid); continue; }
      const ev = evaluateQuestion(q, responses[String(qid)], rr.rule);
      scored.push({ questionId: qid, sectionKey: s.key, isBonus, status: ev.status, marks: ev.marks, maxMarks: r2(rr.rule.correct), ruleSource: rr.source });
      row.raw = r2(row.raw + ev.marks);
      row.maxMarks = r2(row.maxMarks + rr.rule.correct);
      if (ev.status === 'CORRECT') row.correct++;
      else if (ev.status === 'INCORRECT') row.incorrect++;
      else if (ev.status === 'PARTIAL') row.partial++;
      else row.unattempted++;
    }
    const schemeCap = ruleContext(snap, s.key, -1).sectionScheme?.caps?.sectionMax ?? null;
    const cap = isBonus ? snap.bonus.maxBonusScore ?? schemeCap : schemeCap;
    capInputs.push({ key: s.key, raw: row.raw, cap });
    sections.push(row);
  }

  const def = snap.schemes[snap.defaultSchemeKey];
  // Caps: bonus sections are capped by maxBonusScore and are not limited by the overall cap of the main paper.
  const mainCaps = applyCaps(capInputs.filter((c) => !sections.find((s) => s.key === c.key)?.isBonus), def?.caps?.overallMax ?? null, null);
  const bonusCaps = applyCaps(capInputs.filter((c) => sections.find((s) => s.key === c.key)?.isBonus), null, null);
  for (const p of [...mainCaps.perSection, ...bonusCaps.perSection]) {
    const s = sections.find((x) => x.key === p.key)!;
    s.score = p.score;
    s.capped = p.capped;
  }
  const mainScore = mainCaps.total;
  const bonusScore = bonusCaps.total;
  let total = r2(mainScore + bonusScore);
  let floored = false;
  const min = def?.caps?.minimumTotal;
  if (min !== null && min !== undefined && total < min) { total = r2(min); floored = true; }

  const max = snapshotMaxMarks(snap, (qid) => questions.get(qid)?.questionType ?? null);
  return { questions: scored, sections, total, mainScore, bonusScore, maxMarks: max.main, bonusMaxMarks: max.bonus, overallCapped: mainCaps.overallCapped, floored, missingRules };
}
