// ==============================================================================
// 10Q CHALLENGE — PURE CART STATE TRANSITIONS
// Used by CartContext through functional state updates (setItems(prev => ...)), so every
// transition is computed from the LATEST committed state, never from a value captured
// in a render closure. Kept free of React so it can be unit-tested in Node.
// ==============================================================================

export interface CartLine {
  courseId: number | string; // course id, or "TS:<paperId>" for a test series
  courseTitle: string;
  courseSlug: string;
  thumbnailUrl?: string;
  price: number;
  originalPrice: number;
  examTag: string;
  category?: string;
}

/** Adds a course unless it is already in the cart (dedupe by courseId). */
export function addCartLine<T extends CartLine>(prev: readonly T[], item: T): T[] {
  return prev.some((i) => i.courseId === item.courseId) ? (prev as T[]) : [...prev, item];
}

/**
 * Checkout handles exactly one course: the cart becomes [item], whatever it held before
 * (empty, the same course, or a different course). Idempotent, so repeated calls cannot
 * create duplicates; the line always carries the latest course data and price.
 */
export function singleCourseCart<T extends CartLine>(_prev: readonly T[], item: T): T[] {
  return [{ ...item }];
}
