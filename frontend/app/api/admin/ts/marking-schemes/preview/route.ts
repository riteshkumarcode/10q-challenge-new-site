import { NextRequest, NextResponse } from 'next/server';
import { MODULE, adminFor, readJson, bad } from '@/lib/testseries/admin-api';
import { normScheme } from '@/lib/testseries/library';
import { evaluateQuestion, r2, ruleFor, validateScheme } from '@/lib/testseries/marking';

export const dynamic = 'force-dynamic';

/**
 * Scheme preview (no writes): validates an unsaved scheme and scores sample answers with it, using the
 * same evaluator as real submissions. Body: { scheme, samples: [{ questionType, correctOption?,
 * correctOptions?, rangeFrom?, rangeTo?, tolerance?, response: { selectedOption?, selectedOptions?, numericalValue? } }] }
 */
export async function POST(req: NextRequest) {
  const a = await adminFor(req, MODULE, 'LIST_MARKING_SCHEMES');
  if (!a.ok) return a.response;
  const body = await readJson(req);
  if (!body) return bad('Invalid request body.');
  const scheme = normScheme(body.scheme || {});
  const errors = validateScheme(scheme);
  const samples = Array.isArray(body.samples) ? body.samples.slice(0, 50) : [];
  const results = samples.map((s: any, i: number) => {
    const type = ['objective', 'multiple', 'numerical'].includes(s?.questionType) ? s.questionType : 'objective';
    const rule = ruleFor(scheme, type);
    if (!rule) return { index: i, questionType: type, error: `No rule for "${type}" questions in this scheme.` };
    const q = { id: i + 1, questionType: type, correctOption: s?.correctOption ?? null, correctOptions: Array.isArray(s?.correctOptions) ? s.correctOptions : null, rangeFrom: s?.rangeFrom ?? null, rangeTo: s?.rangeTo ?? null, tolerance: s?.tolerance ?? null };
    const r = evaluateQuestion(q as any, s?.response || null, rule);
    return { index: i, questionType: type, ruleType: rule.questionType, ...r };
  });
  const total = r2(results.reduce((t: number, x: any) => t + (Number(x.marks) || 0), 0));
  return NextResponse.json({ success: true, data: { valid: errors.length === 0, errors, results, total } });
}
