// ==============================================================================
// 10Q CHALLENGE — student registration field rules, shared by the registration form and
// POST /api/auth/register so the browser and the server apply the same checks.
//
// Target exam values are the five already stored on student accounts and accepted by the profile
// API; only the year shown next to them changes with the exam cycle.
// ==============================================================================

/** The exam cycle the platform currently prepares students for (shown in the registration form). */
export const EXAM_CYCLE_YEAR = 2027;

export const TARGET_EXAMS = [
  { value: 'BITSAT', label: 'BITSAT' },
  { value: 'JEE', label: 'JEE (Main & Advanced)' },
  { value: 'Comedk', label: 'COMEDK' },
  { value: 'Manipal (MET)', label: 'Manipal MET' },
  { value: 'VITEEE', label: 'VITEEE' },
] as const;

export const DEFAULT_TARGET_EXAM = 'BITSAT';

/** Canonical stored value for a target exam (case-insensitive), or null when it is not offered. */
export function normalizeTargetExam(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const key = raw.trim().toLowerCase();
  const match = TARGET_EXAMS.find((e) => e.value.toLowerCase() === key);
  return match ? match.value : null;
}

export const MOBILE_ERROR = 'Enter a valid mobile number, for example 98765 43210 or +91 98765 43210.';

/**
 * Validates a mobile number and returns it in a compact form ("9876543210" or "+919876543210").
 * Accepted: an Indian 10-digit mobile (starting 6-9), optionally written with +91 / 91 / 0 in front,
 * or an international number written with "+" and its country code (10-15 digits in all).
 * Spaces and dashes between digits are allowed. The compact form also passes the student profile
 * API's own pattern, so the number stays editable from the profile page.
 */
export function checkMobileNumber(raw: unknown): { valid: true; value: string } | { valid: false; reason: string } {
  if (typeof raw !== 'string') return { valid: false, reason: MOBILE_ERROR };
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 24 || !/^\+?[0-9](?:[0-9\s-]*[0-9])?$/.test(trimmed)) {
    return { valid: false, reason: MOBILE_ERROR };
  }
  const plus = trimmed.startsWith('+');
  const digits = trimmed.replace(/\D/g, '');
  const indian = (national: string) => /^[6-9][0-9]{9}$/.test(national);
  if (plus) {
    if (digits.startsWith('91')) return indian(digits.slice(2)) ? { valid: true, value: `+${digits}` } : { valid: false, reason: MOBILE_ERROR };
    return digits.length >= 10 && digits.length <= 15 ? { valid: true, value: `+${digits}` } : { valid: false, reason: MOBILE_ERROR };
  }
  if (digits.length === 10 && indian(digits)) return { valid: true, value: digits };
  if (digits.length === 11 && digits.startsWith('0') && indian(digits.slice(1))) return { valid: true, value: digits.slice(1) };
  if (digits.length === 12 && digits.startsWith('91') && indian(digits.slice(2))) return { valid: true, value: `+${digits}` };
  return { valid: false, reason: MOBILE_ERROR };
}

export const NAME_MIN = 2;
export const NAME_MAX = 100;

/** Password guidance shown while typing; mirrors validatePasswordStrength() in lib/auth/password.ts. */
export function passwordChecks(password: string) {
  return {
    length: password.length >= 8 && password.length <= 128,
    letter: /[A-Za-z]/.test(password),
    number: /[0-9]/.test(password),
  };
}
