// ==============================================================================
// 10Q CHALLENGE — ADMIN ROLES & PERMISSIONS (single source of truth)
//
// Every administrator keeps users.role = 'ADMIN' (so all existing admin gates keep
// working); the sub-role lives in users.adminRole. requireAdmin() enforces this matrix
// on the SERVER for every admin API: module name (passed by each route) + HTTP method
// -> read | create | update | delete. Client-side navigation only mirrors it.
// ==============================================================================

export const ADMIN_ROLES = ['SUPER_ADMIN', 'ACADEMIC_MANAGER', 'CONTENT_MANAGER', 'STUDENT_SUPPORT', 'FINANCE_MANAGER'] as const;
export type AdminRole = (typeof ADMIN_ROLES)[number];

export const ADMIN_ROLE_LABELS: Record<AdminRole, string> = {
  SUPER_ADMIN: 'Super Admin',
  ACADEMIC_MANAGER: 'Academic Manager',
  CONTENT_MANAGER: 'Content Manager',
  STUDENT_SUPPORT: 'Student Support',
  FINANCE_MANAGER: 'Finance Manager',
};

export const ADMIN_ROLE_DESCRIPTIONS: Record<AdminRole, string> = {
  SUPER_ADMIN: 'Full access, including administrator accounts, platform settings and audit logs.',
  ACADEMIC_MANAGER: 'Exams, courses, the academic hierarchy, question bank, test series and course content.',
  CONTENT_MANAGER: 'Blog, SEO, notifications and website content.',
  STUDENT_SUPPORT: 'Student records, enrolments (read), doubts, enquiries and attempted tests.',
  FINANCE_MANAGER: 'Orders, payments, refunds, settlements, invoices and coupons.',
};

export type PermissionAction = 'read' | 'create' | 'update' | 'delete';

/** Module names exactly as passed by admin API routes to requireAdmin(). */
export const ADMIN_MODULES = [
  'OVERVIEW', 'REPORTS', 'EXAMS', 'COURSES', 'SUBJECTS', 'CHAPTERS', 'TOPICS', 'QUESTIONS', 'TEST_SERIES',
  'TEST_ATTEMPTS', 'VIDEOS', 'DOCUMENTS', 'UPLOADS', 'STUDENTS', 'ENROLLMENTS', 'DOUBTS', 'ENQUIRIES',
  'NOTIFICATIONS', 'BLOGS', 'SEO', 'COUPONS', 'ORDERS', 'INVOICES', 'SETTINGS', 'ROLES', 'AUDIT_LOGS',
  'RECYCLE_BIN',
] as const;
export type AdminModule = (typeof ADMIN_MODULES)[number];

const R: PermissionAction[] = ['read'];
const RU: PermissionAction[] = ['read', 'update'];
const RCU: PermissionAction[] = ['read', 'create', 'update'];
const CRUD: PermissionAction[] = ['read', 'create', 'update', 'delete'];

/** Least-privilege matrix. SUPER_ADMIN is handled separately (all modules, all actions). */
const MATRIX: Record<Exclude<AdminRole, 'SUPER_ADMIN'>, Partial<Record<AdminModule, PermissionAction[]>>> = {
  ACADEMIC_MANAGER: {
    OVERVIEW: R, REPORTS: R, EXAMS: CRUD, COURSES: CRUD, SUBJECTS: CRUD, CHAPTERS: CRUD, TOPICS: CRUD,
    QUESTIONS: CRUD, TEST_SERIES: CRUD, TEST_ATTEMPTS: R, VIDEOS: CRUD, DOCUMENTS: CRUD, UPLOADS: RCU,
    STUDENTS: R, ENROLLMENTS: R, DOUBTS: RCU, NOTIFICATIONS: RCU,
    // Recycle bin holds academic records only; restore (create) is re-checked against each record's own module.
    RECYCLE_BIN: ['read', 'create'],
  },
  CONTENT_MANAGER: {
    OVERVIEW: R, REPORTS: R, BLOGS: CRUD, SEO: RCU, NOTIFICATIONS: CRUD, UPLOADS: RCU, ENQUIRIES: R,
    COURSES: R, EXAMS: R,
  },
  STUDENT_SUPPORT: {
    OVERVIEW: R, REPORTS: R, STUDENTS: RU, ENROLLMENTS: R, DOUBTS: RCU, ENQUIRIES: RU, TEST_ATTEMPTS: R,
    ORDERS: R, INVOICES: R, NOTIFICATIONS: RCU, COURSES: R, EXAMS: R,
  },
  FINANCE_MANAGER: {
    OVERVIEW: R, REPORTS: R, ORDERS: RCU, INVOICES: RCU, COUPONS: CRUD, STUDENTS: R, ENROLLMENTS: R, COURSES: R,
  },
};

export function isAdminRole(v: unknown): v is AdminRole {
  return typeof v === 'string' && (ADMIN_ROLES as readonly string[]).includes(v);
}

export function actionForMethod(method: string | undefined): PermissionAction {
  switch ((method || 'GET').toUpperCase()) {
    case 'GET':
    case 'HEAD':
    case 'OPTIONS':
      return 'read';
    case 'POST':
      return 'create';
    case 'PUT':
    case 'PATCH':
      return 'update';
    case 'DELETE':
      return 'delete';
    default:
      return 'delete'; // unknown verbs need the strongest permission
  }
}

/**
 * Fail-closed permission check. Unknown roles or modules are denied (except SUPER_ADMIN,
 * who has full access). ROLES, SETTINGS and AUDIT_LOGS are Super Admin only.
 */
export function hasPermission(role: unknown, module: string, action: PermissionAction): boolean {
  if (!isAdminRole(role)) return false;
  if (role === 'SUPER_ADMIN') return true;
  const allowed = MATRIX[role][module as AdminModule];
  return Array.isArray(allowed) && allowed.includes(action);
}

/** { MODULE: ['read', ...] } for the given role — used by the admin UI to show/hide navigation. */
export function permissionsForRole(role: unknown): Record<string, PermissionAction[]> {
  if (!isAdminRole(role)) return {};
  if (role === 'SUPER_ADMIN') return Object.fromEntries(ADMIN_MODULES.map((m) => [m, [...CRUD]]));
  return Object.fromEntries(Object.entries(MATRIX[role]).map(([m, a]) => [m, [...(a as PermissionAction[])]]));
}

/** Maps an admin page path (/admin/<segment>) to the module it needs read access to. */
export const ADMIN_PAGE_MODULES: Record<string, AdminModule> = {
  dashboard: 'OVERVIEW', reports: 'REPORTS', analytics: 'TEST_ATTEMPTS', exams: 'EXAMS', courses: 'COURSES', subjects: 'SUBJECTS',
  chapters: 'CHAPTERS', topics: 'TOPICS', questions: 'QUESTIONS', 'test-series': 'TEST_SERIES',
  'attempted-tests': 'TEST_ATTEMPTS', videos: 'VIDEOS', documents: 'DOCUMENTS', students: 'STUDENTS',
  enrollments: 'ENROLLMENTS', doubts: 'DOUBTS', enquiries: 'ENQUIRIES', notifications: 'NOTIFICATIONS',
  blogs: 'BLOGS', seo: 'SEO', coupons: 'COUPONS', orders: 'ORDERS', payments: 'ORDERS', refunds: 'ORDERS',
  settlements: 'ORDERS', invoices: 'INVOICES', settings: 'SETTINGS', roles: 'ROLES', 'audit-logs': 'AUDIT_LOGS',
  assignments: 'COURSES',
  // Mentorship programs are academic products (Academic Manager).
  mentorship: 'COURSES',
  'pdf-library': 'DOCUMENTS',
  // Homepage ticker + video testimonials are website content (Content Manager via the SEO module).
  homepage: 'SEO',
  // Shared pages; each section/record is additionally gated by its own module permission.
  'recycle-bin': 'RECYCLE_BIN', 'data-transfer': 'OVERVIEW',
};
