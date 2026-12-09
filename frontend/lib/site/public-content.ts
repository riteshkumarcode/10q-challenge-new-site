// ==============================================================================
// 10Q CHALLENGE — public projection of catalogue / academic content (Phase G security fix)
//
// The content stores (courses, exams, subjects, chapters, topics, …) carry administrator audit
// metadata: every admin create/edit writes `createdBy` / `updatedBy` as "<Full Name> (<email>)".
// Public and student-facing API routes used to return those stored records unchanged, publishing
// administrator e-mail addresses and internal test identities to anonymous callers.
//
// toPublicContent() returns a deep copy with every administrator-identity key removed, at any
// depth (nested curricula, an exam's course list, …). Everything else — ids, slugs, titles, prices,
// flags, timestamps — is kept, so response structures are unchanged apart from the removed keys.
// The filter is by KEY, not by value, so a future admin edit cannot reintroduce the exposure.
// Stored content is never modified; admin APIs (requireAdmin) keep returning the full records.
//
// Every public/student route that returns records read from these stores must pass them through
// toPublicContent() (enforced by scripts/test-public-content-identity-phaseG.js).
// ==============================================================================

/**
 * Keys that identify an administrator / operator. Matched on the key name only:
 *  - any camelCase key ending in "By"            createdBy, updatedBy, archivedBy, deletedBy, …
 *  - "<x>By" followed by Email/Id/Name/User(Id)   createdByEmail, updatedById, …
 *  - admin/operator/editor identity keys          adminEmail, operatorId, lastEditor, …
 */
const ADMIN_IDENTITY_KEY = /(?:[a-z]By(?:Email|Id|Name|User|UserId)?$)|(?:^(?:admin|operator|editor|lastEditor)(?:Email|Id|Name|User|UserId)?$)/;

export function isAdminIdentityKey(key: string): boolean {
  return ADMIN_IDENTITY_KEY.test(key);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Deep copy of `value` without administrator-identity keys. Never mutates its input. */
export function toPublicContent<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => toPublicContent(v)) as unknown as T;
  if (!isPlainObject(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) {
    if (isAdminIdentityKey(key)) continue;
    out[key] = toPublicContent(v);
  }
  return out as T;
}
