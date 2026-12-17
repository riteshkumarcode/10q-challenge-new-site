// ==============================================================================
// 10Q CHALLENGE — Phase 3.18: persistent server-side watch ledger (no schema change)
//
// One row per (student, video) in learning.student_learning_events:
//   event_type 'VIDEO_STARTED', idempotency_key 'vwatch:<userId>:<videoId>',
//   metadata = WatchLedger { kind: 'WATCH_LEDGER', intervals, lastPosition, lastReportAt, ... }.
// The row is locked (FOR UPDATE) for each report, so concurrent / repeated reports are serialised;
// unchanged reports (paused, duplicates) are not written. It lives in PostgreSQL, so it survives
// restarts and rebuilds. Readers that count learning events exclude kind = 'WATCH_LEDGER'.
// ==============================================================================
import { getCommerceDb } from '@/lib/commerce/db';
import { applyPositionReport, emptyLedger, evaluateCompletion, videoCompletionPolicy, type WatchLedger } from '@/lib/learning/video-policy';
import { videoProgressIdentifiers } from '@/lib/learning/content-binding';
import { resolveStudentUuid } from '@/lib/identity/student-uuid';

export const ledgerKey = (userId: number, videoId: number | string) => `vwatch:${Number(userId)}:${String(videoId)}`;

/** SQL fragment for event readers: exclude the watch-ledger rows from activity counts. */
export const NOT_WATCH_LEDGER_SQL = `COALESCE(metadata->>'kind', '') <> 'WATCH_LEDGER'`;

function parseLedger(m: any): WatchLedger | null {
  const v = typeof m === 'string' ? (() => { try { return JSON.parse(m); } catch { return null; } })() : m;
  return v && v.kind === 'WATCH_LEDGER' && Array.isArray(v.intervals) ? (v as WatchLedger) : null;
}

export async function getWatchLedger(userId: number, videoId: number | string): Promise<WatchLedger | null> {
  const db = await getCommerceDb();
  const r = await db.query(`SELECT metadata FROM learning.student_learning_events WHERE idempotency_key = $1`, [ledgerKey(userId, videoId)]);
  return r.rows[0] ? parseLedger(r.rows[0].metadata) : null;
}

export type WatchReportResult =
  | { ok: true; credited: number; kind: string; persisted: boolean; watchedSeconds: number; requiredSeconds: number; secondsRemaining: number; eligible: boolean }
  | { ok: false; status: number; code: string; error: string };

/**
 * Record one player-position report. Requires a server-observed start (the playback route records
 * an IN_PROGRESS row when the student opens the video).
 */
export async function recordWatchReport(params: { userId: number; courseId: number; video: any; durationSeconds: number; positionSeconds: number; nowMs?: number }): Promise<WatchReportResult> {
  const nowMs = params.nowMs ?? Date.now();
  const pos = Number(params.positionSeconds);
  if (!Number.isFinite(pos) || pos < 0 || pos > 24 * 3600) return { ok: false, status: 400, code: 'INVALID_POSITION', error: 'positionSeconds must be a number of seconds.' };
  const db = await getCommerceDb();
  const ids = videoProgressIdentifiers(params.video);
  const started = (await db.query(`SELECT status FROM learning.student_content_progress WHERE user_id = $1 AND content_type = 'VIDEO' AND content_identifier = ANY($2::text[]) LIMIT 1`, [params.userId, ids])).rows[0];
  if (!started) return { ok: false, status: 409, code: 'VIDEO_NOT_STARTED', error: 'Open the video in the classroom first.' };
  const key = ledgerKey(params.userId, params.video.__progressKey || params.video.id);
  return db.transaction(async (tx) => {
    let row = (await tx.query(`SELECT id, metadata FROM learning.student_learning_events WHERE idempotency_key = $1 FOR UPDATE`, [key])).rows[0];
    let ledger = row ? parseLedger(row.metadata) || emptyLedger() : emptyLedger();
    const step = applyPositionReport(ledger, pos, nowMs);
    let persisted = false;
    if (!row) {
      await tx.query(
        `INSERT INTO learning.student_learning_events (user_id, course_id, event_type, content_type, content_identifier, event_at, idempotency_key, metadata, student_uuid)
         VALUES ($1, $2, 'VIDEO_STARTED', 'VIDEO', $3, NOW(), $4, $5::jsonb, $6)
         ON CONFLICT (idempotency_key) DO NOTHING`,
        [params.userId, params.courseId, String(params.video.__progressKey || params.video.id), key, JSON.stringify(step.ledger), resolveStudentUuid(params.userId)]
      );
      persisted = true;
    } else if (step.changed) {
      await tx.query(`UPDATE learning.student_learning_events SET metadata = $2::jsonb WHERE id = $1`, [row.id, JSON.stringify(step.ledger)]);
      persisted = true;
    }
    ledger = step.ledger;
    const ev = evaluateCompletion(ledger, params.durationSeconds);
    return { ok: true, credited: step.credited, kind: step.kind, persisted, watchedSeconds: ev.watchedSeconds, requiredSeconds: ev.requiredSeconds, secondsRemaining: ev.secondsRemaining, eligible: ev.eligible };
  });
}

export async function evaluateVideoCompletion(userId: number, video: any, durationSeconds: number) {
  return evaluateCompletion(await getWatchLedger(userId, video.__progressKey || video.id), durationSeconds, videoCompletionPolicy());
}
