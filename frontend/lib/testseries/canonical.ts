// ==============================================================================
// 10Q CHALLENGE — canonical (built-in) exam configurations and marking schemes.
//
// These are read-only records merged in front of the stored patterns / schemes (library.ts readPatterns
// / readSchemes). They are never written to a store, so deploying them changes no data file. Reserved
// ids: schemes 9001-9099, patterns 9101-9199.
//
// Versioning: a new official pattern is added as a NEW entry (new id, same patternKey, version + 1);
// the old entry stays (lifecycle RETIRED) so tests built on it keep their pattern. Students are never
// scored from these records directly: publishing a test freezes its sections and schemes into the test
// snapshot, and every attempt is scored from that snapshot.
//
// Verification: nothing here is VERIFIED. A configuration becomes verified only through a reviewed
// change that records the official source, page, verification date, reviewer and second reviewer.
//   BITSAT    PROVISIONAL           2027 preparation reference based on the BITSAT 2026 values supplied
//                                    in the platform brief; the BITS admissions site could not be read
//                                    automatically (certificate error) and the 2027 brochure is not out.
//   JEE Main  PENDING_VERIFICATION  values from the platform brief; jeemain.nta.nic.in refused automated
//                                    access (HTTP 403); the NTA notice listed below must be reviewed.
//   VITEEE    PENDING_VERIFICATION  values checked against the official VITEEE 2027 page (viteee.vit.ac.in,
//                                    read on 2026-12-21): 2 hours, 100 MCQs 40/25/25/5/5, +4 / -1 / 0,
//                                    section times 50 / 30 / 30 / 10 (English and Aptitude together).
//                                    Awaiting reviewer and second-reviewer sign-off.
// ==============================================================================
import { readSubjectsFromDb } from '@/lib/db/subjects';
import type { ExamPattern, MarkingScheme, PatternSection, TsQuestionType } from './types';

export type ConfigLifecycle = 'PROVISIONAL' | 'PENDING_VERIFICATION' | 'VERIFIED' | 'RETIRED';
export interface ConfigSource {
  lifecycle: ConfigLifecycle;
  paperName: string;
  referenceYear: number;
  officialUrl: string;
  sourceDocument: string;
  sourcePage: string | null;
  verifiedAt: string | null;
  reviewer: string | null;
  secondReviewer: string | null;
}

const T0 = '2026-12-21T00:00:00.000Z';
export const isCanonicalId = (id: unknown) => { const n = Number(id); return n >= 9001 && n <= 9199; };

const scheme = (id: number, name: string, description: string, rules: MarkingScheme['rules'], overallMax: number | null): MarkingScheme => ({
  id, name, description, status: 'Active', rules, caps: { sectionMax: null, overallMax, minimumTotal: null }, version: 1, createdAt: T0, updatedAt: T0, createdBy: 'built-in', updatedBy: 'built-in',
});

export const CANONICAL_SCHEMES: ReadonlyArray<MarkingScheme> = Object.freeze([
  scheme(9001, 'BITSAT: +3 / -1 / 0', 'BITSAT: correct +3, incorrect -1, unanswered or marked for review without an answer 0. Used for main and bonus questions.', [
    { id: 'r1', questionType: 'any', correct: 3, incorrect: -1, unanswered: 0 },
  ], null),
  scheme(9002, 'JEE Main Paper 1: +4 / -1 / 0 (MCQ and numerical)', 'JEE Main Paper 1: MCQ and numerical both +4 correct, -1 incorrect, 0 unanswered. Numerical answers are whole numbers compared exactly.', [
    { id: 'r1', questionType: 'objective', correct: 4, incorrect: -1, unanswered: 0 },
    { id: 'r2', questionType: 'numerical', correct: 4, incorrect: -1, unanswered: 0, numerical: { tolerance: 0, toleranceMode: 'ABSOLUTE', precision: null, rounding: 'NONE', integerOnly: true } },
  ], 300),
  scheme(9003, 'VITEEE: +4 / -1 / 0', 'VITEEE: correct +4, wrong -1, unanswered or marked for review 0.', [
    { id: 'r1', questionType: 'any', correct: 4, incorrect: -1, unanswered: 0 },
  ], 400),
] as MarkingScheme[]);

/** Subject ids are resolved by name in each installation (first existing name wins; none = null). */
const SUBJECT_NAMES: Record<string, string[]> = {
  PHY: ['Physics'], CHE: ['Chemistry'], MAT: ['Mathematics', 'Maths', 'Math'], BIO: ['Biology'],
  ENG: ['English Proficiency', 'English', 'LR & English'], LR: ['Logical Reasoning', 'Reasoning', 'LR & English'], APT: ['Aptitude'],
};
const nkey = (s: unknown) => String(s ?? '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '');
function subjectIds(): Record<string, number | null> {
  let subjects: Array<{ id: number; name: string }> = [];
  try { subjects = readSubjectsFromDb().map((s: any) => ({ id: Number(s.id), name: String(s.subjectName) })); } catch { subjects = []; }
  const out: Record<string, number | null> = {};
  for (const [k, names] of Object.entries(SUBJECT_NAMES)) {
    let id: number | null = null;
    for (const n of names) { const hit = subjects.find((s) => nkey(s.name) === nkey(n)); if (hit) { id = hit.id; break; } }
    out[k] = id;
  }
  return out;
}

type Def = Omit<ExamPattern, 'sections' | 'bonus'> & { sections: Array<Omit<PatternSection, 'subjectId'> & { subject: string }>; bonus: Omit<ExamPattern['bonus'], 'distribution'> & { distribution: Array<{ subject: string; label: string; count: number }> }; source: ConfigSource };

const MCQ: TsQuestionType[] = ['objective'];
const NUM: TsQuestionType[] = ['numerical'];
const FREE_NAV = { mode: 'FREE' as const, allowSectionSwitch: true, allowReturnToCompletedSections: true, allowEarlySectionSubmit: false };
const SUBMIT = { allowEarlySubmit: true, minMinutesBeforeSubmit: 0 };
const PALETTE = { showCounts: true, showLegend: true };
const NO_BONUS = { enabled: false, questionCount: 0, distribution: [], unlockRule: 'ALL_MAIN_ANSWERED' as const, locksMainAnswers: true, canReturnToMain: false, separateTimer: false, durationMinutes: null, markingSchemeId: null, maxBonusScore: null };
const sec = (key: string, name: string, subject: string, questionCount: number, questionTypes: TsQuestionType[], markingSchemeId: number, durationMinutes: number | null = null) => ({ key, name, subject, questionCount, questionTypes, durationMinutes, markingSchemeId });

const BITSAT_SOURCE = (stream: string): ConfigSource => ({
  lifecycle: 'PROVISIONAL', paperName: `BITSAT (${stream} stream)`, referenceYear: 2027, officialUrl: 'https://www.bitsadmission.com',
  sourceDocument: 'BITSAT 2026 values from the platform brief; to be checked against the BITSAT 2027 brochure when published', sourcePage: null, verifiedAt: null, reviewer: null, secondReviewer: null,
});
const bitsat = (id: number, stream: 'Mathematics' | 'Biology'): Def => {
  const s4 = stream === 'Mathematics' ? 'MAT' : 'BIO';
  return {
    id, patternKey: `BITSAT-${s4}`, examId: null, name: `BITSAT 2027 (${stream} stream) — provisional`, version: 1, academicYear: 2027, status: 'Published',
    durationMinutes: 180, totalMarks: 390, defaultMarkingSchemeId: 9001, navigation: FREE_NAV, submission: SUBMIT, palette: PALETTE,
    sections: [sec('PHY', 'Physics', 'PHY', 30, MCQ, 9001), sec('CHE', 'Chemistry', 'CHE', 30, MCQ, 9001), sec('ENG', 'English Proficiency', 'ENG', 10, MCQ, 9001), sec('LR', 'Logical Reasoning', 'LR', 20, MCQ, 9001), sec(s4, stream, s4, 40, MCQ, 9001)],
    bonus: {
      enabled: true, questionCount: 12,
      distribution: [{ subject: 'PHY', label: 'Physics', count: 3 }, { subject: 'CHE', label: 'Chemistry', count: 3 }, { subject: s4, label: stream, count: 3 }, { subject: 'LR', label: 'Logical Reasoning', count: 3 }],
      unlockRule: 'ALL_MAIN_ANSWERED', locksMainAnswers: true, canReturnToMain: false, separateTimer: false, durationMinutes: null, markingSchemeId: 9001, maxBonusScore: 36,
    },
    verification: { status: 'UNVERIFIED', source: '', note: 'Provisional 2027 preparation reference (BITSAT 2026 values). 130 main questions, 390 marks; 12 bonus questions (3 each Physics, Chemistry, ' + stream + ', Logical Reasoning; none in English), 36 bonus marks, 426 maximum. Bonus opens only after all 130 main questions are answered; entering it locks the main answers. Not officially verified.' },
    publishedAt: T0, createdAt: T0, updatedAt: T0, source: BITSAT_SOURCE(stream),
  };
};

const JEE_SOURCE: ConfigSource = {
  lifecycle: 'PENDING_VERIFICATION', paperName: 'JEE Main Paper 1 (B.E./B.Tech.)', referenceYear: 2027, officialUrl: 'https://jeemain.nta.nic.in',
  sourceDocument: 'JEE (Main) 2027 information bulletin (to be reviewed); NTA notice Notice_20260423195407.pdf (JEE (Main) 2026 Paper 1) on nta.ac.in', sourcePage: null, verifiedAt: null, reviewer: null, secondReviewer: null,
};
const jee = (id: number): Def => ({
  id, patternKey: 'JEE-MAIN-P1', examId: null, name: 'JEE Main 2027 Paper 1 (B.E./B.Tech.) — pending verification', version: 1, academicYear: 2027, status: 'Published',
  durationMinutes: 180, totalMarks: 300, defaultMarkingSchemeId: 9002, navigation: FREE_NAV, submission: SUBMIT, palette: PALETTE,
  sections: [
    sec('MAT_A', 'Mathematics — Section A (MCQ)', 'MAT', 20, MCQ, 9002), sec('MAT_B', 'Mathematics — Section B (Numerical)', 'MAT', 5, NUM, 9002),
    sec('PHY_A', 'Physics — Section A (MCQ)', 'PHY', 20, MCQ, 9002), sec('PHY_B', 'Physics — Section B (Numerical)', 'PHY', 5, NUM, 9002),
    sec('CHE_A', 'Chemistry — Section A (MCQ)', 'CHE', 20, MCQ, 9002), sec('CHE_B', 'Chemistry — Section B (Numerical)', 'CHE', 5, NUM, 9002),
  ],
  bonus: { ...NO_BONUS },
  verification: { status: 'UNVERIFIED', source: '', note: '75 questions (each subject: 20 MCQ in Section A + 5 numerical in Section B, all compulsory), 300 marks, +4 / -1 / 0 for MCQ and numerical. Values from the platform brief; pending review against the official NTA bulletin.' },
  publishedAt: T0, createdAt: T0, updatedAt: T0, source: JEE_SOURCE,
});

const VIT_SOURCE = (stream: string): ConfigSource => ({
  lifecycle: 'PENDING_VERIFICATION', paperName: `VITEEE 2027 (${stream} stream)`, referenceYear: 2027, officialUrl: 'https://viteee.vit.ac.in/',
  sourceDocument: 'VITEEE 2027 official page "B.Tech. Admissions - 2027" (pattern section); prospectus https://vit.ac.in/files/VITEEE/VITEEE_Prospectus.pdf not yet reviewed', sourcePage: 'Exam pattern section of the web page', verifiedAt: null, reviewer: null, secondReviewer: null,
});
const viteee = (id: number, stream: 'Mathematics' | 'Biology'): Def => {
  const s = stream === 'Mathematics' ? 'MAT' : 'BIO';
  return {
    id, patternKey: `VITEEE-${s}`, examId: null, name: `VITEEE 2027 (${stream} stream) — pending verification`, version: 1, academicYear: 2027, status: 'Published',
    durationMinutes: 120, totalMarks: 400, defaultMarkingSchemeId: 9003,
    // Official section timers: Mathematics/Biology 50, Physics 30, Chemistry 30, English + Aptitude 10 (together).
    // Aptitude and English have no own timer, so in sequential mode they share the remaining 10 minutes.
    navigation: { mode: 'SEQUENTIAL', allowSectionSwitch: false, allowReturnToCompletedSections: false, allowEarlySectionSubmit: true },
    submission: SUBMIT, palette: PALETTE,
    sections: [sec(s, stream, s, 40, MCQ, 9003, 50), sec('PHY', 'Physics', 'PHY', 25, MCQ, 9003, 30), sec('CHE', 'Chemistry', 'CHE', 25, MCQ, 9003, 30), sec('APT', 'Aptitude', 'APT', 5, MCQ, 9003, 5), sec('ENG', 'English', 'ENG', 5, MCQ, 9003, 5)],
    bonus: { ...NO_BONUS },
    verification: { status: 'UNVERIFIED', source: 'https://viteee.vit.ac.in/', note: '100 MCQs (40/25/25/5/5), 2 hours, +4 / -1 / 0 (marked for review without an answer: 0), 400 marks. Section times from the official page: 50/30/30 and 10 minutes for English and Aptitude together (modelled as 5 + 5). Awaiting reviewer sign-off.' },
    publishedAt: T0, createdAt: T0, updatedAt: T0, source: VIT_SOURCE(stream),
  };
};

const DEFS: Def[] = [bitsat(9101, 'Mathematics'), bitsat(9102, 'Biology'), jee(9111), viteee(9121, 'Mathematics'), viteee(9122, 'Biology')];
/** Default configuration per built-in exam category. */
export const CANONICAL_DEFAULTS = { BITSAT: 9101, JEE_MAIN: 9111, VITEEE: 9121 } as const;

export function canonicalPatterns(): ExamPattern[] {
  const ids = subjectIds();
  return DEFS.map(({ source, ...d }) => ({
    ...d,
    sections: d.sections.map(({ subject, ...s }) => ({ ...s, subjectId: ids[subject] ?? null })),
    bonus: { ...d.bonus, distribution: d.bonus.distribution.map(({ subject, ...x }) => ({ ...x, subjectId: ids[subject] ?? null })) },
    builtIn: true, source,
  } as ExamPattern));
}
export const canonicalSchemes = (): MarkingScheme[] => CANONICAL_SCHEMES.map((s) => ({ ...s, rules: s.rules.map((r) => ({ ...r })), builtIn: true } as MarkingScheme));
