// ==============================================================================
// 10Q CHALLENGE — Universal marking engine (pure: no store access).
//
// Rule resolution for one question, first match wins:
//   1. explicit question override saved on the test;
//   2. the section's scheme: rule for the question's type, then its 'any' rule;
//   3. the test's default scheme: rule for the question's type, then its 'any' rule.
// A test cannot be published while any question resolves to no rule (validatePaperMarking).
//
// Totals: section sum -> section cap (section scheme caps.sectionMax; bonus maxBonusScore)
//         -> overall cap (default scheme caps.overallMax) -> floor (default scheme caps.minimumTotal).
// All arithmetic is rounded to 2 decimals at every step (marks like 0.25 / 1.33 stay exact enough
// and identical between the web report and the PDF).
// ==============================================================================
import type { MarkingRule, MarkingScheme, NumericalRule, QuestionMarkOverride, TsQuestionType } from './types';

export const r2 = (n: number) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

export type EvalStatus = 'CORRECT' | 'INCORRECT' | 'PARTIAL' | 'UNATTEMPTED';

export interface ScorableQuestion {
  id: number;
  questionType: TsQuestionType;
  correctOption?: string | null;
  correctOptions?: string[] | null;
  rangeFrom?: number | string | null;
  rangeTo?: number | string | null;
  tolerance?: number | string | null;
}

export interface ScorableResponse {
  selectedOption?: string | null;
  selectedOptions?: string[] | null;
  numericalValue?: string | null;
}

export interface ResolvedRule {
  source: 'OVERRIDE' | 'SECTION' | 'DEFAULT';
  schemeKey: string | null;
  rule: MarkingRule;
}

const OPTION = /^[A-D]$/;
const finite = (v: unknown) => typeof v === 'number' && Number.isFinite(v);

export const DEFAULT_NUMERICAL: NumericalRule = { tolerance: 0, toleranceMode: 'ABSOLUTE', precision: null, rounding: 'NONE', integerOnly: false };

// ------------------------------------------------------------------ validation
/** Problems with one scheme (empty array = valid). */
export function validateScheme(s: Pick<MarkingScheme, 'name' | 'rules' | 'caps'>): string[] {
  const errs: string[] = [];
  if (!String(s.name || '').trim()) errs.push('Scheme name is required.');
  if (!Array.isArray(s.rules) || s.rules.length === 0) errs.push('Add at least one rule.');
  const seen = new Set<string>();
  for (const [i, r] of (s.rules || []).entries()) {
    const at = `Rule ${i + 1} (${r?.questionType})`;
    if (!['objective', 'multiple', 'numerical', 'any'].includes(String(r?.questionType))) { errs.push(`${at}: unknown question type.`); continue; }
    if (seen.has(r.questionType)) errs.push(`${at}: two rules for the same question type conflict.`);
    seen.add(r.questionType);
    if (!finite(r.correct) || r.correct <= 0) errs.push(`${at}: marks for a correct answer must be greater than 0.`);
    if (!finite(r.incorrect) || r.incorrect > 0) errs.push(`${at}: marks for an incorrect answer must be 0 or negative (e.g. -1).`);
    if (!finite(r.unanswered)) errs.push(`${at}: marks for an unanswered question must be a number.`);
    if (finite(r.correct) && finite(r.incorrect) && Math.abs(r.incorrect) > r.correct) errs.push(`${at}: the penalty is larger than the marks for a correct answer.`);
    if (r.partial && r.partial.mode === 'PER_CORRECT_OPTION') {
      if (r.questionType !== 'multiple' && r.questionType !== 'any') errs.push(`${at}: partial marking applies only to multiple-correct questions.`);
      if (!finite(r.partial.marksPerOption) || r.partial.marksPerOption <= 0) errs.push(`${at}: partial marks per correct option must be greater than 0.`);
      else if (r.partial.marksPerOption * 3 >= r.correct + 1e-9) errs.push(`${at}: three partially correct options would score as much as a fully correct answer.`);
    }
    if (r.numerical) {
      const n = r.numerical;
      if (!finite(n.tolerance) || n.tolerance < 0) errs.push(`${at}: tolerance must be 0 or more.`);
      if (n.toleranceMode === 'PERCENT' && n.tolerance > 50) errs.push(`${at}: a percentage tolerance above 50% is not allowed.`);
      if (n.precision !== null && (!Number.isInteger(n.precision) || n.precision < 0 || n.precision > 6)) errs.push(`${at}: precision must be 0–6 decimal places.`);
      if (n.precision === null && n.rounding !== 'NONE') errs.push(`${at}: choose a precision to use rounding.`);
      if (n.integerOnly && n.precision !== null && n.precision > 0) errs.push(`${at}: integer-only answers cannot have decimal precision.`);
    }
  }
  const c = s.caps || ({} as any);
  for (const k of ['sectionMax', 'overallMax'] as const) {
    if (c[k] !== null && c[k] !== undefined && (!finite(c[k]) || c[k] <= 0)) errs.push(`Cap "${k}" must be greater than 0 or empty.`);
  }
  if (c.minimumTotal !== null && c.minimumTotal !== undefined && !finite(c.minimumTotal)) errs.push('Minimum total must be a number or empty.');
  return errs;
}

export function validateOverride(o: QuestionMarkOverride | null | undefined): string | null {
  if (!o) return 'Override is empty.';
  if (!finite(o.correct) || o.correct <= 0) return 'Override: correct marks must be greater than 0.';
  if (!finite(o.incorrect) || o.incorrect > 0) return 'Override: incorrect marks must be 0 or negative.';
  if (!finite(o.unanswered)) return 'Override: unanswered marks must be a number.';
  return null;
}

// ------------------------------------------------------------------ rule resolution
export function ruleFor(scheme: Pick<MarkingScheme, 'rules'> | null | undefined, type: TsQuestionType): MarkingRule | null {
  if (!scheme) return null;
  return scheme.rules.find((r) => r.questionType === type) || scheme.rules.find((r) => r.questionType === 'any') || null;
}

export function resolveRule(
  q: Pick<ScorableQuestion, 'id' | 'questionType'>,
  ctx: { override?: QuestionMarkOverride | null; sectionScheme?: MarkingScheme | null; sectionSchemeKey?: string | null; defaultScheme?: MarkingScheme | null; defaultSchemeKey?: string | null }
): ResolvedRule | null {
  if (ctx.override) {
    return { source: 'OVERRIDE', schemeKey: null, rule: { id: `override-${q.id}`, questionType: q.questionType, correct: ctx.override.correct, incorrect: ctx.override.incorrect, unanswered: ctx.override.unanswered, numerical: ruleFor(ctx.sectionScheme || ctx.defaultScheme, q.questionType)?.numerical } };
  }
  const s = ruleFor(ctx.sectionScheme, q.questionType);
  if (s) return { source: 'SECTION', schemeKey: ctx.sectionSchemeKey ?? null, rule: s };
  const d = ruleFor(ctx.defaultScheme, q.questionType);
  if (d) return { source: 'DEFAULT', schemeKey: ctx.defaultSchemeKey ?? null, rule: d };
  return null;
}

// ------------------------------------------------------------------ evaluation
function applyPrecision(v: number, n: NumericalRule): number {
  if (n.precision === null || n.rounding === 'NONE') return v;
  const f = Math.pow(10, n.precision);
  if (n.rounding === 'TRUNCATE') return Math.trunc(v * f) / f;
  return Math.round((v + Math.sign(v) * Number.EPSILON) * f) / f;
}

/** Strict numeric parse: plain decimal notation only ("-12.5", "3", ".5"); no exponents, no spaces inside. */
export function parseNumericResponse(raw: unknown): number | null {
  const s = String(raw ?? '').trim();
  if (!/^[-+]?(\d+\.?\d*|\.\d+)$/.test(s)) return null;
  const v = Number(s);
  return Number.isFinite(v) ? v : null;
}

export function isAnswered(q: Pick<ScorableQuestion, 'questionType'>, r: ScorableResponse | null | undefined): boolean {
  if (!r) return false;
  if (q.questionType === 'numerical') return String(r.numericalValue ?? '').trim() !== '';
  if (q.questionType === 'multiple') return Array.isArray(r.selectedOptions) && r.selectedOptions.length > 0;
  return !!String(r.selectedOption ?? '').trim();
}

export function evaluateQuestion(q: ScorableQuestion, r: ScorableResponse | null | undefined, rule: MarkingRule): { status: EvalStatus; marks: number } {
  if (!isAnswered(q, r)) return { status: 'UNATTEMPTED', marks: r2(rule.unanswered) };
  const wrong = { status: 'INCORRECT' as const, marks: r2(rule.incorrect) };
  const right = { status: 'CORRECT' as const, marks: r2(rule.correct) };

  if (q.questionType === 'objective') {
    const sel = String(r!.selectedOption).trim().toUpperCase();
    const key = String(q.correctOption ?? '').trim().toUpperCase();
    return OPTION.test(key) && sel === key ? right : wrong;
  }

  if (q.questionType === 'multiple') {
    const key = new Set((q.correctOptions || []).map((o) => String(o).trim().toUpperCase()).filter((o) => OPTION.test(o)));
    const sel = new Set((r!.selectedOptions || []).map((o) => String(o).trim().toUpperCase()));
    if (key.size === 0) return wrong;
    for (const o of sel) if (!key.has(o)) return wrong; // any wrong option chosen
    if (sel.size === key.size) return right;
    if (rule.partial?.mode === 'PER_CORRECT_OPTION') return { status: 'PARTIAL', marks: r2(sel.size * rule.partial.marksPerOption) };
    return wrong;
  }

  // numerical
  const n = { ...DEFAULT_NUMERICAL, ...(rule.numerical || {}) };
  const parsed = parseNumericResponse(r!.numericalValue);
  if (parsed === null) return wrong;
  if (n.integerOnly && !Number.isInteger(parsed)) return wrong;
  const v = applyPrecision(parsed, n);
  const from = Number(q.rangeFrom);
  if (!Number.isFinite(from)) return wrong;
  const toRaw = q.rangeTo === null || q.rangeTo === undefined || String(q.rangeTo).trim() === '' ? from : Number(q.rangeTo);
  const to = Number.isFinite(toRaw) ? toRaw : from;
  const lo = Math.min(from, to), hi = Math.max(from, to);
  const qTol = q.tolerance === null || q.tolerance === undefined || String(q.tolerance).trim() === '' ? NaN : Math.abs(Number(q.tolerance));
  let tol: number;
  if (Number.isFinite(qTol) && qTol > 0) tol = qTol; // the question's own tolerance wins
  else if (n.toleranceMode === 'PERCENT') tol = (Math.max(Math.abs(lo), Math.abs(hi)) * n.tolerance) / 100;
  else tol = n.tolerance;
  return v >= lo - tol - 1e-9 && v <= hi + tol + 1e-9 ? right : wrong;
}

// ------------------------------------------------------------------ totals
export interface SectionTotalInput { key: string; raw: number; cap: number | null }

export function applyCaps(sections: SectionTotalInput[], overallMax: number | null, minimumTotal: number | null) {
  const perSection = sections.map((s) => {
    const capped = s.cap !== null && s.cap !== undefined && s.raw > s.cap ? s.cap : s.raw;
    return { key: s.key, raw: r2(s.raw), score: r2(capped), capped: capped !== s.raw };
  });
  let total = r2(perSection.reduce((m, s) => m + s.score, 0));
  let overallCapped = false, floored = false;
  if (overallMax !== null && overallMax !== undefined && total > overallMax) { total = r2(overallMax); overallCapped = true; }
  if (minimumTotal !== null && minimumTotal !== undefined && total < minimumTotal) { total = r2(minimumTotal); floored = true; }
  return { perSection, total, overallCapped, floored };
}
