// Raw record loaders used by withAudit to capture before/after values (no computed fields).
import { readCoursesFromDb } from '@/lib/db/courses';
import { readExamsFromDb } from '@/lib/db/exams';
import { readSubjectsFromDb, readCourseSubjectsFromDb } from '@/lib/db/subjects';
import { readChaptersFromDb } from '@/lib/db/chapters';
import { readTopicsFromDb } from '@/lib/db/topics';
import { readQuestionsFromDb } from '@/lib/db/questions';
import { readTestSeriesFromDb } from '@/lib/db/test-series';
import { readVideosFromDb } from '@/lib/db/videos';
import { readDocumentsFromDb } from '@/lib/db/documents';
import { getBlogById } from '@/lib/db/blogs';
import { readPlatformSettings } from '@/lib/db/settings';

const byId = <T extends { id?: unknown }>(rows: T[], id: string): T | null => rows.find((r) => String(r.id) === String(id)) || null;

export const auditLoaders = {
  course: (id: string) => byId(readCoursesFromDb() as any[], id),
  courseSubjects: (id: string) => ({
    courseId: Number(id),
    subjectIds: readCourseSubjectsFromDb().filter((l: any) => String(l.courseId) === String(id)).map((l: any) => Number(l.subjectId)).sort((a, b) => a - b),
  }),
  exam: (id: string) => byId(readExamsFromDb() as any[], id),
  subject: (id: string) => byId(readSubjectsFromDb() as any[], id),
  chapter: (id: string) => byId(readChaptersFromDb() as any[], id),
  topic: (id: string) => byId(readTopicsFromDb() as any[], id),
  question: (id: string) => byId(readQuestionsFromDb() as any[], id),
  testSeries: (id: string) => byId(readTestSeriesFromDb() as any[], id),
  video: (id: string) => byId(readVideosFromDb() as any[], id),
  document: (id: string) => byId(readDocumentsFromDb() as any[], id),
  blog: (id: string) => getBlogById(Number(id)),
  settings: () => readPlatformSettings(),
};
