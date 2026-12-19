import fs from 'fs';
import { readAssignments } from '../library/assignment-store';
import path from 'path';
import { AcademicHierarchyValidator } from '@/lib/learning/validation';
import { deletePrivatePdfFile, CANONICAL_PROTECTED_FIXTURES } from '@/lib/documents/storage';
import { storeFilePaths, mutableStoreRoot, readStoreArrayStrict } from '../storage/runtime-store';
import { assignmentsForDocument } from './pdf-assignments-store';

export interface DocumentRecord {
  id: number;
  title: string;
  description?: string;
  category?: string; // e.g. "Formula Sheet", "Study Notes", "DPP", "Mind Map", etc.
  courseId?: number;
  courseTitle?: string;
  subjectId?: number;
  subject: string;
  chapterId?: number;
  chapter: string;
  topicId?: number;
  topicName?: string;
  fileType: 'PDF' | 'DOC' | 'DOCX';
  fileUrl: string;
  storedFilename?: string;
  originalFilename?: string;
  fileSizeBytes?: string;
  pageCount?: number;
  isFreePreview?: boolean;
  allowDownload?: boolean;
  status: 'Published' | 'Draft' | 'Archived';
  displayOrder: number;
  createdAt: string;
  updatedAt: string;
  createdBy?: string;
  updatedBy?: string;
  /**
   * PDF Library upload (bulk upload in Video / Test Series Management): the PDF has no place in the
   * course → chapter tree and is reachable by students ONLY through its assignments (videos / test
   * series, lib/db/pdf-library.ts). Excluded from chapter study-material lists and course progress.
   * Cleared when an administrator gives the document a full course / subject / chapter placement.
   */
  libraryOnly?: boolean;
  /** SHA-256 of the stored file (duplicate-upload protection). */
  contentSha256?: string;
  /** Exact size of the stored file in bytes (fileSizeBytes is the display label). */
  sizeBytes?: number;
}

export const EDUCATIONAL_CATEGORIES = [
  'Study Notes',
  'Lecture Notes',
  'Chapter Notes',
  'Practice Worksheets',
  'Formula Sheet',
  'Mind Map',
  'DPP',
  'Previous Year Papers',
  'Sample Papers',
  'Answer Keys',
  'Solutions',
  'Reference Materials',
  'Assignments',
  'Revision Notes',
  'Handbook',
  'Other Resources',
];

export const CANONICAL_DEFAULT_DOCUMENTS: DocumentRecord[] = [
  {
    id: 1,
    title: 'Kinematics & Mechanics Formula Handbook',
    subject: 'Physics',
    chapter: 'Mechanics & Kinematics',
    category: 'Formula Sheet',
    courseId: 1,
    courseTitle: 'BITSAT 2026 Master Crash Course (Updated Batch)',
    subjectId: 1,
    chapterId: 1,
    fileType: 'PDF',
    fileUrl: '/documents/physics-mechanics-formula-sheet.pdf',
    storedFilename: 'physics-mechanics-formula-sheet.pdf',
    originalFilename: 'physics-mechanics-formula-sheet.pdf',
    fileSizeBytes: '2.4 MB',
    pageCount: 14,
    description: 'Comprehensive 1-pager summary cards and formula sheet curated for quick revision.',
    status: 'Published',
    displayOrder: 1,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    createdBy: 'System',
  },
  {
    id: 2,
    title: 'Atomic Structure & Periodic Table Mind Maps',
    subject: 'Chemistry',
    chapter: 'Physical Chemistry: Atomic Structure & Solutions',
    category: 'Mind Map',
    courseId: 1,
    courseTitle: 'BITSAT 2026 Master Crash Course (Updated Batch)',
    subjectId: 2,
    chapterId: 3,
    fileType: 'PDF',
    fileUrl: '/documents/chemistry-atomic-structure-mindmap.pdf',
    storedFilename: 'chemistry-atomic-structure-mindmap.pdf',
    originalFilename: 'chemistry-atomic-structure-mindmap.pdf',
    fileSizeBytes: '1.8 MB',
    pageCount: 8,
    description: 'High-speed visual memory maps for electronic configuration and quantum numbers.',
    status: 'Published',
    displayOrder: 2,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    createdBy: 'System',
  },
  {
    id: 3,
    title: 'Calculus Super Tricks & Standard Integrals DPP',
    subject: 'Mathematics',
    chapter: 'Calculus: Limits, Continuity & Derivatives',
    category: 'DPP',
    courseId: 1,
    courseTitle: 'BITSAT 2026 Master Crash Course (Updated Batch)',
    subjectId: 3,
    chapterId: 4,
    fileType: 'PDF',
    fileUrl: '/documents/math-calculus-super-tricks.pdf',
    storedFilename: 'math-calculus-super-tricks.pdf',
    originalFilename: 'math-calculus-super-tricks.pdf',
    fileSizeBytes: '3.1 MB',
    pageCount: 22,
    description: '45 curated BITSAT & JEE Main practice problems with full step-by-step solutions.',
    status: 'Published',
    displayOrder: 1,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    createdBy: 'System',
  },
];

class DocumentAsyncMutex {
  private queue: Promise<any> = Promise.resolve();
  async run<T>(task: () => Promise<T> | T): Promise<T> {
    const res = this.queue.then(async () => {
      return await task();
    });
    this.queue = res.catch(() => {});
    return res;
  }
}

export const documentMutex = new DocumentAsyncMutex();

// Phase 3.1E: DATA_STORE_DIR only (no application-folder fallback); legacy paths in development only.
function getDocDataPaths(): string[] {
  return storeFilePaths('documents.json', legacyGetDocDataPaths);
}

function legacyGetDocDataPaths(): string[] {
  const cwd = process.cwd();
  const persistentDir = process.env.DATA_STORE_DIR;
  const candidates = [
    ...(persistentDir ? [path.join(persistentDir, 'data', 'documents.json'), path.join(persistentDir, 'documents.json')] : []),
    path.join(cwd, 'data', 'documents.json'),
    path.join(cwd, 'frontend', 'data', 'documents.json'),
  ];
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
    const fallback = path.join(cwd, 'data', 'documents.json');
    const dir = path.dirname(fallback);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    validPaths.push(fallback);
  }
  return validPaths;
}

export function readDocumentsFromDb(): DocumentRecord[] {
  // Phase 3.1E: a persistent store is authoritative and is NEVER reset to built-in defaults:
  // missing -> empty, corrupted -> error (file left untouched), an emptied store stays empty.
  if (mutableStoreRoot('documents.json')) return readStoreArrayStrict<DocumentRecord>(getDocDataPaths());
  const paths = getDocDataPaths();
  for (const filePath of paths) {
    try {
      if (fs.existsSync(filePath)) {
        const raw = fs.readFileSync(filePath, 'utf-8');
        if (raw.trim()) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed) && parsed.length > 0) return parsed;
        }
      }
    } catch (err) {}
  }
  writeDocumentsToDb(CANONICAL_DEFAULT_DOCUMENTS);
  return CANONICAL_DEFAULT_DOCUMENTS;
}

export function writeDocumentsToDb(docs: DocumentRecord[]): void {
  const json = JSON.stringify(docs, null, 2);
  const paths = getDocDataPaths();
  let written = 0;
  let lastErr: unknown = null;
  for (const filePath of paths) {
    try {
      const dir = path.dirname(filePath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      // Atomic replace: an interrupted write never leaves a truncated store.
      const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
      fs.writeFileSync(tmpPath, json, 'utf-8');
      fs.renameSync(tmpPath, filePath);
      written++;
    } catch (err) {
      lastErr = err;
    }
  }
  // Never report success for a write that reached no store location.
  if (written === 0) throw new Error(`Could not save documents: ${(lastErr as any)?.message || 'write failed'}`);
}

/**
 * Validates document academic hierarchy against canonical data.
 */
export function validateDocumentHierarchy(params: {
  courseId: number;
  subjectId: number;
  chapterId: number;
  topicId?: number;
}): {
  valid: boolean;
  courseTitle: string;
  subjectName: string;
  chapterName: string;
  topicName?: string;
  error?: string;
} {
  const courses = AcademicHierarchyValidator.getCourses();
  const subjects = AcademicHierarchyValidator.getSubjects();
  const chapters = AcademicHierarchyValidator.getChapters();
  const topics = AcademicHierarchyValidator.getTopics();

  const course = courses.find((c) => Number(c.id) === Number(params.courseId));
  if (!course) {
    return {
      valid: false,
      courseTitle: '',
      subjectName: '',
      chapterName: '',
      error: `Course #${params.courseId} does not exist in Course Master.`,
    };
  }

  const subject = subjects.find((s) => Number(s.id) === Number(params.subjectId));
  if (!subject) {
    return {
      valid: false,
      courseTitle: course.title,
      subjectName: '',
      chapterName: '',
      error: `Subject #${params.subjectId} does not exist in Subject Master.`,
    };
  }

  const chapter = chapters.find((ch) => Number(ch.id) === Number(params.chapterId));
  if (!chapter) {
    return {
      valid: false,
      courseTitle: course.title,
      subjectName: subject.subjectName,
      chapterName: '',
      error: `Chapter #${params.chapterId} does not exist in Chapter Master.`,
    };
  }

  // Hierarchy containment verification
  if (Number(chapter.courseId) !== Number(params.courseId)) {
    return {
      valid: false,
      courseTitle: course.title,
      subjectName: subject.subjectName,
      chapterName: chapter.chapterName,
      error: `Hierarchy mismatch: Chapter "${chapter.chapterName}" belongs to Course #${chapter.courseId}, not Course #${params.courseId}.`,
    };
  }

  if (Number(chapter.subjectId) !== Number(params.subjectId)) {
    return {
      valid: false,
      courseTitle: course.title,
      subjectName: subject.subjectName,
      chapterName: chapter.chapterName,
      error: `Hierarchy mismatch: Chapter "${chapter.chapterName}" belongs to Subject #${chapter.subjectId}, not Subject #${params.subjectId}.`,
    };
  }

  let topicName: string | undefined = undefined;
  if (params.topicId && Number(params.topicId) > 0) {
    const topic = topics.find((t) => Number(t.id) === Number(params.topicId));
    if (!topic) {
      return {
        valid: false,
        courseTitle: course.title,
        subjectName: subject.subjectName,
        chapterName: chapter.chapterName,
        error: `Topic #${params.topicId} does not exist in Topic Master.`,
      };
    }
    if (Number(topic.chapterId) !== Number(params.chapterId)) {
      return {
        valid: false,
        courseTitle: course.title,
        subjectName: subject.subjectName,
        chapterName: chapter.chapterName,
        error: `Hierarchy mismatch: Topic "${topic.topicName}" belongs to Chapter #${topic.chapterId}, not Chapter #${params.chapterId}.`,
      };
    }
    topicName = topic.topicName;
  }

  return {
    valid: true,
    courseTitle: course.title,
    subjectName: subject.subjectName,
    chapterName: chapter.chapterName,
    topicName,
  };
}

export function getAdminDocuments(
  search?: string,
  subject?: string,
  courseId?: number,
  category?: string,
  status?: string
): DocumentRecord[] {
  let list = readDocumentsFromDb();
  if (courseId && Number(courseId) > 0) {
    list = list.filter((d) => Number(d.courseId) === Number(courseId));
  }
  if (subject && subject !== 'ALL') {
    list = list.filter((d) => d.subject.toLowerCase() === subject.toLowerCase());
  }
  if (category && category !== 'ALL') {
    list = list.filter((d) => (d.category || '').toLowerCase() === category.toLowerCase());
  }
  if (status && status !== 'ALL') {
    list = list.filter((d) => (d.status || '').toLowerCase() === status.toLowerCase());
  }
  if (search && search.trim()) {
    const q = search.toLowerCase().trim();
    list = list.filter(
      (d) =>
        d.title.toLowerCase().includes(q) ||
        d.chapter.toLowerCase().includes(q) ||
        d.subject.toLowerCase().includes(q) ||
        (d.courseTitle && d.courseTitle.toLowerCase().includes(q)) ||
        (d.category && d.category.toLowerCase().includes(q)) ||
        (d.description && d.description.toLowerCase().includes(q))
    );
  }
  return list.sort((a, b) => (a.displayOrder || 99) - (b.displayOrder || 99) || String(a.title || '').localeCompare(String(b.title || ''), 'en', { sensitivity: 'base' }) || Number(a.id) - Number(b.id));
}

export function getDocumentById(id: number): DocumentRecord | null {
  const all = readDocumentsFromDb();
  return all.find((d) => Number(d.id) === Number(id)) || null;
}

export async function createDocument(
  data: Partial<DocumentRecord>,
  user = 'Administrator'
): Promise<{ success: boolean; document?: DocumentRecord; error?: string }> {
  return documentMutex.run(async () => {
    if (!data.title?.trim()) return { success: false, error: 'Document title is required.' };
    if (!data.fileUrl?.trim()) return { success: false, error: 'File URL or PDF payload is required.' };

    // Academic hierarchy validation if courseId & chapterId provided
    let verifiedCourseTitle = data.courseTitle || 'General';
    let verifiedSubjectName = data.subject || 'General';
    let verifiedChapterName = data.chapter || 'General';
    let verifiedTopicName = data.topicName;

    if (data.courseId && data.subjectId && data.chapterId) {
      const hierarchy = validateDocumentHierarchy({
        courseId: Number(data.courseId),
        subjectId: Number(data.subjectId),
        chapterId: Number(data.chapterId),
        topicId: data.topicId ? Number(data.topicId) : undefined,
      });

      if (!hierarchy.valid) {
        return { success: false, error: hierarchy.error };
      }

      verifiedCourseTitle = hierarchy.courseTitle;
      verifiedSubjectName = hierarchy.subjectName;
      verifiedChapterName = hierarchy.chapterName;
      verifiedTopicName = hierarchy.topicName;
    }

    const all = readDocumentsFromDb();
    const newId = all.length > 0 ? Math.max(...all.map((d) => Number(d.id) || 0)) + 1 : 1;
    const now = new Date().toISOString();

    const storedFilename = data.storedFilename || path.basename(data.fileUrl.trim());

    const newDoc: DocumentRecord = {
      id: newId,
      title: data.title.trim(),
      description: data.description?.trim() || '',
      category: data.category?.trim() || 'Revision Notes',
      courseId: data.courseId ? Number(data.courseId) : undefined,
      courseTitle: verifiedCourseTitle,
      subjectId: data.subjectId ? Number(data.subjectId) : undefined,
      subject: verifiedSubjectName,
      chapterId: data.chapterId ? Number(data.chapterId) : undefined,
      chapter: verifiedChapterName,
      topicId: data.topicId ? Number(data.topicId) : undefined,
      topicName: verifiedTopicName,
      fileType: (data.fileType as any) || 'PDF',
      fileUrl: data.fileUrl.trim(),
      storedFilename,
      originalFilename: data.originalFilename || storedFilename,
      fileSizeBytes: data.fileSizeBytes?.trim() || '1.5 MB',
      pageCount: Number(data.pageCount) || 10,
      isFreePreview: Boolean(data.isFreePreview),
      allowDownload: data.allowDownload !== undefined ? Boolean(data.allowDownload) : true,
      status: (data.status as any) || 'Published',
      displayOrder: Number(data.displayOrder) || (all.length + 1),
      createdAt: now,
      updatedAt: now,
      createdBy: user,
      ...(data.libraryOnly ? { libraryOnly: true } : {}),
      ...(data.contentSha256 ? { contentSha256: String(data.contentSha256) } : {}),
      ...(Number(data.sizeBytes) > 0 ? { sizeBytes: Number(data.sizeBytes) } : {}),
    };

    all.push(newDoc);
    writeDocumentsToDb(all);
    return { success: true, document: newDoc };
  });
}

export async function updateDocument(
  id: number,
  data: Partial<DocumentRecord>,
  user = 'Administrator'
): Promise<{ success: boolean; document?: DocumentRecord; error?: string }> {
  return documentMutex.run(async () => {
    const all = readDocumentsFromDb();
    const index = all.findIndex((d) => Number(d.id) === Number(id));
    if (index === -1) return { success: false, error: `Document with ID ${id} not found.` };

    const existing = all[index];

    // Hierarchy validation if hierarchy parameters are changing
    const courseId = data.courseId !== undefined ? Number(data.courseId) : existing.courseId;
    const subjectId = data.subjectId !== undefined ? Number(data.subjectId) : existing.subjectId;
    const chapterId = data.chapterId !== undefined ? Number(data.chapterId) : existing.chapterId;
    const topicId = data.topicId !== undefined ? (data.topicId ? Number(data.topicId) : undefined) : existing.topicId;

    let verifiedCourseTitle = existing.courseTitle;
    let verifiedSubjectName = data.subject || existing.subject;
    let verifiedChapterName = data.chapter || existing.chapter;
    let verifiedTopicName = data.topicName !== undefined ? data.topicName : existing.topicName;
    let placedInHierarchy = false;

    if (courseId && subjectId && chapterId) {
      const hierarchy = validateDocumentHierarchy({
        courseId,
        subjectId,
        chapterId,
        topicId,
      });

      if (!hierarchy.valid) {
        return { success: false, error: hierarchy.error };
      }

      verifiedCourseTitle = hierarchy.courseTitle;
      verifiedSubjectName = hierarchy.subjectName;
      verifiedChapterName = hierarchy.chapterName;
      verifiedTopicName = hierarchy.topicName;
      placedInHierarchy = true;
    }

    // A library PDF placed in the course → chapter tree becomes a chapter document (listed in the
    // classroom). Its assignments were validated for a course-less PDF, so that is only allowed
    // once it has no assignments (otherwise a video / test series of another course could expose it).
    if (existing.libraryOnly && placedInHierarchy && assignmentsForDocument(existing.id).length > 0) {
      return {
        success: false,
        error: 'This PDF Library document is assigned to videos or test series. Remove its assignments before placing it in a course chapter.',
      };
    }

    const previousFile = existing.storedFilename || path.basename(existing.fileUrl);
    const newFile = data.storedFilename || (data.fileUrl ? path.basename(data.fileUrl) : previousFile);

    const updated: DocumentRecord = {
      ...existing,
      ...data,
      id: existing.id,
      courseId,
      courseTitle: verifiedCourseTitle,
      subjectId,
      subject: verifiedSubjectName,
      chapterId,
      chapter: verifiedChapterName,
      topicId,
      topicName: verifiedTopicName,
      storedFilename: newFile,
      fileUrl: data.fileUrl ? data.fileUrl.trim() : existing.fileUrl,
      isFreePreview: data.isFreePreview !== undefined ? Boolean(data.isFreePreview) : existing.isFreePreview,
      allowDownload: data.allowDownload !== undefined ? Boolean(data.allowDownload) : (existing.allowDownload !== undefined ? existing.allowDownload : true),
      updatedAt: new Date().toISOString(),
      updatedBy: user,
    };
    // Internal library fields are never set from request payloads.
    if (existing.libraryOnly && !placedInHierarchy) updated.libraryOnly = true;
    else delete (updated as any).libraryOnly;
    if (existing.contentSha256) updated.contentSha256 = existing.contentSha256; else delete (updated as any).contentSha256;
    if (existing.sizeBytes) updated.sizeBytes = existing.sizeBytes; else delete (updated as any).sizeBytes;
    if (data.storedFilename && data.storedFilename !== (existing.storedFilename || '')) {
      // File replaced: the stored hash / size describe the old file.
      delete (updated as any).contentSha256;
      delete (updated as any).sizeBytes;
    }

    all[index] = updated;
    writeDocumentsToDb(all);

    // If file was replaced and previous file was distinct, safely delete old physical file (protecting canonical fixtures)
    if (data.storedFilename && previousFile && previousFile !== newFile) {
      deletePrivatePdfFile(previousFile);
    }

    return { success: true, document: updated };
  });
}

export async function deleteDocument(
  id: number,
  checkDependencies = true
): Promise<{ success: boolean; error?: string }> {
  return documentMutex.run(async () => {
    const all = readDocumentsFromDb();
    const index = all.findIndex((d) => Number(d.id) === Number(id));
    if (index === -1) return { success: false, error: `Document with ID ${id} not found.` };

    const doc = all[index];

    // Reusable library: a document that is (or was) assigned to other courses / topics is never deleted;
    // archive it instead so assignments and historical student progress keep a valid reference.
    let libraryRows = 0;
    try {
      libraryRows = readAssignments('DOCUMENT').filter((r) => Number(r.resourceId) === Number(id)).length;
    } catch {
      return { success: false, error: 'The library assignment store could not be read; deletion refused.' };
    }
    if (libraryRows > 0) {
      return { success: false, error: `Cannot delete this document: it has ${libraryRows} library assignment record(s). Remove its assignments and archive it instead.` };
    }

    // Reference check (always): a PDF still assigned to videos / test series is never deleted —
    // its assignments must be removed first (PDF Library).
    const assigned = assignmentsForDocument(doc.id);
    if (assigned.length > 0) {
      const v = assigned.filter((a) => a.targetType === 'VIDEO').length;
      const t = assigned.filter((a) => a.targetType === 'TEST_SERIES').length;
      return {
        success: false,
        error: `Cannot delete "${doc.title}": it is assigned to ${v} video(s) and ${t} test series. Remove its assignments in the PDF Library first.`,
      };
    }

    // Dependency check: student learning progress
    if (checkDependencies) {
      // Reserved for external learning progress database check
    }

    const storedFile = doc.storedFilename || path.basename(doc.fileUrl);

    all.splice(index, 1);
    writeDocumentsToDb(all);

    // Safely remove physical file (canonical test fixtures are protected)
    if (storedFile) {
      deletePrivatePdfFile(storedFile);
    }

    return { success: true };
  });
}
