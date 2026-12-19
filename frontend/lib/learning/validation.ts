// ==============================================================================
// 10Q CHALLENGE LMS — FEATURE 3.4 ACADEMIC HIERARCHY VALIDATION LAYER
// Validates complete relational hierarchy against authoritative canonical data.
// Prevents cross-course topic spoofing, ensures zero-topic safety.
// ==============================================================================

import fs from 'fs';
import path from 'path';
import { storeFilePaths } from '../storage/runtime-store';
import { activeAssignments } from '../library/assignment-store';
import { chapterPlacementIn, chapterPlacementsForCourse, topicPlacementIn, topicPlacementsForCourse, topicPlacementsForChapter, projectChapter, projectTopic } from '../academic/placements';

const ASSIGNMENT_KEY = /^(\d{1,9})@a(\d{1,9})$/;

interface CanonicalCourse {
  id: number;
  title: string;
  slug: string;
  isActive?: boolean;
}

interface CanonicalSubject {
  id: number;
  subjectName: string;
  slug: string;
  isActive?: boolean;
}

interface CanonicalChapter {
  id: number;
  courseId: number;
  subjectId: number;
  chapterName: string;
  slug: string;
  chapterCode?: string;
  description?: string;
  displayOrder?: number;
  isActive?: boolean;
}

interface CanonicalTopic {
  id: number;
  courseId: number;
  subjectId: number;
  chapterId: number;
  topicName: string;
  slug: string;
  isActive?: boolean;
}

function loadJson<T>(filename: string): T[] {
  // Phase 3.1E: the authoritative store only (application folder in development only).
  const candidates = storeFilePaths(filename, () => [
    path.join(process.cwd(), 'data', filename),
    path.join(process.cwd(), 'frontend', 'data', filename),
  ]);

  for (const targetPath of candidates) {
    if (fs.existsSync(targetPath)) {
      try {
        const raw = fs.readFileSync(targetPath, 'utf-8');
        if (raw.trim()) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) return parsed;
        }
      } catch (err) {
        console.error(`[loadJson Error: ${filename}]`, err);
      }
    }
  }
  return [];
}

export class AcademicHierarchyValidator {
  /**
   * Retrieves all canonical courses from Course Master
   */
  static getCourses(): CanonicalCourse[] {
    return loadJson<CanonicalCourse>('courses.json');
  }

  /**
   * Retrieves all canonical subjects from Subject Master
   */
  static getSubjects(): CanonicalSubject[] {
    return loadJson<CanonicalSubject>('subjects.json');
  }

  /**
   * Retrieves all canonical chapters from Chapter Master
   */
  static getChapters(): CanonicalChapter[] {
    return loadJson<CanonicalChapter>('chapters.json');
  }

  /**
   * R10: chapter of a content item. Chapter Master id first; the chapter-NAME match is used only
   * for items without an id and only when the name is unique (no cross-course name collisions).
   */
  static resolveContentChapter(item: { chapterId?: unknown; chapter?: unknown }): CanonicalChapter | null {
    const chapters = this.getChapters();
    const id = Number((item as any)?.chapterId);
    if (Number.isInteger(id) && id > 0) return chapters.find((c) => Number(c.id) === id) || null;
    const name = String((item as any)?.chapter || '').trim().toLowerCase();
    if (!name) return null;
    const byName = chapters.filter((c) => String(c.chapterName || '').trim().toLowerCase() === name);
    return byName.length === 1 ? byName[0] : null;
  }

  /**
   * Chapters placed in a course (origin + reuse placements), projected to the legacy shape with the
   * placement's courseId / subjectId / displayOrder, in context order.
   */
  static getChaptersForCourse(courseId: number): CanonicalChapter[] {
    return chapterPlacementsForCourse(Number(courseId)).map(projectChapter);
  }

  /** Topics placed in a course (origin + reuse), projected with the placement's chapter / order. */
  static getTopicsForCourse(courseId: number): CanonicalTopic[] {
    return topicPlacementsForCourse(Number(courseId)).map(projectTopic);
  }

  /** True when the chapter is placed in the course (home or reuse placement). */
  static isChapterInCourse(courseId: number, chapterId: number): boolean {
    return Boolean(chapterPlacementIn(Number(courseId), Number(chapterId)));
  }

  /**
   * Retrieves all canonical topics from Topic Master
   */
  static getTopics(): CanonicalTopic[] {
    return loadJson<CanonicalTopic>('topics.json');
  }

  /**
   * Validates that a topic exists and strictly belongs to the supplied course.
   * Derives verified subjectId and chapterId directly from canonical hierarchy.
   * Throws an error if any level of the hierarchy is invalid or mismatched.
   */
  static validateTopicHierarchy(
    courseId: number,
    topicId: number
  ): {
    courseId: number;
    subjectId: number;
    chapterId: number;
    topicId: number;
    topicName: string;
  } {
    const numericCourseId = Number(courseId);
    const numericTopicId = Number(topicId);

    if (isNaN(numericCourseId) || numericCourseId <= 0) {
      throw new Error(`Invalid course ID: ${courseId}`);
    }
    if (isNaN(numericTopicId) || numericTopicId <= 0) {
      throw new Error(`Invalid topic ID: ${topicId}`);
    }

    const topic = this.getTopics().find((t) => Number(t.id) === numericTopicId);
    if (!topic) {
      throw new Error(`Topic #${numericTopicId} does not exist in canonical Topic Master.`);
    }

    // Academic libraries: the topic must be PLACED in this course (its home placement or a reuse
    // placement). Strict cross-course topic spoofing guard: any other course is refused.
    const placement = topicPlacementIn(numericCourseId, numericTopicId);
    if (!placement) {
      throw new Error(
        `Hierarchy mismatch: Topic #${numericTopicId} belongs to Course #${topic.courseId}, not Course #${numericCourseId}.`
      );
    }

    const chapter = this.getChapters().find((c) => Number(c.id) === Number(placement.chapterId));
    if (!chapter) {
      throw new Error(`Integrity error: Chapter #${placement.chapterId} referenced by Topic #${topic.id} not found.`);
    }
    if (!chapterPlacementIn(numericCourseId, Number(chapter.id))) {
      throw new Error(
        `Hierarchy mismatch: Chapter #${chapter.id} belongs to Course #${chapter.courseId}, not Course #${numericCourseId}.`
      );
    }

    const subjects = this.getSubjects();
    const subject = subjects.find((s) => Number(s.id) === Number(placement.subjectId));
    if (!subject) {
      throw new Error(`Integrity error: Subject #${placement.subjectId} referenced by Topic #${topic.id} not found.`);
    }

    return {
      courseId: numericCourseId,
      subjectId: Number(placement.subjectId),
      chapterId: Number(placement.chapterId),
      topicId: Number(topic.id),
      topicName: topic.topicName,
    };
  }

  /**
   * Validates that content exists in Video Master or Document Master
   */
  static validateContentIdentifier(
    contentType: 'VIDEO' | 'PDF',
    contentIdentifier: string
  ): boolean {
    if (!contentIdentifier || typeof contentIdentifier !== 'string') {
      throw new Error('Content identifier must be a non-empty string.');
    }

    const trimmedId = contentIdentifier.trim();
    const am = trimmedId.match(ASSIGNMENT_KEY);
    if (am && (contentType === 'VIDEO' || contentType === 'PDF')) {
      const a = activeAssignments(contentType === 'VIDEO' ? 'VIDEO' : 'DOCUMENT').find((x) => Number(x.id) === Number(am[2]));
      if (!a || Number(a.resourceId) !== Number(am[1])) {
        throw new Error(`${contentType === 'VIDEO' ? 'Video' : 'Document'} identifier "${trimmedId}" does not exist.`);
      }
      return true;
    }
    if (contentType === 'VIDEO') {
      const allVideos = loadJson<any>('videos.json');
      const exists =
        allVideos.some(
          (v) => String(v.id) === trimmedId || v.vimeoVideoId === trimmedId || (v as any).providerVideoId === trimmedId
        );
      if (!exists) {
        throw new Error(`Video identifier "${trimmedId}" does not exist in Video Master.`);
      }
      return true;
    }

    if (contentType === 'PDF') {
      const allDocs = loadJson<any>('documents.json');
      const exists =
        allDocs.some((d) => String(d.id) === trimmedId || d.fileUrl === trimmedId);
      if (!exists) {
        throw new Error(`Document identifier "${trimmedId}" does not exist in Document Master.`);
      }
      return true;
    }

    throw new Error(`Unsupported content type: ${contentType}`);
  }

  /**
   * Validates content existence and strict course/chapter hierarchy association.
   * Prevents cross-course content spoofing without inventing topic associations.
   */
  static validateContentHierarchy(
    courseId: number,
    contentType: 'VIDEO' | 'PDF',
    contentIdentifier: string
  ): {
    courseId: number;
    subjectId: number | null;
    chapterId: number | null;
    contentIdentifier: string;
    title: string;
  } {
    const numericCourseId = Number(courseId);
    if (isNaN(numericCourseId) || numericCourseId <= 0) {
      throw new Error(`Invalid course ID: ${courseId}`);
    }
    if (!contentIdentifier || typeof contentIdentifier !== 'string') {
      throw new Error('Content identifier must be a non-empty string.');
    }

    const trimmedId = contentIdentifier.trim();
    const chapters = this.getChapters();

    // Reusable library: an assignment placement "<resourceId>@a<assignmentId>" (lib/library/placements.ts).
    // Its own key is the progress identifier, so progress is scoped to that course / topic placement.
    const am = trimmedId.match(ASSIGNMENT_KEY);
    if (am && (contentType === 'VIDEO' || contentType === 'PDF')) {
      const label = contentType === 'VIDEO' ? 'Video' : 'Document';
      const a = activeAssignments(contentType === 'VIDEO' ? 'VIDEO' : 'DOCUMENT').find((x) => Number(x.id) === Number(am[2]));
      const res = loadJson<any>(contentType === 'VIDEO' ? 'videos.json' : 'documents.json').find((r) => String(r.id) === am[1]);
      if (!a || !res || Number(a.resourceId) !== Number(am[1])) {
        throw new Error(`${label} identifier "${trimmedId}" does not exist.`);
      }
      if (Number(a.courseId) !== numericCourseId) {
        throw new Error(`Hierarchy mismatch: ${label} placement "${trimmedId}" does not belong to Course #${numericCourseId}.`);
      }
      // Course- / subject-level placements carry no chapter.
      if (!a.chapterId) {
        return { courseId: numericCourseId, subjectId: Number(a.subjectId) || null, chapterId: null, contentIdentifier: trimmedId, title: res.title };
      }
      const chp = chapterPlacementIn(numericCourseId, Number(a.chapterId));
      if (!chp) {
        throw new Error(`Hierarchy mismatch: ${label} placement "${trimmedId}" does not belong to Course #${numericCourseId}.`);
      }
      return { courseId: numericCourseId, subjectId: chp.subjectId || null, chapterId: chp.chapterId, contentIdentifier: trimmedId, title: res.title };
    }

    if (contentType === 'VIDEO') {
      const allVideos = loadJson<any>('videos.json');
      const video =
        allVideos.find(
          (v) => String(v.id) === trimmedId || v.vimeoVideoId === trimmedId || (v as any).providerVideoId === trimmedId
        );
      if (!video) {
        throw new Error(`Video identifier "${trimmedId}" does not exist in Video Master.`);
      }

      // Check chapter linkage
      const matchingChapter = this.resolveContentChapter(video);

      if (!matchingChapter || Number(matchingChapter.courseId) !== numericCourseId) {
        throw new Error(
          `Hierarchy mismatch: Video "${video.title}" belongs to Course #${matchingChapter ? matchingChapter.courseId : 'unknown (unbound)'}, not Course #${numericCourseId}.`
        );
      }

      return {
        courseId: numericCourseId,
        subjectId: matchingChapter ? Number(matchingChapter.subjectId) : null,
        chapterId: matchingChapter ? Number(matchingChapter.id) : null,
        contentIdentifier: video.vimeoVideoId || (video as any).providerVideoId || String(video.id),
        title: video.title,
      };
    }

    if (contentType === 'PDF') {
      const allDocs = loadJson<any>('documents.json');
      const doc =
        allDocs.find((d) => String(d.id) === trimmedId || d.fileUrl === trimmedId);
      if (!doc) {
        throw new Error(`Document identifier "${trimmedId}" does not exist in Document Master.`);
      }

      // Check chapter linkage
      const matchingChapter = this.resolveContentChapter(doc);

      if (!matchingChapter || Number(matchingChapter.courseId) !== numericCourseId) {
        throw new Error(
          `Hierarchy mismatch: Document "${doc.title}" belongs to Course #${matchingChapter ? matchingChapter.courseId : 'unknown (unbound)'}, not Course #${numericCourseId}.`
        );
      }

      return {
        courseId: numericCourseId,
        subjectId: matchingChapter ? Number(matchingChapter.subjectId) : null,
        chapterId: matchingChapter ? Number(matchingChapter.id) : null,
        contentIdentifier: String(doc.id),
        title: doc.title,
      };
    }

    throw new Error(`Unsupported content type: ${contentType}`);
  }

  /**
   * Retrieves all active/eligible topics for a course
   */
  static getEligibleTopicsForCourse(courseId: number): CanonicalTopic[] {
    return this.getTopicsForCourse(courseId).filter((t) => t.isActive === undefined || t.isActive === true);
  }

  /**
   * Retrieves all active/eligible topics for a specific chapter
   */
  static getEligibleTopicsForChapter(chapterId: number, courseId?: number): CanonicalTopic[] {
    if (courseId !== undefined) {
      return topicPlacementsForChapter(Number(courseId), Number(chapterId)).map(projectTopic).filter((t: any) => t.isActive === undefined || t.isActive === true);
    }
    const topics = this.getTopics();
    return topics.filter(
      (t) => Number(t.chapterId) === Number(chapterId) && (t.isActive === undefined || t.isActive === true)
    );
  }
}
