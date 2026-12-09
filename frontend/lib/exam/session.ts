// ==============================================================================
// 10Q CHALLENGE — Phase 3.14: exam heartbeat, single-session control and exact resume
//
// Server time is the only clock. The examination deadline (attempt.expiresAt) is fixed when the
// attempt is created and is NEVER changed here: a refresh, a reconnect or a session takeover only
// restores state; it cannot add time.
//
// Session model (multiple tabs / devices):
//   * The first heartbeat claims the attempt for a client-generated sessionId (UUID).
//   * While that session is live (heartbeat within SESSION_STALE_MS), another sessionId is refused
//     with 409 SESSION_CONFLICT. The student may explicitly take over (takeover: true); the old
//     session is then superseded and every further heartbeat / answer from it gets
//     409 SESSION_SUPERSEDED. A session that went silent (closed tab, lost network) for longer
//     than SESSION_STALE_MS can be replaced without a takeover.
//   * Heartbeats carry a per-session monotonically increasing `seq`. A repeated seq is an
//     idempotent no-op (network retry); a lower seq is a replayed / out-of-order event (409).
//   * `clientSentAt` must lie within the accepted window of server time (replay/stale guard).
//   * The store is written only when something changed (claim, takeover, position) or when the
//     persisted lastHeartbeatAt is older than HEARTBEAT_PERSIST_MS.
// ==============================================================================
import crypto from 'crypto';
import {
  withAttemptStoreLock,
  checkAndAutoFinalizeAttempt,
  type TestAttemptRecord,
} from '@/lib/db/test-attempts';

export { EXAM_SESSION_STALE_MS as SESSION_STALE_MS } from '@/lib/db/test-attempts';
import { EXAM_SESSION_STALE_MS } from '@/lib/db/test-attempts';
export const HEARTBEAT_PERSIST_MS = 30_000;
export const HEARTBEAT_INTERVAL_HINT_MS = 15_000;
export const MAX_CLIENT_SKEW_MS = 5 * 60_000; // clientSentAt may be at most 5 min ahead of server time
export const MAX_EVENT_AGE_MS = 2 * 60_000; // events older than 2 min (queued during an outage) are refused

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ExamActor {
  userId: number;
  publicId?: string | null;
}

export interface HeartbeatInput {
  attemptId: string;
  sessionId: string;
  seq: number;
  clientSentAt?: string;
  takeover?: boolean;
  position?: { questionId?: number; sectionId?: number | null; questionIndex?: number } | null;
}

export type ExamResult<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number; code: string; error: string; data?: any };

const fail = (status: number, code: string, error: string, data?: any): ExamResult<never> => ({ ok: false, status, code, error, data });

/** Ownership by the legacy integer id AND, when both sides carry it, the permanent student UUID. */
export function ownsAttempt(attempt: TestAttemptRecord, actor: ExamActor): boolean {
  if (Number(attempt.studentId) !== Number(actor.userId)) return false;
  if (attempt.studentUuid && actor.publicId && attempt.studentUuid !== actor.publicId) return false;
  return true;
}

export function remainingSeconds(attempt: TestAttemptRecord, nowMs = Date.now()): number {
  return Math.max(0, Math.floor((new Date(attempt.expiresAt).getTime() - nowMs) / 1000));
}

function sessionLive(attempt: TestAttemptRecord, nowMs: number): boolean {
  const s = attempt.examSession;
  return Boolean(s && nowMs - new Date(s.lastHeartbeatAt).getTime() < EXAM_SESSION_STALE_MS);
}

function lastSavedAt(attempt: TestAttemptRecord): string | null {
  const times = Object.values(attempt.responses || {}).map((r) => r.updatedAt).filter(Boolean).sort();
  return times.length ? times[times.length - 1] : null;
}

/** The resume payload: everything a reconnecting client needs, computed from server state. */
export function resumeState(attempt: TestAttemptRecord, nowMs = Date.now()) {
  const responses = Object.values(attempt.responses || {}).map((r) => ({
    questionId: r.questionId,
    questionType: r.questionType,
    selectedOption: r.selectedOption ?? null,
    numericalValue: r.numericalValue ?? null,
    isMarkedForReview: Boolean(r.isMarkedForReview),
    version: r.version,
    updatedAt: r.updatedAt,
  }));
  return {
    attemptId: attempt.id,
    status: attempt.status,
    serverNow: new Date(nowMs).toISOString(),
    startedAt: attempt.startedAt,
    expiresAt: attempt.expiresAt,
    remainingSeconds: remainingSeconds(attempt, nowMs),
    position: attempt.resumePosition || null,
    responses,
    markedForReview: responses.filter((r) => r.isMarkedForReview).map((r) => r.questionId),
    visitedQuestionIds: attempt.visitedQuestionIds || [],
    lastSavedAt: lastSavedAt(attempt),
    session: attempt.examSession
      ? { live: sessionLive(attempt, nowMs), lastHeartbeatAt: attempt.examSession.lastHeartbeatAt }
      : null,
    heartbeatIntervalMs: HEARTBEAT_INTERVAL_HINT_MS,
  };
}

function validatePosition(attempt: TestAttemptRecord, pos: HeartbeatInput['position']): ExamResult<null> | null {
  if (!pos || pos.questionId === undefined || pos.questionId === null) return null;
  const qid = Number(pos.questionId);
  const snaps = attempt.questionSnapshots || {};
  const snap = snaps[String(qid)];
  if (!Number.isInteger(qid) || qid <= 0 || (Object.keys(snaps).length > 0 && !snap)) {
    return fail(400, 'INVALID_POSITION', `Question #${pos.questionId} is not part of this attempt.`);
  }
  if (snap && pos.sectionId !== undefined && pos.sectionId !== null && Number(pos.sectionId) !== Number(snap.subjectId)) {
    return fail(400, 'INVALID_POSITION', 'The section does not match the question.');
  }
  return null;
}

/**
 * Validate and record one heartbeat. Pure decision logic over the locked attempt; writes only when
 * needed. Returns the authoritative timing and resume state.
 */
export async function recordHeartbeat(actor: ExamActor, input: HeartbeatInput, nowMs = Date.now()): Promise<ExamResult<any>> {
  if (!input.attemptId) return fail(400, 'INVALID_REQUEST', 'Attempt ID is required.');
  if (!UUID_RE.test(String(input.sessionId || ''))) return fail(400, 'INVALID_SESSION', 'sessionId must be a UUID generated by the exam client.');
  const seq = Number(input.seq);
  if (!Number.isSafeInteger(seq) || seq < 1) return fail(400, 'INVALID_SEQUENCE', 'seq must be a positive integer.');
  if (input.clientSentAt !== undefined) {
    const t = Date.parse(String(input.clientSentAt));
    if (Number.isNaN(t)) return fail(400, 'INVALID_TIMESTAMP', 'clientSentAt is not a valid timestamp.');
    if (t - nowMs > MAX_CLIENT_SKEW_MS) return fail(400, 'CLOCK_SKEW', 'clientSentAt is too far in the future.');
    if (nowMs - t > MAX_EVENT_AGE_MS) return fail(409, 'STALE_EVENT', 'This heartbeat is too old and was ignored.');
  }

  // Expiry first (outside the lock): finalise an expired attempt exactly once (TIMEOUT).
  const pre = await checkAndAutoFinalizeAttempt(input.attemptId, actor.userId);
  if (!pre) return fail(404, 'NOT_FOUND', 'Test attempt not found.');
  if (!ownsAttempt(pre, actor)) return fail(403, 'FORBIDDEN', 'Access forbidden: this test attempt belongs to another student.');

  return withAttemptStoreLock<ExamResult<any>>((all) => {
    const idx = all.findIndex((a) => a.id === input.attemptId);
    if (idx === -1) return { result: fail(404, 'NOT_FOUND', 'Test attempt not found.'), write: false };
    const attempt = all[idx];
    if (!ownsAttempt(attempt, actor)) return { result: fail(403, 'FORBIDDEN', 'Access forbidden: this test attempt belongs to another student.'), write: false };
    if (attempt.status !== 'IN_PROGRESS') {
      return { result: fail(410, attempt.status === 'COMPLETED' ? 'ATTEMPT_SUBMITTED' : 'ATTEMPT_CLOSED', `This attempt is ${attempt.status.toLowerCase().replace('_', ' ')}.`), write: false };
    }
    if (nowMs >= new Date(attempt.expiresAt).getTime()) {
      return { result: fail(410, 'ATTEMPT_EXPIRED', 'This attempt has expired.'), write: false };
    }
    const posErr = validatePosition(attempt, input.position);
    if (posErr) return { result: posErr, write: false };

    const nowIso = new Date(nowMs).toISOString();
    const cur = attempt.examSession;
    let write = false;
    let event: 'CLAIMED' | 'TAKEN_OVER' | 'REPLACED_STALE' | 'HEARTBEAT' | 'DUPLICATE' = 'HEARTBEAT';

    if (!cur) {
      attempt.examSession = { sessionId: input.sessionId, claimedAt: nowIso, lastHeartbeatAt: nowIso, lastSeq: seq, supersededSessionIds: [] };
      event = 'CLAIMED';
      write = true;
    } else if (cur.sessionId !== input.sessionId) {
      if ((cur.supersededSessionIds || []).includes(input.sessionId) && !input.takeover) {
        return { result: fail(409, 'SESSION_SUPERSEDED', 'This exam was opened in another tab or device. Continue there, or reload to take over.'), write: false };
      }
      const live = sessionLive(attempt, nowMs);
      if (live && !input.takeover) {
        return { result: fail(409, 'SESSION_CONFLICT', 'This exam is already open in another tab or device.', { activeSince: cur.claimedAt, lastHeartbeatAt: cur.lastHeartbeatAt }), write: false };
      }
      const superseded = [...(cur.supersededSessionIds || []), cur.sessionId].slice(-20);
      attempt.examSession = { sessionId: input.sessionId, claimedAt: nowIso, lastHeartbeatAt: nowIso, lastSeq: seq, supersededSessionIds: superseded };
      event = live ? 'TAKEN_OVER' : 'REPLACED_STALE';
      write = true;
    } else {
      if (seq === cur.lastSeq) event = 'DUPLICATE';
      else if (seq < cur.lastSeq) return { result: fail(409, 'STALE_EVENT', 'Out-of-order heartbeat ignored.', { lastSeq: cur.lastSeq }), write: false };
      else {
        cur.lastSeq = seq;
        if (nowMs - new Date(cur.lastHeartbeatAt).getTime() >= HEARTBEAT_PERSIST_MS) { cur.lastHeartbeatAt = nowIso; write = true; }
      }
    }

    if (event !== 'DUPLICATE' && input.position && input.position.questionId !== undefined && input.position.questionId !== null) {
      const qid = Number(input.position.questionId);
      const snap = (attempt.questionSnapshots || {})[String(qid)];
      const next = {
        questionId: qid,
        sectionId: snap ? Number(snap.subjectId) : input.position.sectionId ?? null,
        questionIndex: Number.isInteger(input.position.questionIndex) ? Number(input.position.questionIndex) : (snap ? snap.questionNumber - 1 : 0),
      };
      const prev = attempt.resumePosition;
      if (!prev || prev.questionId !== next.questionId || prev.sectionId !== next.sectionId || prev.questionIndex !== next.questionIndex) {
        attempt.resumePosition = { ...next, updatedAt: nowIso };
        attempt.visitedQuestionIds = attempt.visitedQuestionIds || [];
        if (!attempt.visitedQuestionIds.includes(qid)) attempt.visitedQuestionIds.push(qid);
        write = true;
      }
    }
    if (write) { attempt.updatedAt = nowIso; if (attempt.examSession) attempt.examSession.lastHeartbeatAt = nowIso; }
    return { result: { ok: true, status: 200, data: { event, persisted: write, ...resumeState(attempt, nowMs) } }, write };
  });
}

/** Resume: read-only restoration (finalises an expired attempt first). */
export async function getResumeState(actor: ExamActor, attemptId: string, nowMs = Date.now()): Promise<ExamResult<any>> {
  const attempt = await checkAndAutoFinalizeAttempt(attemptId, actor.userId);
  if (!attempt) return fail(404, 'NOT_FOUND', 'Test attempt not found.');
  if (!ownsAttempt(attempt, actor)) return fail(403, 'FORBIDDEN', 'Access forbidden: this test attempt belongs to another student.');
  return { ok: true, status: 200, data: resumeState(attempt, nowMs) };
}

/** Answer/submit guard lives with the store (lib/db/test-attempts.ts) to avoid an import cycle. */
export { examSessionGuard as sessionGuard } from '@/lib/db/test-attempts';

export function newSessionId(): string { return crypto.randomUUID(); }
