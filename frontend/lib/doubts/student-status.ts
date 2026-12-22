import type { DoubtStatus } from './types';

/**
 * Student-facing doubt status labels. The stored workflow states stay unchanged; students see four
 * plain stages: Submitted -> Under Review -> Answered -> Closed (a reopened doubt is "Submitted" again).
 */
export const STUDENT_DOUBT_STAGE: Record<DoubtStatus, 'Submitted' | 'Under Review' | 'Answered' | 'Closed'> = {
  OPEN: 'Submitted',
  REOPENED: 'Submitted',
  ASSIGNED: 'Under Review',
  IN_PROGRESS: 'Under Review',
  ANSWERED: 'Answered',
  RESOLVED: 'Closed',
};

export function studentDoubtLabel(status: string): string {
  return (STUDENT_DOUBT_STAGE as Record<string, string>)[status] || status;
}
