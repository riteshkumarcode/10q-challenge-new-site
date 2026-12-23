// ==============================================================================
// 10Q CHALLENGE — Test Series platform types (exam patterns, marking schemes, individual tests,
// course bundles, detail pages, engine-v2 attempt state). Architecture: deploy/docs/TEST_SERIES_PLATFORM.md
// ==============================================================================

export type TsStatus = 'Draft' | 'Published' | 'Archived';
/** 'objective' = single correct option, 'multiple' = several correct options, 'numerical' = typed value. */
export type TsQuestionType = 'objective' | 'multiple' | 'numerical';
export const TS_QUESTION_TYPES: TsQuestionType[] = ['objective', 'multiple', 'numerical'];

// ---------------------------------------------------------------- marking schemes
export interface NumericalRule {
  /** Applied when the question itself has no tolerance. */
  tolerance: number;
  toleranceMode: 'ABSOLUTE' | 'PERCENT';
  /** Decimal places the response is reduced to before comparing (null = as typed). */
  precision: number | null;
  rounding: 'NONE' | 'ROUND' | 'TRUNCATE';
  /** Only whole numbers are accepted; a decimal response is incorrect. */
  integerOnly: boolean;
}

export interface MarkingRule {
  id: string;
  /** 'any' applies to every type that has no rule of its own. */
  questionType: TsQuestionType | 'any';
  correct: number;
  /** Signed: -1 means one mark is deducted. Never positive. */
  incorrect: number;
  unanswered: number;
  /** Multiple-correct questions only. */
  partial?: { mode: 'NONE' | 'PER_CORRECT_OPTION'; marksPerOption: number };
  numerical?: NumericalRule;
}

export interface MarkingScheme {
  id: number;
  name: string;
  description?: string;
  status: 'Active' | 'Archived';
  rules: MarkingRule[];
  caps: {
    /** Highest score one section using this scheme can contribute (null = no cap). */
    sectionMax: number | null;
    /** Highest total score of a test whose default scheme is this one. */
    overallMax: number | null;
    /** Lowest total score (e.g. 0 to stop a negative total). null = negative totals allowed. */
    minimumTotal: number | null;
  };
  version: number;
  createdAt: string;
  updatedAt: string;
  createdBy?: string;
  updatedBy?: string;
}

/** Explicit per-question override, validated when the test is saved. */
export interface QuestionMarkOverride {
  correct: number;
  incorrect: number;
  unanswered: number;
}

// ---------------------------------------------------------------- exam patterns
export interface NavigationRules {
  /** FREE: any section at any time. SEQUENTIAL: sections in order; a finished section closes. */
  mode: 'FREE' | 'SEQUENTIAL';
  /** FREE mode: subject/section tabs can be switched. */
  allowSectionSwitch: boolean;
  /** SEQUENTIAL mode: a finished section can be reopened (only while its own time remains). */
  allowReturnToCompletedSections: boolean;
  /** SEQUENTIAL mode: the student may finish a section before its time runs out. */
  allowEarlySectionSubmit: boolean;
}

export interface PatternSection {
  key: string;
  name: string;
  subjectId: number | null;
  questionCount: number;
  questionTypes: TsQuestionType[];
  /** Section time (SEQUENTIAL mode only). null = shares the overall timer. */
  durationMinutes: number | null;
  markingSchemeId: number | null;
}

export interface BonusRules {
  enabled: boolean;
  questionCount: number;
  distribution: Array<{ subjectId: number | null; label: string; count: number }>;
  /** ALL_MAIN_ANSWERED: every main question must have a saved answer first. */
  unlockRule: 'ALL_MAIN_ANSWERED' | 'ALWAYS';
  /** After unlocking, main answers can no longer be changed. */
  locksMainAnswers: boolean;
  /** After unlocking, the student can still open (view) main questions. */
  canReturnToMain: boolean;
  separateTimer: boolean;
  /** Bonus time when separateTimer is on (always ends no later than the overall time). */
  durationMinutes: number | null;
  markingSchemeId: number | null;
  maxBonusScore: number | null;
}

export interface SubmissionRules {
  allowEarlySubmit: boolean;
  /** Minutes that must pass before a manual submit is accepted (0 = any time). */
  minMinutesBeforeSubmit: number;
}

export interface ExamPattern {
  id: number;
  /** Stable lineage key shared by every version of the same pattern. */
  patternKey: string;
  examId: number | null;
  name: string;
  version: number;
  academicYear: number | null;
  status: TsStatus;
  durationMinutes: number;
  totalMarks: number | null;
  sections: PatternSection[];
  defaultMarkingSchemeId: number | null;
  navigation: NavigationRules;
  bonus: BonusRules;
  submission: SubmissionRules;
  palette: { showCounts: boolean; showLegend: boolean };
  verification: { status: 'UNVERIFIED' | 'VERIFIED'; source: string; note: string };
  publishedAt?: string | null;
  createdAt: string;
  updatedAt: string;
  createdBy?: string;
  updatedBy?: string;
}

// ---------------------------------------------------------------- individual tests
export type TestType = 'FULL_MOCK' | 'SUBJECT' | 'SECTION' | 'CHAPTER' | 'TOPIC' | 'CUSTOM';
export const TEST_TYPES: TestType[] = ['FULL_MOCK', 'SUBJECT', 'SECTION', 'CHAPTER', 'TOPIC', 'CUSTOM'];

export interface TestSection {
  key: string;
  name: string;
  subjectId: number | null;
  durationMinutes: number | null;
  markingSchemeId: number | null;
  isBonus?: boolean;
  questionIds: number[];
}

export interface PaperSnapshot {
  version: number;
  publishedAt: string;
  publishedBy: string;
  durationMinutes: number;
  sections: TestSection[];
  navigation: NavigationRules;
  bonus: BonusRules;
  submission: SubmissionRules;
  /** Every scheme the test uses, frozen at publish time (keyed by id; 'legacy' for migrated tests). */
  schemes: Record<string, MarkingScheme>;
  defaultSchemeKey: string;
  questionOverrides: Record<string, QuestionMarkOverride>;
  pattern: { id: number; patternKey: string; version: number; name: string } | null;
  maxMarks: number;
}

export interface TestPaper {
  id: number;
  seriesId: number;
  /** Excel import that created this draft test (crash recovery). */
  importId?: string;
  title: string;
  testType: TestType;
  patternId: number | null;
  patternVersion: number | null;
  durationMinutes: number;
  instructions: string;
  sections: TestSection[];
  defaultMarkingSchemeId: number | null;
  /** Migrated tests only: the marking the old engine applied (kept exactly). */
  legacyMarking?: { positiveMarks: number; negativeMarks: number; subjectOverrides: Record<string, { positiveMarks: number; negativeMarks: number }>; source: string };
  questionOverrides: Record<string, QuestionMarkOverride>;
  navigation: NavigationRules;
  bonus: BonusRules;
  submission: SubmissionRules;
  randomization: { shuffleQuestionsWithinSection: boolean };
  availability: { startsAt: string | null; endsAt: string | null };
  attemptLimit: number | null;
  resultVisibility: 'IMMEDIATE' | 'AFTER_WINDOW' | 'HIDDEN';
  solutionVisibility: 'WITH_RESULT' | 'AFTER_WINDOW' | 'HIDDEN';
  status: TsStatus;
  version: number;
  published: PaperSnapshot | null;
  legacy?: boolean;
  /** Migrated test edited in the Test Builder: no longer mirrors the series' question list. */
  detached?: boolean;
  displayOrder?: number;
  createdAt: string;
  updatedAt: string;
  createdBy?: string;
  updatedBy?: string;
}

// ---------------------------------------------------------------- selling
export interface SeriesBundle {
  id: number;
  seriesId: number;
  courseId: number;
  status: 'ACTIVE' | 'INACTIVE';
  accessStartsAt: string | null;
  accessEndsAt: string | null;
  origin: 'legacy-courseId' | 'admin';
  note?: string;
  createdAt: string;
  updatedAt: string;
  createdBy?: string;
  updatedBy?: string;
}

// ---------------------------------------------------------------- detail pages
export interface SeriesPageContent {
  title: string;
  shortDescription: string;
  fullDescription: string;
  examName: string;
  patternYear: string;
  features: string[];
  subjectsCovered: string[];
  syllabus: string;
  included: string[];
  schedule: Array<{ label: string; date: string }>;
  originalPrice: number | null;
  offerPrice: number | null;
  faqs: Array<{ q: string; a: string }>;
  testimonials: Array<{ name: string; text: string }>;
  bannerImage: string;
  images: string[];
  seo: { title: string; description: string; canonical: string; ogImage: string };
  /** Display order of the page blocks. */
  sectionOrder: string[];
}

export interface SeriesPage {
  seriesId: number;
  draft: SeriesPageContent;
  published: SeriesPageContent | null;
  publishedAt: string | null;
  publishedBy: string | null;
  revisions: Array<{ rev: number; at: string; by: string; kind: 'SAVE' | 'PUBLISH' | 'RESTORE'; content: SeriesPageContent }>;
  version: number;
  updatedAt: string;
}

// ---------------------------------------------------------------- engine-v2 attempt state
export interface SectionState {
  startedAt: string | null;
  deadlineAt: string | null;
  completedAt: string | null;
}

export interface QuestionActivity {
  visits: number;
  timeMs: number;
  firstVisitAt: string | null;
  lastVisitAt: string | null;
  answerChanges: number;
}

export interface AttemptV2State {
  engineVersion: 2;
  testId: number;
  seriesId: number;
  snapshot: PaperSnapshot;
  /** Order the student sees (randomized per attempt when configured). */
  order: Record<string, number[]>;
  currentSectionKey: string;
  sections: Record<string, SectionState>;
  bonus: { unlocked: boolean; unlockedAt: string | null; deadlineAt: string | null };
  activity: Record<string, QuestionActivity>;
  transitions: Array<{ at: string; from: string | null; to: string }>;
  /** Current viewing position for time accounting: question and when it was opened (server time). */
  viewing: { questionId: number; since: string } | null;
}
