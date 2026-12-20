// ==============================================================================
// 10Q CHALLENGE — score DISPLAY helpers (Test Series engine v2 bonus questions).
//
// The stored result keeps the main-section maximum (result.maximumMarks) and the bonus maximum
// (result.v2.bonusMaxMarks) separately, and finalScore already includes any bonus marks earned. A
// student could therefore see "414 / 390". For display only, the maximum shown next to a score is
// main + bonus. Nothing here changes how a score is calculated or what is stored.
// Pure and client-safe (no server imports).
// ==============================================================================

const r2 = (n: number) => Math.round(n * 100) / 100;
const nonNeg = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; };

/** Maximum to show next to a score: main maximum plus the bonus maximum (0 when there is no bonus). */
export function displayMaxMarks(mainMax: unknown, bonusMax: unknown): number {
  return r2(nonNeg(mainMax) + nonNeg(bonusMax));
}

/** Display maximum of a stored attempt result (legacy v1 results have no bonus: unchanged). */
export function resultDisplayMax(result: { maximumMarks?: unknown; v2?: { bonusMaxMarks?: unknown } | null } | null | undefined): number {
  return displayMaxMarks(result?.maximumMarks, result?.v2?.bonusMaxMarks);
}

/** Bonus maximum of a stored attempt result, or 0. */
export function resultBonusMax(result: { v2?: { bonusMaxMarks?: unknown } | null } | null | undefined): number {
  return r2(nonNeg(result?.v2?.bonusMaxMarks));
}
