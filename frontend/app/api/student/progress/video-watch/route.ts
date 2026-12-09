// Phase 3.18: player position reports for server-verified video completion.
// Body: { courseId, videoId, positionSeconds }. The server credits only natural forward playback
// (see lib/learning/video-policy.ts). Response: watched / required seconds and eligibility.
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/serverAuth';
import { consumeRateLimit } from '@/lib/auth/rateLimiter';
import { LearningProgressService } from '@/lib/learning/progress-service';
import { checkContentInCourse } from '@/lib/learning/content-binding';
import { recordWatchReport } from '@/lib/learning/video-watch';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req);
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;
  const rl = consumeRateLimit(`video_watch_${auth.user.id}`, 120, 60 * 1000);
  if (!rl.allowed) return NextResponse.json({ success: false, code: 'RATE_LIMITED', error: 'Too many progress reports.' }, { status: 429 });
  const body = await req.json().catch(() => null);
  const courseId = Number(body?.courseId);
  const videoId = String(body?.videoId ?? '').trim();
  if (!Number.isInteger(courseId) || courseId <= 0 || !videoId) {
    return NextResponse.json({ success: false, code: 'INVALID_REQUEST', error: 'courseId and videoId are required.' }, { status: 400 });
  }
  if (!(await LearningProgressService.isStudentEligibleForCourse(auth.user.id, courseId))) {
    return NextResponse.json({ success: false, error: 'Forbidden: You do not have active access to this course.' }, { status: 403 });
  }
  const binding = checkContentInCourse('VIDEO', videoId, courseId);
  if (!binding.ok) return NextResponse.json({ success: false, code: binding.code, error: binding.error }, { status: binding.status });
  const r = await recordWatchReport({ userId: auth.user.id, courseId, video: binding.item, durationSeconds: binding.durationSeconds, positionSeconds: body?.positionSeconds });
  if (!r.ok) return NextResponse.json({ success: false, code: r.code, error: r.error }, { status: r.status });
  return NextResponse.json({ success: true, data: r });
}
