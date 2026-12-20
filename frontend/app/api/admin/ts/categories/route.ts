import { NextRequest, NextResponse } from 'next/server';
import { MODULE, adminFor, readJson, respond, bad, serverError } from '@/lib/testseries/admin-api';
import { configurationOf, groupSeries, listCategories, saveCategory } from '@/lib/testseries/categories';
import { readPatterns } from '@/lib/testseries/library';
import { readTestSeriesFromDb } from '@/lib/db/test-series';
import { readExamsFromDb } from '@/lib/db/exams';

export const dynamic = 'force-dynamic';

/**
 * Exam categories with their exam configuration (pattern) and verification state, and the series in
 * each category (matched by the existing examTag only). Series rows come from /api/admin/ts/overview.
 */
export async function GET(req: NextRequest) {
  const a = await adminFor(req, MODULE, 'LIST_EXAM_CATEGORIES');
  if (!a.ok) return a.response;
  try {
    const cats = listCategories();
    const patterns = readPatterns();
    const { groups, uncategorised } = groupSeries(readTestSeriesFromDb() as any[], cats);
    const exams = new Map((readExamsFromDb() as any[]).map((e) => [Number(e.id), e.examName]));
    return NextResponse.json({
      success: true,
      data: {
        categories: cats.map((c) => ({ ...c, examName: c.examId ? exams.get(Number(c.examId)) ?? null : null, configuration: configurationOf(c, patterns), seriesIds: groups.get(c.key) || [] })),
        uncategorised,
        patterns: patterns.filter((p) => p.status !== 'Archived').map((p) => ({ id: p.id, name: p.name, version: p.version, status: p.status, verification: p.verification?.status || 'UNVERIFIED' })),
      },
    });
  } catch (err) { return serverError('GET /api/admin/ts/categories', err); }
}

/** Add an exam category { key, name, examTags[], defaultPatternId?, examId? }. */
export async function POST(req: NextRequest) {
  const a = await adminFor(req, MODULE, 'CREATE_EXAM_CATEGORY');
  if (!a.ok) return a.response;
  const body = await readJson(req);
  if (!body) return bad('Invalid request body.');
  try {
    const examIds = new Set((readExamsFromDb() as any[]).map((e) => Number(e.id)));
    const r = await saveCategory(null, body, a.actor, { examIds });
    return respond(req, a, r, { action: 'CREATE_EXAM_CATEGORY', entityType: 'exam-category', entityId: r.ok ? r.value.key : null, operation: 'create' }, 201);
  } catch (err) { return serverError('POST /api/admin/ts/categories', err); }
}
