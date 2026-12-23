// ==============================================================================
// 10Q CHALLENGE LMS — SECURE TEST ATTEMPT DATA ACCESS LAYER
// Storage: File-backed JSON store in data/test-attempts.json
// ==============================================================================

import { visibleRecords } from '@/lib/testseries/import-visibility';
import fs from 'fs';
import { mutableStoreRoot } from '../storage/runtime-store';
import path from 'path';
import crypto from 'node:crypto';
import { getTestSeriesById, getTestPaperVersion } from './test-series';
import { getQuestionById, QuestionRecord, readQuestionsFromDb } from './questions';
import { readSubjectsFromDb } from './subjects';
import { readChaptersFromDb } from './chapters';
import { evaluateTestAttempt, AttemptEvaluationResult } from './test-evaluation';
import { finalizeV2, isV2, v2SubmitBlock } from '../testseries/engine';
import { chapterLabel } from './question-identity';

export interface MarkingScheme {
  positiveMarks: number;
  negativeMarks: number;
}

export interface QuestionSnapshot {
  id: number;
  questionNumber: number;
  questionType: 'objective' | 'numerical';
  subjectId: number;
  subjectName: string;
  chapterId: number | null;
  chapterName: string;
  questionContent: string;
  optionA?: string;
  optionB?: string;
  optionC?: string;
  optionD?: string;
  correctOption?: 'A' | 'B' | 'C' | 'D';
  rangeFrom?: number | string;
  rangeTo?: number | string;
  tolerance?: number | string;
  explanation?: string;
  difficulty: string;
  orderNumber?: number;
  positiveMarks: number;
  negativeMarks: number;
}

export interface StudentQuestionResponse {
  questionId: number;
  questionType: 'objective' | 'numerical';
  selectedOption?: 'A' | 'B' | 'C' | 'D' | null;
  numericalValue?: string | null;
  isMarkedForReview: boolean;
  version: number;
  firstAnsweredAt?: string;
  updatedAt: string;
}

export interface ExamSessionState {
  sessionId: string;
  claimedAt: string;
  lastHeartbeatAt: string;
  lastSeq: number;
  supersededSessionIds?: string[];
}

export interface ExamResumePosition {
  questionId: number;
  sectionId: number | null;
  questionIndex: number;
  updatedAt: string;
}

export interface TestAttemptRecord {
  id: string; // Unique attempt ID e.g. att_1795024800000_3a8f
  studentId: number;
  studentName: string;
  studentEmail: string;
  /** Permanent account identity (users.publicId, UUIDv7) when the account has one; never inferred. */
  studentUuid?: string | null;
  paperId: number;
  paperTitle: string;
  paperVersion?: number; // Exactly records paper version used at attempt creation
  examTag: string;
  targetYear: number;
  durationMinutes: number;
  totalQuestions: number;
  totalMarks: number;
  markingScheme: MarkingScheme;
  startedAt: string; // ISO string generated strictly by server
  expiresAt: string; // ISO string = startedAt + durationMinutes
  status: 'IN_PROGRESS' | 'COMPLETED' | 'ABANDONED';
  responses?: Record<string, StudentQuestionResponse>; // Keyed by string(questionId)
  visitedQuestionIds?: number[];
  questionSnapshots?: Record<string, QuestionSnapshot>; // Immutable snapshot of questions for this attempt
  submittedAt?: string;
  submissionReason?: 'MANUAL' | 'TIMEOUT';
  result?: AttemptEvaluationResult;
  /** Phase 3.14: the single exam session (tab/device) allowed to drive this attempt. */
  examSession?: ExamSessionState;
  /** Phase 3.14: last confirmed navigation position (restored on reconnect). */
  resumePosition?: ExamResumePosition;
  createdAt: string;
  updatedAt: string;
}

// In-process AsyncMutex to serialize write operations
class AsyncMutex {
  private queue: Promise<any> = Promise.resolve();

  async run<T>(task: () => Promise<T> | T): Promise<T> {
    const res = this.queue.then(async () => {
      return await task();
    });
    this.queue = res.catch(() => {});
    return res;
  }
}

export const attemptMutex = new AsyncMutex();

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: any) {
    return err.code === 'EPERM';
  }
}

// Advisory cross-process file lock with timeout and safe stale lock recovery
async function acquireAttemptFileLock(lockName = 'test-attempts', timeoutMs = 8000): Promise<() => Promise<void>> {
  const paths = getTestAttemptsDataPaths();
  const primaryDir = path.dirname(paths[0]);
  const lockFile = path.join(primaryDir, `.${lockName}.lock`);
  const start = Date.now();
  let fd: number | null = null;

  while (Date.now() - start < timeoutMs) {
    try {
      fd = fs.openSync(lockFile, 'wx');
      fs.writeFileSync(fd, `${process.pid}\n${Date.now()}`, 'utf-8');
      break;
    } catch (err: any) {
      if (err.code === 'EEXIST') {
        try {
          if (fs.existsSync(lockFile)) {
            const content = fs.readFileSync(lockFile, 'utf-8');
            const lines = content.split('\n');
            const lockPid = parseInt(lines[0], 10);
            const lockTime = parseInt(lines[1], 10);
            const ageMs = Date.now() - (isNaN(lockTime) ? 0 : lockTime);

            // Stale lock recovery: only if older than 10s AND (process dead OR absolute ceiling 30s)
            if (ageMs > 10000 && !isNaN(lockPid)) {
              if (!isProcessAlive(lockPid) || ageMs > 30000) {
                try { fs.unlinkSync(lockFile); } catch {}
                continue;
              }
            }
          }
        } catch {}
        await new Promise((r) => setTimeout(r, 20));
      } else {
        // Windows/transient handle error: wait briefly and retry
        await new Promise((r) => setTimeout(r, 25));
      }
    }
  }

  if (fd === null) {
    throw new Error(`LockAcquisitionError: Could not acquire lock '${lockName}' within ${timeoutMs}ms.`);
  }

  return async () => {
    try {
      if (fd !== null) {
        try { fs.closeSync(fd); } catch {}
      }
      if (fs.existsSync(lockFile)) {
        try { fs.unlinkSync(lockFile); } catch {}
      }
    } catch {}
  };
}

/** Persistent-store candidates, in priority order. Shared by the writer and every reader. */
function persistentAttemptCandidates(persistentDir: string): string[] {
  return [path.join(persistentDir, 'data', 'test-attempts.json'), path.join(persistentDir, 'test-attempts.json')];
}

/** App-folder candidates (development without DATA_STORE_DIR only). */
function appFolderAttemptCandidates(): string[] {
  const cwd = process.cwd();
  return [path.join(cwd, 'data', 'test-attempts.json'), path.join(cwd, 'frontend', 'data', 'test-attempts.json')];
}

function getTestAttemptsDataPaths(): string[] {
  const cwd = process.cwd();
  // Phase 3.1D: production requires DATA_STORE_DIR (throws otherwise); when configured it is the ONLY location.
  const persistentDir = mutableStoreRoot('test attempts');
  if (persistentDir) {
    const candidates = persistentAttemptCandidates(persistentDir);
    for (const p of candidates) {
      if (fs.existsSync(p)) return [p];
    }
    const target = path.join(persistentDir, 'test-attempts.json');
    const dir = path.dirname(target);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    return [target];
  }

  const candidates = appFolderAttemptCandidates();
  void cwd;
  const uniqueDirs = new Set<string>();
  const validPaths: string[] = [];
  for (const p of candidates) {
    const dir = path.dirname(p);
    if (!uniqueDirs.has(dir) && fs.existsSync(dir)) {
      uniqueDirs.add(dir);
      validPaths.push(p);
    }
  }
  if (validPaths.length === 0) {
    const fallback = path.join(cwd, 'data', 'test-attempts.json');
    const dir = path.dirname(fallback);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    validPaths.push(fallback);
  }
  return validPaths;
}

export type AttemptStoreRead =
  | { ok: true; attempts: TestAttemptRecord[]; source: string | null }
  | { ok: false; reason: 'STORE_UNAVAILABLE' | 'MALFORMED' | 'READ_ERROR'; message: string };

/**
 * Strict, read-only access to the authoritative attempt store for administrative readers.
 * Same resolution as the Student LMS writer (getTestAttemptsDataPaths), but:
 *   - never creates directories or files;
 *   - when DATA_STORE_DIR is configured it NEVER falls back to the app folder: an unreachable
 *     persistent store is reported as STORE_UNAVAILABLE instead of showing an empty dataset;
 *   - in production DATA_STORE_DIR is required;
 *   - malformed JSON or a non-array payload is reported (MALFORMED), never treated as "no attempts".
 * A persistent store that exists but has no attempts file yet is a genuine empty store (ok, []).
 */
export function readTestAttemptsStrict(): AttemptStoreRead {
  const persistentDir = process.env.DATA_STORE_DIR?.trim();
  let candidates: string[];
  if (persistentDir) {
    try {
      if (!fs.existsSync(persistentDir) || !fs.statSync(persistentDir).isDirectory()) {
        return { ok: false, reason: 'STORE_UNAVAILABLE', message: 'The persistent data store (DATA_STORE_DIR) is not reachable.' };
      }
    } catch {
      return { ok: false, reason: 'STORE_UNAVAILABLE', message: 'The persistent data store (DATA_STORE_DIR) is not reachable.' };
    }
    candidates = persistentAttemptCandidates(persistentDir);
  } else if (process.env.NODE_ENV === 'production') {
    return { ok: false, reason: 'STORE_UNAVAILABLE', message: 'DATA_STORE_DIR is not configured; test attempts cannot be read in production.' };
  } else {
    candidates = appFolderAttemptCandidates();
  }
  const file = candidates.find((p) => fs.existsSync(p));
  if (!file) return { ok: true, attempts: [], source: null };
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf-8');
  } catch {
    return { ok: false, reason: 'READ_ERROR', message: 'The test attempt store could not be read.' };
  }
  if (!raw.trim()) return { ok: true, attempts: [], source: file };
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return { ok: false, reason: 'MALFORMED', message: 'The test attempt store is not a list of attempts.' };
    return { ok: true, attempts: parsed, source: file };
  } catch {
    return { ok: false, reason: 'MALFORMED', message: 'The test attempt store contains malformed data.' };
  }
}

export function readTestAttemptsFromDb(): TestAttemptRecord[] {
  const paths = getTestAttemptsDataPaths();
  for (const filePath of paths) {
    try {
      if (fs.existsSync(filePath)) {
        const raw = fs.readFileSync(filePath, 'utf-8');
        if (raw.trim()) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) return parsed;
        }
      }
    } catch (err) {}
  }
  return [];
}

export function writeTestAttemptsToDb(attempts: TestAttemptRecord[]): void {
  const json = JSON.stringify(attempts, null, 2);
  const paths = getTestAttemptsDataPaths();
  for (const filePath of paths) {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${filePath}.tmp.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
    
    // Write to temp file and flush
    const tmpFd = fs.openSync(tmpPath, 'w');
    fs.writeFileSync(tmpFd, json, 'utf-8');
    fs.fsyncSync(tmpFd);
    fs.closeSync(tmpFd);

    // Atomic replacement with retry loop on Windows
    let replaced = false;
    let lastError: any = null;
    for (let attempt = 0; attempt < 10; attempt++) {
      try {
        fs.renameSync(tmpPath, filePath);
        replaced = true;
        break;
      } catch (err: any) {
        lastError = err;
        if (err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES') {
          // Windows transient lock - brief spin-delay
          const delayMs = 15 * (attempt + 1);
          const startWait = Date.now();
          while (Date.now() - startWait < delayMs) {}
        } else {
          break;
        }
      }
    }

    if (!replaced) {
      // Safe cleanup without touching original target file
      try { fs.unlinkSync(tmpPath); } catch {}
      throw new Error(`AtomicWriteError: Failed to safely replace '${filePath}' after retries: ${lastError?.message || 'Unknown error'}`);
    }
  }
}

export function getAttemptById(attemptId: string): TestAttemptRecord | null {
  const attempts = readTestAttemptsFromDb();
  return attempts.find((a) => a.id === attemptId) || null;
}

export function getAttemptsForStudent(studentId: number): TestAttemptRecord[] {
  const attempts = readTestAttemptsFromDb();
  return attempts
    .filter((a) => Number(a.studentId) === Number(studentId))
    .sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime());
}

export async function checkAndAutoFinalizeAttempt(
  attemptId: string,
  studentId: number
): Promise<TestAttemptRecord | null> {
  const attempt = getAttemptById(attemptId);
  if (!attempt) return null;

  if (attempt.status === 'IN_PROGRESS') {
    const nowMs = Date.now();
    const expiryMs = new Date(attempt.expiresAt).getTime();
    if (nowMs >= expiryMs) {
      await submitTestAttempt({
        attemptId,
        studentId: attempt.studentId,
        submissionReason: 'TIMEOUT',
      });
      return getAttemptById(attemptId);
    }
  }

  return attempt;
}

export function getActiveAttemptForStudent(
  studentId: number,
  paperId: number
): TestAttemptRecord | null {
  const attempts = readTestAttemptsFromDb();
  const now = Date.now();
  // Find in-progress attempt for this student and paper that has not expired
  return (
    attempts.find((a) => {
      if (a.studentId !== studentId || a.paperId !== paperId) return false;
      if (a.status !== 'IN_PROGRESS') return false;
      const expiryTime = new Date(a.expiresAt).getTime();
      return expiryTime > now;
    }) || null
  );
}

export interface CreateAttemptInput {
  studentId: number;
  studentName: string;
  studentEmail: string;
  /** Permanent account identity (users.publicId, UUIDv7) when the account has one; never inferred. */
  studentUuid?: string | null;
  paperId: number;
  paperTitle: string;
  examTag: string;
  targetYear: number;
  durationMinutes: number;
  totalQuestions: number;
  totalMarks: number;
}

export async function createTestAttempt(input: CreateAttemptInput): Promise<{
  attempt: TestAttemptRecord;
  isExisting: boolean;
}> {
  return attemptMutex.run(async () => {
    let releaseLock: (() => Promise<void>) | null = null;
    try {
      releaseLock = await acquireAttemptFileLock();

      // 1. Idempotency Check inside critical section with freshest state
      const existing = getActiveAttemptForStudent(input.studentId, input.paperId);
      if (existing) {
        return { attempt: existing, isExisting: true };
      }

      // 2. Generate unique secure attempt ID
      const timestamp = Date.now();
      const randomSuffix = crypto.randomBytes(3).toString('hex');
      const attemptId = `att_${timestamp}_${randomSuffix}`;

      const startedAtDate = new Date();
      const startedAt = startedAtDate.toISOString();
      const expiresAt = new Date(
        startedAtDate.getTime() + input.durationMinutes * 60 * 1000
      ).toISOString();

      // Load paper for version & question IDs
      const paper = getTestSeriesById(input.paperId);
      const paperVersion = paper?.version || 1;

      // Marking pattern based on exam / paper configuration
      const isBitsat = input.examTag.toLowerCase().includes('bitsat');
      const posMarks = paper?.markingScheme?.positiveMarks ?? (isBitsat ? 3 : 4);
      const negMarks = paper?.markingScheme?.negativeMarks ?? 1;
      const markingScheme: MarkingScheme = {
        positiveMarks: posMarks,
        negativeMarks: negMarks,
      };

      // Build immutable question snapshot for this attempt
      const questionSnapshots: Record<string, QuestionSnapshot> = {};
      if (paper?.questionIds && Array.isArray(paper.questionIds) && paper.questionIds.length > 0) {
        const allQ = visibleRecords(readQuestionsFromDb()); // never a question of an unfinished import
        const allS = readSubjectsFromDb();
        const allC = readChaptersFromDb();
        const sMap = new Map(allS.map((s) => [Number(s.id), s.subjectName]));
        const cMap = new Map(allC.map((c) => [Number(c.id), c.chapterName]));
        const qMap = new Map(allQ.map((q) => [Number(q.id), q]));

        paper.questionIds.forEach((qid, idx) => {
          const q = qMap.get(Number(qid));
          if (q && q.isActive !== false) {
            questionSnapshots[String(q.id)] = {
              id: q.id,
              questionNumber: idx + 1,
              questionType: q.questionType as 'objective' | 'numerical', // previous engine: multiple-correct never reaches it (start guard)
              subjectId: q.subjectId,
              subjectName: sMap.get(Number(q.subjectId)) || `Subject #${q.subjectId}`,
              chapterId: q.chapterId,
              chapterName: chapterLabel(q.chapterId, cMap.get(Number(q.chapterId))),
              questionContent: q.questionContent,
              optionA: q.optionA,
              optionB: q.optionB,
              optionC: q.optionC,
              optionD: q.optionD,
              correctOption: q.correctOption,
              rangeFrom: q.rangeFrom,
              rangeTo: q.rangeTo,
              tolerance: q.tolerance,
              explanation: q.explanation,
              difficulty: q.difficulty,
              orderNumber: q.orderNumber,
              positiveMarks: posMarks,
              negativeMarks: negMarks,
            };
          }
        });
      }

      const snapshotCount = Object.keys(questionSnapshots).length;

      const newAttempt: TestAttemptRecord = {
        id: attemptId,
        studentId: input.studentId,
        studentName: input.studentName,
        studentEmail: input.studentEmail,
        ...(input.studentUuid ? { studentUuid: input.studentUuid } : {}),
        paperId: input.paperId,
        paperTitle: input.paperTitle,
        paperVersion,
        examTag: input.examTag,
        targetYear: input.targetYear,
        durationMinutes: input.durationMinutes,
        totalQuestions: snapshotCount > 0 ? snapshotCount : input.totalQuestions,
        totalMarks: snapshotCount > 0 ? snapshotCount * posMarks : input.totalMarks,
        markingScheme,
        startedAt,
        expiresAt,
        status: 'IN_PROGRESS',
        responses: {},
        visitedQuestionIds: [],
        questionSnapshots,
        createdAt: startedAt,
        updatedAt: startedAt,
      };

      const all = readTestAttemptsFromDb();
      all.push(newAttempt);
      writeTestAttemptsToDb(all);

      return { attempt: newAttempt, isExisting: false };
    } finally {
      if (releaseLock) await releaseLock();
    }
  });
}

export interface SaveAnswerInput {
  attemptId: string;
  studentId: number;
  questionId: number;
  questionType: 'objective' | 'numerical';
  selectedOption?: string | null;
  numericalValue?: string | null;
  isMarkedForReview?: boolean;
  clientVersion?: number;
  /** Phase 3.14: exam session (tab/device) issuing the write. */
  sessionId?: string | null;
}

export async function saveStudentAnswer(
  input: SaveAnswerInput
): Promise<{
  success: boolean;
  response?: StudentQuestionResponse;
  attempt?: TestAttemptRecord;
  error?: string;
  status: number;
}> {
  return attemptMutex.run(async () => {
    let releaseLock: (() => Promise<void>) | null = null;
    try {
      releaseLock = await acquireAttemptFileLock();

      const all = readTestAttemptsFromDb();
      const attemptIndex = all.findIndex((a) => a.id === input.attemptId);
      if (attemptIndex === -1) {
        return { success: false, error: 'Test attempt not found.', status: 404 };
      }

      const attempt = all[attemptIndex];

      // 1. Student Identity Isolation: Strict Ownership Guard
      if (attempt.studentId !== input.studentId) {
        return {
          success: false,
          error: 'Access forbidden: this test attempt belongs to another student.',
          status: 403,
        };
      }

      // 2. Attempt Status Guard
      if (attempt.status !== 'IN_PROGRESS') {
        return {
          success: false,
          error: `Cannot modify answers: test attempt is ${attempt.status.toLowerCase().replace('_', ' ')}.`,
          status: 403,
        };
      }

      // 3. Authoritative Server Expiry Guard
      const nowMs = Date.now();
      const expiryMs = new Date(attempt.expiresAt).getTime();
      if (nowMs >= expiryMs) {
        return {
          success: false,
          error: 'Test attempt has expired. Answers can no longer be saved.',
          status: 403,
        };
      }

      // 3b. Phase 3.14: only the active exam session may write (multiple tabs / devices)
      const sg = examSessionGuard(attempt, input.sessionId, nowMs);
      if (!sg.ok) return { success: false, error: sg.error, code: sg.code, status: sg.status } as any;

      // 4. Verify Question Belongs to Test Paper or Attempt Question Snapshots
      const questionIdNum = Number(input.questionId);
      if (isNaN(questionIdNum) || questionIdNum <= 0) {
        return { success: false, error: 'Invalid question ID.', status: 400 };
      }

      let actualType: 'objective' | 'numerical' = 'objective';

      if (attempt.questionSnapshots && Object.keys(attempt.questionSnapshots).length > 0) {
        const snapshot = attempt.questionSnapshots[String(questionIdNum)];
        if (!snapshot) {
          return {
            success: false,
            error: `Question #${questionIdNum} does not belong to test attempt #${attempt.id}.`,
            status: 400,
          };
        }
        actualType = (snapshot.questionType as 'objective' | 'numerical') || 'objective';
      } else {
        // Fallback for legacy attempts: resolve authoritatively against attempt's paper version
        const targetVersion = attempt.paperVersion || 1;
        const versionConfig = getTestPaperVersion(attempt.paperId, targetVersion);
        if (!versionConfig) {
          return { success: false, error: 'Associated test paper not found.', status: 404 };
        }

        const validQuestionIds = versionConfig.questionIds || [];
        const isRecorded =
          (attempt.responses && attempt.responses[String(questionIdNum)]) ||
          (attempt.visitedQuestionIds && attempt.visitedQuestionIds.includes(questionIdNum));

        if (validQuestionIds.length > 0 && !validQuestionIds.includes(questionIdNum) && !isRecorded) {
          return {
            success: false,
            error: `Question #${questionIdNum} does not belong to test paper #${attempt.paperId} (v${targetVersion}).`,
            status: 400,
          };
        }

        // Verify Question Exists in Master Database & Validate Format
        const masterQuestion = getQuestionById(questionIdNum);
        if (!masterQuestion) {
          return {
            success: false,
            error: `Question #${questionIdNum} not found in question master bank.`,
            status: 404,
          };
        }
        actualType = masterQuestion.questionType as 'objective' | 'numerical';
      }
      let cleanOption: 'A' | 'B' | 'C' | 'D' | null = null;
      let cleanNumerical: string | null = null;

      if (actualType === 'objective') {
        if (input.selectedOption !== undefined && input.selectedOption !== null && input.selectedOption !== '') {
          const upperOpt = String(input.selectedOption).trim().toUpperCase();
          if (!['A', 'B', 'C', 'D'].includes(upperOpt)) {
            return {
              success: false,
              error: 'Invalid option for objective question. Must be A, B, C, or D.',
              status: 400,
            };
          }
          cleanOption = upperOpt as 'A' | 'B' | 'C' | 'D';
        }
      } else if (actualType === 'numerical') {
        if (input.numericalValue !== undefined && input.numericalValue !== null && input.numericalValue !== '') {
          const rawVal = String(input.numericalValue).trim();
          const parsed = Number(rawVal);
          if (isNaN(parsed) || !isFinite(parsed)) {
            return {
              success: false,
              error: 'Invalid numerical response. Must be a valid integer or decimal number.',
              status: 400,
            };
          }
          cleanNumerical = rawVal;
        }
      }

      // 6. Setup responses container & check for stale out-of-order updates
      attempt.responses = attempt.responses || {};
      const key = String(questionIdNum);
      const existing = attempt.responses[key];

      if (
        input.clientVersion !== undefined &&
        existing &&
        existing.version > input.clientVersion
      ) {
        // Stale update: a newer response is already recorded on server. Preserve newer response.
        return {
          success: true,
          response: existing,
          attempt,
          status: 200,
        };
      }

      const nextVersion = (existing?.version || 0) + 1;
      const nowIso = new Date().toISOString();
      const hasAnswer = cleanOption !== null || cleanNumerical !== null;
      const firstAnsweredAt = existing?.firstAnsweredAt || (hasAnswer ? nowIso : undefined);

      const isMarked =
        input.isMarkedForReview !== undefined
          ? Boolean(input.isMarkedForReview)
          : Boolean(existing?.isMarkedForReview);

      const responseRecord: StudentQuestionResponse = {
        questionId: questionIdNum,
        questionType: actualType,
        selectedOption: cleanOption,
        numericalValue: cleanNumerical,
        isMarkedForReview: isMarked,
        version: nextVersion,
        firstAnsweredAt,
        updatedAt: nowIso,
      };

      attempt.responses[key] = responseRecord;

      // Track visited
      attempt.visitedQuestionIds = attempt.visitedQuestionIds || [];
      if (!attempt.visitedQuestionIds.includes(questionIdNum)) {
        attempt.visitedQuestionIds.push(questionIdNum);
      }

      attempt.updatedAt = nowIso;
      all[attemptIndex] = attempt;

      // 7. Atomic Write to Disk
      writeTestAttemptsToDb(all);

      return {
        success: true,
        response: responseRecord,
        attempt,
        status: 200,
      };
    } catch (err: any) {
      return {
        success: false,
        error: err?.message || 'Failed to save student answer.',
        status: 500,
      };
    } finally {
      if (releaseLock) await releaseLock();
    }
  });
}

/** Phase 3.14: a session that sent no heartbeat for this long is considered gone. */
export const EXAM_SESSION_STALE_MS = 45_000;

/**
 * Answer/submit guard: a client that identifies its exam session may write only if it is the
 * active session, or no other session is live. Legacy clients (no session id) are not blocked.
 */
export function examSessionGuard(
  attempt: TestAttemptRecord,
  sessionId: string | null | undefined,
  nowMs = Date.now()
): { ok: true } | { ok: false; status: number; code: string; error: string } {
  if (!sessionId) return { ok: true };
  const s = attempt.examSession;
  if (!s || s.sessionId === sessionId) return { ok: true };
  if ((s.supersededSessionIds || []).includes(sessionId)) {
    return { ok: false, status: 409, code: 'SESSION_SUPERSEDED', error: 'This exam was opened in another tab or device.' };
  }
  if (nowMs - new Date(s.lastHeartbeatAt).getTime() < EXAM_SESSION_STALE_MS) {
    return { ok: false, status: 409, code: 'SESSION_CONFLICT', error: 'This exam is already open in another tab or device.' };
  }
  return { ok: true };
}

/**
 * Run `fn` with the attempt store locked (in-process mutex + cross-process file lock). `fn` receives
 * the freshest attempts array and returns { result, write } — the store is rewritten only when
 * `write` is true (Phase 3.14: heartbeats avoid unnecessary writes).
 */
export async function withAttemptStoreLock<T>(
  fn: (all: TestAttemptRecord[]) => Promise<{ result: T; write: boolean }> | { result: T; write: boolean }
): Promise<T> {
  return attemptMutex.run(async () => {
    let releaseLock: (() => Promise<void>) | null = null;
    try {
      releaseLock = await acquireAttemptFileLock();
      const all = readTestAttemptsFromDb();
      const { result, write } = await fn(all);
      if (write) writeTestAttemptsToDb(all);
      return result;
    } finally {
      if (releaseLock) await releaseLock();
    }
  });
}

export async function markQuestionVisited(
  attemptId: string,
  studentId: number,
  questionId: number
): Promise<void> {
  return attemptMutex.run(async () => {
    let releaseLock: (() => Promise<void>) | null = null;
    try {
      releaseLock = await acquireAttemptFileLock();
      const all = readTestAttemptsFromDb();
      const attempt = all.find((a) => a.id === attemptId);
      if (!attempt || attempt.studentId !== studentId) return;

      attempt.visitedQuestionIds = attempt.visitedQuestionIds || [];
      if (!attempt.visitedQuestionIds.includes(questionId)) {
        attempt.visitedQuestionIds.push(questionId);
        attempt.updatedAt = new Date().toISOString();
        writeTestAttemptsToDb(all);
      }
    } catch (e) {
    } finally {
      if (releaseLock) await releaseLock();
    }
  });
}

export interface SubmitAttemptInput {
  attemptId: string;
  studentId: number;
  submissionReason?: 'MANUAL' | 'TIMEOUT';
  /** Phase 3.14: exam session issuing a MANUAL submit. */
  sessionId?: string | null;
}

export async function submitTestAttempt(
  input: SubmitAttemptInput
): Promise<{
  success: boolean;
  result?: AttemptEvaluationResult;
  isExisting?: boolean;
  error?: string;
  status: number;
}> {
  return attemptMutex.run(async () => {
    let releaseLock: (() => Promise<void>) | null = null;
    try {
      releaseLock = await acquireAttemptFileLock();

      const all = readTestAttemptsFromDb();
      const attemptIndex = all.findIndex((a) => a.id === input.attemptId);
      if (attemptIndex === -1) {
        return { success: false, error: 'Test attempt not found.', status: 404 };
      }

      const attempt = all[attemptIndex];

      // 1. Strict Ownership Enforcement
      if (attempt.studentId !== input.studentId) {
        return {
          success: false,
          error: 'Access forbidden: this test attempt belongs to another student.',
          status: 403,
        };
      }

      // 2. Idempotency Check: If already completed, return existing result without re-evaluating
      if (attempt.status === 'COMPLETED' && attempt.result) {
        return {
          success: true,
          result: attempt.result,
          isExisting: true,
          status: 200,
        };
      }

      // 2b. Phase 3.14: a superseded / conflicting tab cannot submit (timeouts are never blocked)
      // (a client cannot bypass this by claiming TIMEOUT: only a real server-side expiry skips it)
      if (Date.now() < new Date(attempt.expiresAt).getTime()) {
        const sg = examSessionGuard(attempt, input.sessionId);
        if (!sg.ok) return { success: false, error: sg.error, status: sg.status };
      }

      // 3. Authoritative Expiry Check & Effective Submission Reason
      const nowMs = Date.now();
      const expiryMs = new Date(attempt.expiresAt).getTime();
      const isExpired = nowMs >= expiryMs;
      const effectiveReason: 'MANUAL' | 'TIMEOUT' = isExpired
        ? 'TIMEOUT'
        : input.submissionReason || 'MANUAL';

      // 3b. Test engine v2 (sections / bonus / universal marking): scored only from the attempt's
      // frozen snapshot by lib/testseries/engine.ts. Legacy attempts continue below, unchanged.
      if (isV2(attempt)) {
        if (effectiveReason === 'MANUAL') {
          const block = v2SubmitBlock(attempt, nowMs);
          if (block) return { success: false, error: block.error, status: block.status };
        }
        const v2Result = finalizeV2(attempt, effectiveReason, nowMs) as any;
        const doneIso = new Date(nowMs).toISOString();
        attempt.status = 'COMPLETED';
        attempt.submittedAt = doneIso;
        attempt.submissionReason = effectiveReason;
        attempt.result = v2Result;
        attempt.updatedAt = doneIso;
        all[attemptIndex] = attempt;
        writeTestAttemptsToDb(all);
        return { success: true, result: v2Result, isExisting: false, status: 200 };
      }

      // 4. Retrieve Questions for Paper (Strictly prefer immutable attempt snapshot)
      let paperQuestions: QuestionRecord[] = [];
      if (attempt.questionSnapshots && Object.keys(attempt.questionSnapshots).length > 0) {
        paperQuestions = Object.values(attempt.questionSnapshots).map((s) => ({
          id: s.id,
          questionType: s.questionType,
          subjectId: s.subjectId,
          chapterId: s.chapterId,
          questionContent: s.questionContent,
          optionA: s.optionA,
          optionB: s.optionB,
          optionC: s.optionC,
          optionD: s.optionD,
          correctOption: s.correctOption as any,
          rangeFrom: s.rangeFrom,
          rangeTo: s.rangeTo,
          tolerance: s.tolerance,
          explanation: s.explanation,
          difficulty: s.difficulty as any,
          orderNumber: s.orderNumber,
          isActive: true,
          createdAt: attempt.createdAt,
          updatedAt: attempt.createdAt,
        }));
      } else {
        // Fallback for legacy attempts created prior to snapshotting: resolve against attempt's paper version
        const targetVersion = attempt.paperVersion || 1;
        const versionConfig = getTestPaperVersion(attempt.paperId, targetVersion);

        if (versionConfig?.questionSnapshots && Object.keys(versionConfig.questionSnapshots).length > 0) {
          paperQuestions = Object.values(versionConfig.questionSnapshots).map((s: any) => ({
            id: s.id,
            questionType: s.questionType,
            subjectId: s.subjectId,
            chapterId: s.chapterId,
            questionContent: s.questionContent,
            optionA: s.optionA,
            optionB: s.optionB,
            optionC: s.optionC,
            optionD: s.optionD,
            correctOption: s.correctOption as any,
            rangeFrom: s.rangeFrom,
            rangeTo: s.rangeTo,
            tolerance: s.tolerance,
            explanation: s.explanation,
            difficulty: s.difficulty as any,
            orderNumber: s.orderNumber,
            isActive: true,
            createdAt: attempt.createdAt,
            updatedAt: attempt.createdAt,
          }));
        } else {
          const versionQuestionIds = versionConfig?.questionIds || [];
          if (versionQuestionIds.length > 0) {
            paperQuestions = versionQuestionIds
              .map((id) => getQuestionById(id))
              .filter(Boolean) as QuestionRecord[];
          } else {
            // If version has no question IDs, check responses on attempt
            const respIds = Object.keys(attempt.responses || {})
              .map(Number)
              .filter((n) => !isNaN(n) && n > 0);
            if (respIds.length > 0) {
              paperQuestions = respIds.map((id) => getQuestionById(id)).filter(Boolean) as QuestionRecord[];
            }
          }
        }
      }

      // 5. Run Server-Side Authoritative Evaluation Engine
      const evaluationResult = evaluateTestAttempt(
        attempt,
        paperQuestions,
        effectiveReason
      );

      // 6. Finalize Attempt Record
      const nowIso = new Date().toISOString();
      attempt.status = 'COMPLETED';
      attempt.submittedAt = nowIso;
      attempt.submissionReason = effectiveReason;
      attempt.result = evaluationResult;
      attempt.updatedAt = nowIso;

      all[attemptIndex] = attempt;

      // 7. Atomic Write to Disk
      writeTestAttemptsToDb(all);

      return {
        success: true,
        result: evaluationResult,
        isExisting: false,
        status: 200,
      };
    } catch (err: any) {
      return {
        success: false,
        error: err?.message || 'Failed to submit and evaluate test attempt.',
        status: 500,
      };
    } finally {
      if (releaseLock) await releaseLock();
    }
  });
}
