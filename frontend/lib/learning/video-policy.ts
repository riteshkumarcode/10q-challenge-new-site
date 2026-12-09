// ==============================================================================
// 10Q CHALLENGE — Phase 3.18: configurable, server-verified video completion policy
//
// Watched time is the UNIQUE playback coverage the server has observed, credited only for natural
// forward playback:
//   * the client reports its player position (seconds) every few seconds;
//   * a forward move of d seconds is credited only when d <= real elapsed time since the previous
//     report + tolerance (normal playback). A larger jump is a SEEK: no credit, position resynced;
//   * a backward move (replay / seek back) earns nothing new: coverage is a set of merged intervals,
//     so re-watching the same part is never counted twice;
//   * pausing does not move the position, so it earns nothing;
//   * a gap longer than MAX_GAP_SECONDS since the previous report (network interruption, closed tab)
//     earns nothing and resynchronises;
//   * coverage is clipped to the CURRENT Video Master duration at evaluation time, so a duration
//     change re-evaluates against the new length.
//
// Completion requires watched >= required, where
//   required = min(duration, MIN_SECONDS)                       [baseline, always enforced]
//   required = max(that, ceil(duration * MIN_FRACTION))         [fraction, when the fraction is active]
// (videos without a duration use MIN_SECONDS). Opening a video never completes it.
//
// Configuration (environment):
//   VIDEO_COMPLETION_MIN_SECONDS        default 30
//   VIDEO_COMPLETION_MIN_FRACTION       default 0.8
//   VIDEO_COMPLETION_FRACTION_ENFORCED  'true' | 'false'. Default: enforced outside production,
//                                       NOT enforced in production until the owner approves the 80%
//                                       rule (owner decision D8). The baseline is always enforced.
// Existing COMPLETED records are never changed (no retroactive evaluation).
// ==============================================================================

export const MAX_GAP_SECONDS = 60;
export const PLAYBACK_TOLERANCE_SECONDS = 3;

export interface VideoCompletionPolicy {
  minSeconds: number;
  minFraction: number;
  fractionEnforced: boolean;
  source: 'environment' | 'default';
}

function num(v: string | undefined, def: number, min: number, max: number): number {
  const n = Number(v);
  return v !== undefined && v !== '' && Number.isFinite(n) && n >= min && n <= max ? n : def;
}

export function videoCompletionPolicy(env: Record<string, string | undefined> = process.env): VideoCompletionPolicy {
  const explicit = env.VIDEO_COMPLETION_FRACTION_ENFORCED;
  const fractionEnforced = explicit === 'true' ? true : explicit === 'false' ? false : env.NODE_ENV !== 'production';
  const anySet = ['VIDEO_COMPLETION_MIN_SECONDS', 'VIDEO_COMPLETION_MIN_FRACTION', 'VIDEO_COMPLETION_FRACTION_ENFORCED'].some((k) => env[k] !== undefined && env[k] !== '');
  return {
    minSeconds: num(env.VIDEO_COMPLETION_MIN_SECONDS, 30, 1, 3600),
    minFraction: num(env.VIDEO_COMPLETION_MIN_FRACTION, 0.8, 0.05, 1),
    fractionEnforced,
    source: anySet ? 'environment' : 'default',
  };
}

export function requiredSeconds(durationSeconds: number, policy: VideoCompletionPolicy = videoCompletionPolicy()): number {
  const d = Number.isFinite(durationSeconds) && durationSeconds > 0 ? durationSeconds : 0;
  const base = d > 0 ? Math.min(d, policy.minSeconds) : policy.minSeconds;
  if (!policy.fractionEnforced || d <= 0) return Math.ceil(base);
  return Math.ceil(Math.max(base, d * policy.minFraction));
}

export type Interval = [number, number];

export function mergeIntervals(list: Interval[]): Interval[] {
  const s = list.filter(([a, b]) => b > a).map(([a, b]) => [a, b] as Interval).sort((x, y) => x[0] - y[0]);
  const out: Interval[] = [];
  for (const [a, b] of s) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

export function coveredSeconds(intervals: Interval[], durationSeconds?: number): number {
  const cap = durationSeconds && durationSeconds > 0 ? durationSeconds : Infinity;
  return Math.floor(mergeIntervals(intervals).reduce((t, [a, b]) => t + Math.max(0, Math.min(b, cap) - Math.max(0, Math.min(a, cap))), 0));
}

export interface WatchLedger {
  kind: 'WATCH_LEDGER';
  version: 1;
  intervals: Interval[];
  lastPosition: number | null;
  lastReportAt: string | null;
  reports: number;
  seeks: number;
  gaps: number;
}

export function emptyLedger(): WatchLedger {
  return { kind: 'WATCH_LEDGER', version: 1, intervals: [], lastPosition: null, lastReportAt: null, reports: 0, seeks: 0, gaps: 0 };
}

/**
 * Apply one position report to the ledger. Returns the new ledger and whether anything meaningful
 * changed (callers skip the database write when nothing did).
 */
export function applyPositionReport(ledger: WatchLedger, positionSeconds: number, nowMs: number): { ledger: WatchLedger; changed: boolean; credited: number; kind: 'START' | 'PLAY' | 'SEEK' | 'GAP' | 'BACKWARD' | 'PAUSED' } {
  const pos = Math.max(0, Number(positionSeconds) || 0);
  const next: WatchLedger = { ...ledger, intervals: ledger.intervals.map((i) => [i[0], i[1]] as Interval) };
  next.reports += 1;
  const nowIso = new Date(nowMs).toISOString();
  if (ledger.lastPosition === null || !ledger.lastReportAt) {
    next.lastPosition = pos; next.lastReportAt = nowIso;
    return { ledger: next, changed: true, credited: 0, kind: 'START' };
  }
  const wall = (nowMs - Date.parse(ledger.lastReportAt)) / 1000;
  const delta = pos - ledger.lastPosition;
  if (wall > MAX_GAP_SECONDS) {
    next.gaps += 1; next.lastPosition = pos; next.lastReportAt = nowIso;
    return { ledger: next, changed: true, credited: 0, kind: 'GAP' };
  }
  if (delta === 0) {
    // Paused (or a duplicate report): nothing to credit and nothing worth writing.
    return { ledger, changed: false, credited: 0, kind: 'PAUSED' };
  }
  if (delta < 0) {
    next.lastPosition = pos; next.lastReportAt = nowIso;
    return { ledger: next, changed: true, credited: 0, kind: 'BACKWARD' };
  }
  if (delta > Math.max(0, wall) + PLAYBACK_TOLERANCE_SECONDS) {
    next.seeks += 1; next.lastPosition = pos; next.lastReportAt = nowIso;
    return { ledger: next, changed: true, credited: 0, kind: 'SEEK' };
  }
  const before = coveredSeconds(next.intervals);
  next.intervals = mergeIntervals([...next.intervals, [ledger.lastPosition, pos]]);
  next.lastPosition = pos; next.lastReportAt = nowIso;
  return { ledger: next, changed: true, credited: coveredSeconds(next.intervals) - before, kind: 'PLAY' };
}

export function evaluateCompletion(ledger: WatchLedger | null, durationSeconds: number, policy: VideoCompletionPolicy = videoCompletionPolicy()) {
  const required = requiredSeconds(durationSeconds, policy);
  const watched = ledger ? coveredSeconds(ledger.intervals, durationSeconds > 0 ? durationSeconds : undefined) : 0;
  return { eligible: watched >= required, watchedSeconds: watched, requiredSeconds: required, secondsRemaining: Math.max(0, required - watched), policy };
}
