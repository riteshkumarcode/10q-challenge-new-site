// ==============================================================================
// 10Q CHALLENGE — Test Series question import (Excel .xlsx / .csv).
//
// Flow: select test series → template → upload → validate + preview (writes nothing) → confirm
// (everything or nothing, lib/testseries/import-commit.ts).
//
//   * One worksheet with every subject (the template), or several (for example one per subject). The
//     "Instructions" sheet is ignored. When a row has no subject, the sheet name is used as the subject.
//   * Columns: exam, subject, chapter, topic, question, question_type, option_a … option_d,
//     correct_answer, explanation, difficulty, image_url, solution_image_url and, for BITSAT only,
//     is_bonus. There is no section column: where a question sits in the exam pattern follows from
//     its subject and question type (JEE Main: MCQ → Section A, NUMERICAL → Section B) and, for
//     BITSAT, from is_bonus. A file that still fills a "section" column is refused (never guessed).
//   * Chapter and topic are optional. They are matched against the Chapter Library by exam, subject
//     and normalised name (lib/testseries/chapter-library.ts); a chapter or topic that does not exist
//     yet is listed as NEW in the preview and created when the import is confirmed. No chapter: the
//     question is a subject-level question (chapterId null). A topic always needs a chapter.
//   * Exam rules come from the exam configuration of the series (BITSAT / JEE Main / VITEEE): subjects,
//     question types, the stream (Mathematics or Biology) and the BITSAT bonus distribution.
//   * Marks always come from the configuration's marking scheme. marks / negative_marks columns are
//     accepted but NOT applied (each value is reported as a warning): the file can never override marks.
//   * Duplicates are refused: within the file, and against the questions already in the TARGET test
//     series (same subject, type, text, options and image). Other series are independent.
//   * The same file cannot be imported twice into the same series (batch id = sha-256 of the exam
//     configuration and the normalised rows, recorded in ts-question-imports.json).
//
// The .xlsx reader / writer is self-contained (zip + SpreadsheetML via node:zlib): no third-party
// spreadsheet dependency, bounded sizes, no formulas evaluated, no external references followed.
// ==============================================================================
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import os from 'node:os';
import { parseCsv } from '@/lib/admin/csv';
import { readSubjectsFromDb, isSubjectAssignedToCourse } from '@/lib/db/subjects';
import { readQuestionsFromDb, type QuestionInput } from '@/lib/db/questions';
import { normText, duplicateKey } from '@/lib/db/question-identity';
import { mutateJsonStores, readJsonArraySafe } from '../academic/json-store';
import { configurationOf, listCategories, categoryForTag, type ExamCategory } from './categories';
import { readPatterns } from './library';
import { readLibrary, matchChapter, matchTopic, libKey, cleanName, MAX_NAME, type LibChapter } from './chapter-library';

export const IMPORTS = 'ts-question-imports.json';
export const BASE_COLUMNS = ['exam', 'subject', 'chapter', 'topic', 'question', 'question_type', 'option_a', 'option_b', 'option_c', 'option_d', 'correct_answer', 'explanation', 'difficulty', 'image_url', 'solution_image_url'] as const;
/** BITSAT only (configurations with bonus questions). */
export const BONUS_COLUMN = 'is_bonus' as const;
export const TEMPLATE_COLUMNS = [...BASE_COLUMNS, BONUS_COLUMN] as const;
/** Accepted for compatibility but never applied (reported as warnings). */
const IGNORED_COLUMNS = ['marks', 'negative_marks'] as const;
/** No longer part of the format; a filled value is an error (bonus / section placement is never guessed). */
const RETIRED_COLUMNS = ['section'] as const;
const ALL_COLUMNS = [...TEMPLATE_COLUMNS, ...IGNORED_COLUMNS, ...RETIRED_COLUMNS] as const;
type Col = (typeof ALL_COLUMNS)[number];
const REQUIRED_COLUMNS = ['exam', 'subject', 'question', 'question_type', 'correct_answer'];
export const MAX_ROWS = 2000;
export const MAX_FILE_BYTES = 3 * 1024 * 1024;
const MAX_SHEETS = 20;
const MAX_TEXT = 20000;
const MAX_URL = 1000;
/** Marks the template's example rows; a row that still carries it is refused. */
export const EXAMPLE_MARK = '[EXAMPLE – DELETE THIS ROW]';

export type TsType = 'objective' | 'multiple' | 'numerical';
export type IssueCode =
  | 'MISSING_REQUIRED' | 'WRONG_EXAM' | 'UNSUPPORTED_TYPE' | 'INVALID_ANSWER' | 'INVALID_OPTIONS' | 'INVALID_SUBJECT'
  | 'TOPIC_WITHOUT_CHAPTER' | 'ARCHIVED_CHAPTER' | 'ARCHIVED_TOPIC' | 'INVALID_BONUS' | 'DUPLICATE_IN_FILE' | 'DUPLICATE_IN_SERIES'
  | 'INVALID_URL' | 'INVALID_DIFFICULTY' | 'RETIRED_COLUMN' | 'EXAMPLE_ROW' | 'TOO_LONG' | 'FILE' | 'OTHER';
export interface RowIssue { sheet?: string; row: number; column?: string; message: string; code?: IssueCode }
export interface Sheet { name: string; rows: string[][] }
export interface ImportRow {
  sheet: string;
  row: number;                // spreadsheet row number (header = 1)
  subjectId: number;
  subjectName: string;
  /** Exam-pattern placement derived from subject + type (+ is_bonus); BONUS for bonus rows. Never typed by the admin. */
  sectionKey: string | null;
  sectionName: string;
  isBonus: boolean;
  bonusLabel: string | null;  // BITSAT bonus group (Physics, Chemistry, …)
  /** Existing library chapter, or null (subject-level question, or a NEW chapter: see chapterRef). */
  chapterId: number | null;
  /** Key of a chapter created by this import (null when existing or none). */
  chapterRef: string | null;
  chapterName: string | null;
  chapterIsNew: boolean;
  topicId: number | null;
  topicRef: string | null;
  topicName: string | null;
  topicIsNew: boolean;
  type: TsType;
  question: string;           // stored content (image appended when given)
  options: [string, string, string, string] | null;
  correct: string;            // A | A,C | 25 | 2.4..2.6
  explanation: string;
  difficulty: 'Low' | 'Medium' | 'High';
  imageUrl: string | null;
  solutionImageUrl: string | null;
}
export interface SectionCount { sectionKey: string | null; name: string; subjectId: number | null; imported: number; configured: number | null; types: Record<string, number>; bonus: boolean }
export interface NewChapter { ref: string; subjectId: number; subjectName: string; name: string; rows: number }
export interface NewTopic { ref: string; chapterId: number | null; chapterRef: string | null; chapterName: string; subjectName: string; name: string; rows: number }
export interface DuplicateIssue { sheet?: string; row: number; kind: 'IN_FILE' | 'IN_SERIES'; duplicateOf: string; existingQuestionId: number | null }
export interface ImportAnalysis {
  batchId: string;
  category: { key: string; name: string };
  configuration: { state: string; lifecycle: string | null; patternId: number | null; patternName: string | null; bonusEnabled: boolean; bonusCount: number };
  seriesId: number | null;
  sheets: string[];
  totalRows: number;
  validRows: number;
  failedRows: number;
  duplicateRows: number;
  errors: RowIssue[];
  warnings: RowIssue[];
  rows: ImportRow[];          // valid rows only
  bySection: SectionCount[];
  bySubject: Record<string, number>;
  byType: Record<string, number>;
  byChapter: Array<{ subjectName: string; chapterName: string; isNew: boolean; count: number }>;
  byTopic: Array<{ subjectName: string; chapterName: string; topicName: string; isNew: boolean; count: number }>;
  withoutChapter: number;
  newChapters: NewChapter[];
  newTopics: NewTopic[];
  bonusCount: number;
  duplicates: DuplicateIssue[];
  issueCounts: Partial<Record<IssueCode, number>>;
  fullMockReady: boolean;     // every configured part (and the bonus) has exactly its configured count
  alreadyImported: ImportBatch | null;
}
export interface ImportLease { owner: string; pid: number; host: string; op: 'commit' | 'rollback'; claimedAt: string; expiresAt: string }

export interface ImportBatch {
  batchId: string;
  categoryKey: string;
  patternId: number | null;
  seriesId: number;
  testId: number | null;
  fileName: string;
  questionIds: number[];
  /** Library entries this import created. */
  createdChapterIds?: number[];
  createdTopicIds?: number[];
  rows: number;
  /**
   * Import journal state. PENDING is written before any data and becomes COMMITTED in one atomic
   * write after the last step (the commit point). A PENDING record that is not this import's own
   * (crash, killed process, restart) is rolled back by recovery and becomes ROLLED_BACK; the record
   * is kept as the audit trail. COMMITTED_TEST_NOT_UPDATED is a historical value.
   */
  status: 'PENDING' | 'COMMITTED' | 'COMMITTED_TEST_NOT_UPDATED' | 'ROLLED_BACK' | 'ROLLBACK_FAILED';
  /** Unique id of this import attempt; every record it creates carries it. Absent on older batches. */
  importId?: string;
  /**
   * Exclusive processing lease: the one process instance allowed to commit or roll back this import.
   * Claimed / renewed / released only inside the journal store's locked read-modify-write (cross-process
   * lock file), so two processes can never both hold it. Cleared when the import is finished.
   */
  lease?: ImportLease | null;
  /** false between the commit point and the refresh of mirrored (migrated) tests; recovery finishes it. */
  mirrorsSynced?: boolean;
  target?: string;
  note: string | null;
  createdAt: string;
  createdBy: string;
  committedAt?: string;
  rolledBackAt?: string;
  rollbackReason?: string;
  rollbackErrors?: string[];
}

// ---------------------------------------------------------------------------------------------- zip
const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b: Buffer) { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

/** Reads the named entries of a zip archive (stored / deflate only), with size limits. */
function readZip(buf: Buffer, wanted: (name: string) => boolean): Map<string, Buffer> {
  const MAX_ENTRY = 25 * 1024 * 1024, MAX_TOTAL = 60 * 1024 * 1024;
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('The file is not a valid .xlsx workbook.');
  const count = buf.readUInt16LE(eocd + 10), cdOffset = buf.readUInt32LE(eocd + 16);
  if (count > 500) throw new Error('The workbook has too many parts.');
  if (cdOffset === 0xffffffff) throw new Error('Zip64 workbooks are not supported.');
  const out = new Map<string, Buffer>();
  let p = cdOffset, total = 0;
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new Error('The workbook is damaged (central directory).');
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28), elen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), loff = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    p += 46 + nlen + elen + clen;
    if (!wanted(name)) continue;
    if (usize > MAX_ENTRY || (total += usize) > MAX_TOTAL) throw new Error('The workbook is too large when unpacked.');
    if (loff + 30 > buf.length || buf.readUInt32LE(loff) !== 0x04034b50) throw new Error('The workbook is damaged (local header).');
    const start = loff + 30 + buf.readUInt16LE(loff + 26) + buf.readUInt16LE(loff + 28);
    const data = buf.subarray(start, start + csize);
    if (data.length !== csize) throw new Error('The workbook is damaged (truncated).');
    if (method === 0) out.set(name, Buffer.from(data));
    else if (method === 8) out.set(name, zlib.inflateRawSync(data, { maxOutputLength: MAX_ENTRY }));
    else throw new Error('The workbook uses an unsupported compression method.');
  }
  return out;
}

function writeZip(files: Array<[string, string]>): Buffer {
  const locals: Buffer[] = [], centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of files) {
    const data = Buffer.from(text, 'utf8'), nameB = Buffer.from(name, 'utf8'), crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(0, 8);
    lh.writeUInt32LE(0x00210000, 10); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(nameB.length, 26); lh.writeUInt16LE(0, 28);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(0, 10);
    ch.writeUInt32LE(0x00210000, 12); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(nameB.length, 28); ch.writeUInt32LE(offset, 42);
    locals.push(lh, nameB, data); centrals.push(ch, nameB);
    offset += 30 + nameB.length + data.length;
  }
  const cd = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

// ---------------------------------------------------------------------------------------------- xlsx
const xmlDecode = (s: string) => s.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (_m, e: string) =>
  e === 'amp' ? '&' : e === 'lt' ? '<' : e === 'gt' ? '>' : e === 'quot' ? '"' : e === 'apos' ? "'" : String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)));
const xmlEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
const textOf = (xml: string) => { let s = ''; for (const m of xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t(?:\s[^>]*)?\/>/g)) s += xmlDecode(m[1] || ''); return s; };
const colIndex = (ref: string) => { let n = 0; for (const ch of ref.replace(/\d+$/, '')) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };
/** Excel stores 0.3 as 0.29999999999999999: shorten binary-float noise, keep the value. */
const tidyNumber = (v: string) => { const n = Number(v); return Number.isFinite(n) && /e|\.\d{12,}/i.test(v) ? String(Number(n.toPrecision(15))) : v; };
const attr = (tag: string, name: string) => { const m = tag.match(new RegExp(`\\b${name}="([^"]*)"`)); return m ? xmlDecode(m[1]) : null; };

function sheetRows(sheet: string, shared: string[], budget: { rows: number }): string[][] {
  const rows: string[][] = [];
  for (const rm of sheet.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const r = Number(rm[1].match(/\br="(\d+)"/)?.[1] || rows.length + 1) - 1;
    if (r >= MAX_ROWS + 50 || ++budget.rows > MAX_ROWS + 200) throw new Error(`At most ${MAX_ROWS} question rows per file.`);
    const cells: string[] = [];
    for (const cm of (rm[2] || '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1], body = cm[2] || '';
      const ref = attrs.match(/\br="([A-Z]+\d+)"/)?.[1];
      const ci = ref ? colIndex(ref) : cells.length;
      if (ci > 60) continue;
      const t = attrs.match(/\bt="([^"]+)"/)?.[1] || 'n';
      const v = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
      let val = '';
      if (t === 's') val = shared[Number(v)] ?? '';
      else if (t === 'inlineStr') val = textOf(body);
      else if (t === 'b') val = v === '1' ? 'TRUE' : 'FALSE';
      else if (t === 'e') val = '';
      else val = v !== undefined ? (t === 'str' ? xmlDecode(v) : tidyNumber(xmlDecode(v))) : '';
      cells[ci] = val;
    }
    rows[r] = Array.from(cells, (c) => c ?? '');
  }
  return Array.from(rows, (r) => r ?? []);
}

/** Every worksheet of an .xlsx (workbook order) as rows of cell text; the "Instructions" sheet is skipped. */
export function readXlsxSheets(buf: Buffer): Sheet[] {
  const z = readZip(buf, (n) => /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/[^/]+\.xml)$/.test(n) || n === '[Content_Types].xml');
  const wb = z.get('xl/workbook.xml')?.toString('utf8');
  if (!wb) throw new Error('The file is not an Excel workbook (.xlsx).');
  const rels = [...(z.get('xl/_rels/workbook.xml.rels')?.toString('utf8') || '').matchAll(/<Relationship\b[^>]*>/g)].map((m) => m[0]);
  const shared = [...(z.get('xl/sharedStrings.xml')?.toString('utf8') || '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1]));
  const defs = [...wb.matchAll(/<sheet\b[^>]*>/g)].map((m) => m[0]);
  if (defs.length > MAX_SHEETS + 1) throw new Error(`The workbook has more than ${MAX_SHEETS} sheets.`);
  const out: Sheet[] = [];
  const budget = { rows: 0 };
  defs.forEach((tag, i) => {
    const name = attr(tag, 'name') || `Sheet${i + 1}`;
    if (key(name) === 'instructions' || attr(tag, 'state') === 'hidden' || attr(tag, 'state') === 'veryHidden') return;
    const rid = attr(tag, 'r:id');
    const rel = rid ? rels.find((r) => r.includes(`Id="${rid}"`)) : null;
    const target = (rel?.match(/Target="([^"]+)"/)?.[1] || `worksheets/sheet${i + 1}.xml`).replace(/^\/?xl\//, '').replace(/^\//, '');
    const xml = z.get(`xl/${target}`)?.toString('utf8');
    if (!xml) throw new Error(`Worksheet "${name}" could not be read.`);
    out.push({ name, rows: sheetRows(xml, shared, budget) });
  });
  if (!out.length) throw new Error('The workbook has no question sheet.');
  return out;
}

const sheetName = (s: string) => s.replace(/[[\]:*?/\\]/g, ' ').slice(0, 31).trim() || 'Sheet';
function sheetXml(rows: string[][], widths: number[]) {
  const colName = (c: number) => { let s = ''; for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
  const body = rows.map((cells, r) => `<row r="${r + 1}">${cells.map((v, c) => `<c r="${colName(c)}${r + 1}" t="inlineStr"><is><t xml:space="preserve">${xmlEsc(v)}</t></is></c>`).join('')}</row>`).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${body}</sheetData></worksheet>`;
}

const WIDTH: Record<string, number> = { exam: 12, subject: 20, chapter: 28, topic: 24, question: 60, question_type: 14, option_a: 24, option_b: 24, option_c: 24, option_d: 24, correct_answer: 16, explanation: 40, difficulty: 12, image_url: 30, solution_image_url: 30, is_bonus: 10 };

/** Template workbook: ONE "Questions" sheet (header + example rows) and an "Instructions" sheet. */
export function buildTemplateXlsx(columns: readonly string[], examples: string[][], help: string[][]): Buffer {
  const W = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const all = [
    { name: 'Questions', xml: sheetXml([[...columns], ...examples], columns.map((c) => WIDTH[c] || 16)) },
    { name: 'Instructions', xml: sheetXml(help, [30, 120]) },
  ];
  return writeZip([
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${all.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`],
    ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="${W}" xmlns:r="${R}"><sheets>${all.map((s, i) => `<sheet name="${xmlEsc(sheetName(s.name))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${all.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${R}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`],
    ...all.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, s.xml] as [string, string]),
  ]);
}

/** CSV template: header row + example rows. */
export function buildTemplateCsv(columns: readonly string[], examples: string[][]): string {
  const q = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  return '\ufeff' + [[...columns], ...examples].map((r) => r.map(q).join(',')).join('\r\n') + '\r\n';
}

// ---------------------------------------------------------------------------------------------- reading
const key = (s: unknown) => libKey(s);
const plain = (html: unknown) => String(html ?? '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim().toLowerCase();
const htmlAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function readUploadSheets(fileName: string, buf: Buffer): Sheet[] {
  if (buf.length === 0) throw new Error('The file is empty.');
  if (buf.length > MAX_FILE_BYTES) throw new Error(`The file is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB.`);
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.xlsx')) {
    if (buf.length < 4 || buf.readUInt32LE(0) !== 0x04034b50) throw new Error('The file is not a valid .xlsx workbook.');
    return readXlsxSheets(buf);
  }
  if (lower.endsWith('.csv')) {
    const parsed = parseCsv(buf.toString('utf8').replace(/^\ufeff/, ''));
    if (!parsed.ok) throw new Error(`CSV could not be read: ${parsed.error}`);
    if (parsed.csv.rows.length > MAX_ROWS + 50) throw new Error(`At most ${MAX_ROWS} question rows per file.`);
    return [{ name: 'CSV', rows: [parsed.csv.headers, ...parsed.csv.rows] }];
  }
  throw new Error('Upload an .xlsx or .csv file (old .xls files: save as .xlsx first).');
}

// duplicate identity: lib/db/question-identity.ts (shared with the question-bank writer)
export { normText, duplicateKey };

// ---------------------------------------------------------------------------------------------- context
export interface Ctx {
  cat: ExamCategory;
  config: ReturnType<typeof configurationOf>;
  /** Other built-in streams of this exam (for the stream message). */
  otherStreams: Array<{ id: number; name: string; sectionNames: string[] }>;
  subjects: Array<{ id: number; name: string }>;
  /** Chapter Library (every chapter / topic master with its exam scope). */
  library: LibChapter[];
  /** Target series (null in the create-series wizard, before the series exists). */
  seriesId: number | null;
  /** duplicateKey -> existing question of the target series. */
  seriesBank: Map<string, { id: number; active: boolean }>;
  courseIds: number[];         // courses of the target series (chapter preference)
  /** The series' own course: the question bank requires each subject to be assigned to it. */
  seriesCourse: { id: number; title: string } | null;
}

/** Patterns a category may use: its default configuration and the other built-in streams of the same exam. */
export function categoryPatternIds(cat: ExamCategory): number[] {
  const cfg = configurationOf(cat);
  if (!cfg.pattern) return [];
  return [cfg.pattern.id, ...(cfg.pattern.alternatives || []).map((a: any) => Number(a.id))];
}

export function buildContext(categoryKey: string, opts: { courseIds?: number[]; patternId?: number | null; seriesId?: number | null; seriesCourseId?: number | null } = {}): Ctx | null {
  const cats = listCategories();
  const cat = cats.find((c) => c.key === categoryKey);
  if (!cat) return null;
  const allowed = categoryPatternIds(cat);
  const pid = opts.patternId && allowed.includes(Number(opts.patternId)) ? Number(opts.patternId) : cat.defaultPatternId;
  const config = configurationOf({ ...cat, defaultPatternId: pid });
  const patterns = readPatterns();
  const otherStreams = allowed.filter((id) => id !== pid).map((id) => patterns.find((p) => Number(p.id) === id)).filter(Boolean).map((p) => ({ id: p!.id, name: p!.name, sectionNames: p!.sections.map((s) => s.name) }));
  const questions = readQuestionsFromDb();
  const seriesId = opts.seriesId ? Number(opts.seriesId) : null;
  const seriesBank = new Map<string, { id: number; active: boolean }>();
  if (seriesId) {
    for (const q of questions) {
      if (Number(q.testSeriesId) !== seriesId) continue;
      const opt = q.questionType === 'numerical' ? null : [q.optionA, q.optionB, q.optionC, q.optionD];
      const k = duplicateKey(Number(q.subjectId), q.questionType, q.questionContent, opt);
      const prev = seriesBank.get(k);
      if (!prev || (!prev.active && q.isActive !== false)) seriesBank.set(k, { id: Number(q.id), active: q.isActive !== false });
    }
  }
  return {
    cat, config, otherStreams,
    subjects: readSubjectsFromDb().map((s: any) => ({ id: Number(s.id), name: String(s.subjectName) })),
    library: readLibrary({ categories: cats, questions }).chapters,
    seriesId, seriesBank, courseIds: opts.courseIds || [],
    seriesCourse: Number(opts.seriesCourseId) > 0
      ? { id: Number(opts.seriesCourseId), title: String(readJsonArraySafe<any>('courses.json').find((c) => Number(c.id) === Number(opts.seriesCourseId))?.title || `Course #${opts.seriesCourseId}`) }
      : null,
  };
}

const usable = (ctx: Ctx) => (ctx.config.pattern && ctx.config.state !== 'ARCHIVED' ? ctx.config.pattern : null);
const TYPE_LABEL: Record<TsType, string> = { objective: 'MCQ', multiple: 'MSQ', numerical: 'NUMERICAL' };
const baseName = (sectionName: string) => sectionName.split(' — ')[0];
const bonusOn = (ctx: Ctx) => !!usable(ctx)?.bonus?.enabled;

/** Columns of this exam's template (is_bonus only where the configuration has bonus questions). */
export function templateColumns(ctx: Ctx): string[] {
  return bonusOn(ctx) ? [...TEMPLATE_COLUMNS] : [...BASE_COLUMNS];
}
/** Subjects of the exam configuration, in pattern order (or every subject when there is none). */
export function examSubjects(ctx: Ctx): string[] {
  const p = usable(ctx);
  return p ? [...new Set((p.sections as any[]).map((s) => baseName(s.name)))] : ctx.subjects.map((s) => s.name);
}
/** Question types the exam configuration uses. No configuration: MCQ and NUMERICAL. */
export function allowedTypes(ctx: Ctx): TsType[] {
  const p = usable(ctx);
  if (!p) return ['objective', 'numerical'];
  return (['objective', 'numerical', 'multiple'] as TsType[]).filter((t) => (p.sections as any[]).some((s) => s.questionTypes.includes(t)));
}

/** Example rows (clearly marked, refused if left in): subject only, subject + chapter, + topic, numerical, bonus. */
export function templateExamples(ctx: Ctx): string[][] {
  const cols = templateColumns(ctx);
  const subjects = examSubjects(ctx);
  const types = allowedTypes(ctx);
  const subj = (i: number) => subjects[Math.min(i, subjects.length - 1)] || 'Physics';
  const row = (r: { subject: string; chapter?: string; topic?: string; type: TsType; bonus?: boolean; note: string }) => {
    const num = r.type === 'numerical';
    const v: Record<string, string> = {
      exam: ctx.cat.name, subject: r.subject, chapter: r.chapter || '', topic: r.topic || '',
      question: `${EXAMPLE_MARK} ${num ? 'Example: the value of \\(2^5\\) is ____.' : 'Example: which of these is a vector quantity?'} (${r.note})`,
      question_type: TYPE_LABEL[r.type], option_a: num ? '' : 'Mass', option_b: num ? '' : 'Speed', option_c: num ? '' : 'Velocity', option_d: num ? '' : 'Energy',
      correct_answer: num ? '32' : 'C', explanation: 'Optional explanation.', difficulty: 'Medium', image_url: '', solution_image_url: '', is_bonus: r.bonus ? 'YES' : 'NO',
    };
    return cols.map((c) => v[c] ?? '');
  };
  const out = [
    row({ subject: subj(0), type: 'objective', note: 'subject only: no chapter, no topic' }),
    row({ subject: subj(1), chapter: 'Example chapter (replace with your chapter)', type: types.includes('numerical') ? 'numerical' : 'objective', note: 'with a chapter' }),
    row({ subject: subj(2), chapter: 'Example chapter (replace with your chapter)', topic: 'Example topic (replace with your topic)', type: 'objective', note: 'with a chapter and a topic' }),
  ];
  if (bonusOn(ctx)) {
    const d = (usable(ctx)!.bonus.distribution as any[]).find((x) => Number(x.count) > 0);
    out.push(row({ subject: d?.label || subj(0), type: 'objective', bonus: true, note: 'a bonus question: is_bonus YES' }));
  }
  return out;
}

/** Instructions sheet for the template (only values that exist; nothing invented). */
export function templateHelp(ctx: Ctx): string[][] {
  const p = usable(ctx);
  const types = allowedTypes(ctx);
  const rows: string[][] = [
    ['10Q Challenge question import', `Exam: ${ctx.cat.name}. One question per row on the "Questions" sheet, all subjects on the same sheet (separate sheets per subject also work). Keep the header row exactly as it is.`],
    ['Before uploading', `Delete the example rows (they start with ${EXAMPLE_MARK}); a file that still contains one is refused.`],
    ['Configuration', p ? `${p.name} (version ${p.version}, ${String(p.lifecycle || '').replace(/_/g, ' ').toLowerCase()}). Marks, negative marks, duration and question counts come from this configuration only.` : `${ctx.cat.name} has no exam configuration.`],
    ['', ''],
    ['Column', 'Rule'],
    ['exam', `Required. "${ctx.cat.name}" on every row.`],
    ['subject', `Required. One of: ${examSubjects(ctx).join(', ')}. If empty, the sheet name is used.`],
    ['chapter', 'Optional. Leave empty for a subject-level question. Chapters are matched to the Chapter Library by name (capitals and extra spaces do not matter); a chapter that is not in the library yet is created when you confirm the import.'],
    ['topic', 'Optional. Needs a chapter on the same row. Matched to the topics of that chapter, or created on import.'],
    ['question', 'Required. Plain text, simple HTML or LaTeX between \\( and \\). Unicode (Hindi, mathematical symbols) is kept as typed.'],
    ['question_type', `Required. ${types.map((t) => TYPE_LABEL[t]).join(' or ')}. ${types.includes('multiple') ? 'MSQ: one or more correct options.' : 'MSQ is not used by this exam.'}`],
    ['option_a … option_d', `All four required for MCQ${types.includes('multiple') ? ' and MSQ' : ''}; leave empty for NUMERICAL.`],
    ['correct_answer', `Required. MCQ: A, B, C or D.${types.includes('multiple') ? ' MSQ: letters separated by commas (A,C).' : ''}${types.includes('numerical') ? (p?.marking?.rules?.some((x: any) => x.questionType === 'numerical' && x.integerOnly) ? ' NUMERICAL: a whole number (for example 25).' : ' NUMERICAL: a number, or a range written 2.4..2.6.') : ''}`],
    ['explanation', 'Optional. Shown with the solution after the test.'],
    ['difficulty', 'Optional: Easy, Medium or Hard (empty = Medium).'],
    ['image_url / solution_image_url', 'Optional. One https:// link to an image shown under the question / the explanation.'],
  ];
  if (bonusOn(ctx)) {
    const b = p!.bonus;
    rows.push(['is_bonus', `Optional: YES for a bonus question, NO or empty for a main question. ${b.questionCount} bonus questions in a full mock: ${(b.distribution as any[]).filter((d) => Number(d.count) > 0).map((d) => `${d.label} ${d.count}`).join(', ')}; no bonus questions in other subjects. Bonus questions are MCQ and go into a full mock only.`]);
  }
  rows.push(['marks / negative_marks', 'Do not add these columns: scoring always comes from the exam configuration. If present they are ignored and reported.']);
  if (p) {
    rows.push(['', ''], ['Full mock pattern', 'Question counts of one complete full mock (from the configuration):']);
    for (const s of p.sections as any[]) rows.push([`  ${s.name}`, `${s.questionCount} × ${s.questionTypes.map((t: TsType) => TYPE_LABEL[t] || t).join(' / ')}${s.subjectId ? '' : ' — NO SUBJECT LINKED YET: create the subject under Academic → Subjects first'}`]);
    if ((p.sections as any[]).some((s) => / — Section [AB]/.test(s.name))) rows.push(['  JEE Main sections', 'You do not choose the section: MCQ questions count toward Section A and NUMERICAL questions toward Section B of their subject.']);
    if (p.bonus?.enabled) rows.push([`  Bonus`, `${p.bonus.questionCount} (is_bonus YES)`]);
    if (ctx.otherStreams.length) rows.push(['Stream', `This configuration is one stream; ${ctx.otherStreams.map((o) => o.name).join(', ')} is a separate configuration. Questions of the other stream are refused.`]);
  }
  const lib = ctx.library.filter((c) => c.examKey === ctx.cat.key && !c.archived);
  if (lib.length) {
    rows.push(['', ''], ['Chapter Library', `Existing ${ctx.cat.name} chapters (reuse these names to reuse the chapter):`]);
    for (const s of ctx.subjects) { const names = [...new Set(lib.filter((c) => c.subjectId === s.id).map((c) => c.name))]; if (names.length) rows.push([`  ${s.name}`, names.slice(0, 80).join(' | ')]); }
  }
  rows.push(['', ''], ['Limits', `At most ${MAX_ROWS} rows, ${MAX_SHEETS} sheets and ${MAX_FILE_BYTES / 1024 / 1024} MB per file. A file is imported completely or not at all, and the same file cannot be imported twice into one series.`]);
  return rows;
}

// ---------------------------------------------------------------------------------------------- analysis
function parseType(v: string): TsType | null {
  const k = key(v);
  if (['mcq', 'single', 'singlecorrect', 'objective', 'scq'].includes(k)) return 'objective';
  if (['msq', 'multiple', 'multiplecorrect', 'mcqmultiple'].includes(k)) return 'multiple';
  if (['numerical', 'numeric', 'integer', 'nat', 'integertype'].includes(k)) return 'numerical';
  return null;
}
function parseBonus(v: string): boolean | null | 'invalid' {
  const k = key(v);
  if (!k) return null;
  if (['yes', 'y', 'true', '1', 'bonus'].includes(k)) return true;
  if (['no', 'n', 'false', '0'].includes(k)) return false;
  return 'invalid';
}
const NUM = /^-?\d+(\.\d+)?$/;
const URL_RE = /^https:\/\/[^\s"'<>`\\]+$/i;
const STREAM_WORDS = new Set(['mathematics', 'maths', 'math', 'biology', 'bio']);

export function analyse(sheets: Sheet[], ctx: Ctx): ImportAnalysis {
  const errors: RowIssue[] = [], warnings: RowIssue[] = [], rows: ImportRow[] = [];
  const pattern = usable(ctx);
  const sections: any[] = pattern ? pattern.sections : [];
  const bonus = pattern?.bonus?.enabled ? pattern.bonus : null;
  const types = allowedTypes(ctx);
  const fileKeys = new Map<string, string>();
  const canonical: string[] = [];
  const dupRows = new Set<string>(), failedRows = new Set<string>();
  const duplicates: DuplicateIssue[] = [];
  const newChapters = new Map<string, NewChapter>(), newTopics = new Map<string, NewTopic>();
  let total = 0;
  const multiSheet = sheets.length > 1;
  const subjectName = (id: number) => ctx.subjects.find((x) => x.id === id)?.name || `Subject #${id}`;

  for (const sh of sheets) {
    const raw = sh.rows;
    const headerIdx = raw.findIndex((r) => r.some((c) => String(c).trim()));
    if (headerIdx < 0) { if (!multiSheet) errors.push({ sheet: sh.name, row: 0, message: 'The file has no header row.', code: 'FILE' }); continue; }
    const header = raw[headerIdx].map((h) => String(h).trim().toLowerCase().replace(/[\s-]+/g, '_'));
    const col = new Map<string, number>(); header.forEach((h, i) => { if (h && !col.has(h)) col.set(h, i); });
    const missing = REQUIRED_COLUMNS.filter((c) => !col.has(c));
    const dupCols = header.filter((h, i) => h && header.indexOf(h) !== i);
    if (missing.length || dupCols.length) {
      if (missing.length) errors.push({ sheet: sh.name, row: headerIdx + 1, message: `Missing required column(s): ${missing.join(', ')}. Download the template for the exact header row.`, code: 'FILE' });
      if (dupCols.length) errors.push({ sheet: sh.name, row: headerIdx + 1, message: `Duplicate column(s): ${[...new Set(dupCols)].join(', ')}.`, code: 'FILE' });
      continue;
    }
    const unknown = header.filter((h) => h && !(ALL_COLUMNS as readonly string[]).includes(h));
    if (unknown.length) warnings.push({ sheet: sh.name, row: headerIdx + 1, message: `Column(s) not in the template are ignored: ${unknown.join(', ')}.` });
    if (col.has('section')) warnings.push({ sheet: sh.name, row: headerIdx + 1, column: 'section', message: 'The section column is no longer used and must stay empty. Subjects and question types decide the exam pattern placement; BITSAT bonus questions use is_bonus.' });
    if (col.has(BONUS_COLUMN) && !bonus) warnings.push({ sheet: sh.name, row: headerIdx + 1, column: BONUS_COLUMN, message: `${ctx.cat.name} has no bonus questions: is_bonus must be empty or NO.` });
    const get = (r: string[], c: string) => { const i = col.get(c); return i === undefined ? '' : String(r[i] ?? '').trim(); };
    const sheetSubject = ['questions', 'sheet1', 'csv', 'bonus'].includes(key(sh.name)) ? '' : sh.name;
    const sheetIsBonus = key(sh.name) === 'bonus';

    for (let i = headerIdx + 1; i < raw.length; i++) {
      const r = raw[i] || [];
      if (!r.some((c) => String(c ?? '').trim())) continue;
      total++;
      const rowNo = i + 1;
      const rid = `${sh.name}|${rowNo}`;
      if (total > MAX_ROWS) { errors.push({ sheet: sh.name, row: rowNo, message: `At most ${MAX_ROWS} question rows per file; split the file.`, code: 'FILE' }); break; }
      const before = errors.length;
      const e = (column: string, message: string, code: IssueCode) => { errors.push({ sheet: sh.name, row: rowNo, column, message, code }); failedRows.add(rid); };
      const v = Object.fromEntries(ALL_COLUMNS.map((c) => [c, get(r, c)])) as Record<Col, string>;
      if (!v.subject && sheetSubject) v.subject = sheetSubject;
      if (!v.is_bonus && sheetIsBonus) v.is_bonus = 'YES';
      canonical.push([sh.name, ...ALL_COLUMNS.map((c) => v[c])].join('\u0001'));
      for (const c of ALL_COLUMNS) if (v[c].length > MAX_TEXT) e(c, `Longer than ${MAX_TEXT} characters.`, 'TOO_LONG');
      if (v.question.includes(EXAMPLE_MARK)) e('question', 'This is an example row from the template. Delete it before uploading.', 'EXAMPLE_ROW');
      if (v.section) e('section', `The section column is no longer used (got "${v.section}"). Leave it empty: ${bonus ? 'mark bonus questions with is_bonus YES; ' : ''}${sections.some((s) => / — Section [AB]/.test(s.name)) ? 'MCQ and NUMERICAL questions go to Section A and Section B automatically; ' : ''}the subject decides the rest.`, 'RETIRED_COLUMN');

      // exam
      if (!v.exam) e('exam', 'Required.', 'MISSING_REQUIRED');
      else if (![ctx.cat.name, ctx.cat.key, ...ctx.cat.examTags].some((x) => key(x) === key(v.exam))) e('exam', `"${v.exam}" is not ${ctx.cat.name}. Every row must belong to the exam selected for this import.`, 'WRONG_EXAM');

      // question type (only the types the exam configuration uses)
      let type = parseType(v.question_type);
      if (!v.question_type) e('question_type', 'Required.', 'MISSING_REQUIRED');
      else if (!type) e('question_type', `"${v.question_type}" is not a question type. Use ${types.map((t) => TYPE_LABEL[t]).join(' or ')}.`, 'UNSUPPORTED_TYPE');
      else if (!types.includes(type)) { e('question_type', `${TYPE_LABEL[type]} questions are not used by ${pattern ? `the ${ctx.cat.name} configuration` : ctx.cat.name}. Use ${types.map((t) => TYPE_LABEL[t]).join(' or ')}.`, 'UNSUPPORTED_TYPE'); type = null; }

      // bonus flag
      const bonusFlag = parseBonus(v.is_bonus);
      const isBonus = bonusFlag === true;
      if (bonusFlag === 'invalid') e(BONUS_COLUMN, `Use YES or NO (got "${v.is_bonus}").`, 'INVALID_BONUS');
      else if (isBonus && !bonus) e(BONUS_COLUMN, `${ctx.cat.name} has no bonus questions; leave is_bonus empty or NO.`, 'INVALID_BONUS');

      // subject → exam-pattern placement (derived, never typed)
      let subjectId: number | null = null, sectionKey: string | null = null, sectionName = '', bonusLabel: string | null = null;
      if (!v.subject) e('subject', 'Required (or name the sheet after the subject).', 'MISSING_REQUIRED');
      else if (sections.length) {
        let cand = sections.filter((s) => key(s.name) === key(v.subject) || key(s.key) === key(v.subject) || key(baseName(s.name)) === key(v.subject));
        if (!cand.length) cand = sections.filter((s) => s.subjectId && key(ctx.subjects.find((x) => x.id === Number(s.subjectId))?.name) === key(v.subject));
        const known = cand.length > 0;
        if (cand.length && type) {
          const t = cand.filter((s) => s.questionTypes.includes(type));
          if (!t.length) e('question_type', `${baseName(cand[0].name)} takes ${[...new Set(cand.flatMap((s) => s.questionTypes as TsType[]))].map((x) => TYPE_LABEL[x]).join(' / ')} questions only (got ${TYPE_LABEL[type]}).`, 'UNSUPPORTED_TYPE');
          cand = t;
        }
        if (known && !cand.length) { /* type error already reported */ }
        else if (cand.length === 1) {
          const s = cand[0];
          if (!s.subjectId) e('subject', `${ctx.cat.name} "${baseName(s.name)}" has no subject: create a subject named "${baseName(s.name)}" under Academic → Subjects first.`, 'INVALID_SUBJECT');
          else { subjectId = Number(s.subjectId); sectionKey = s.key; sectionName = s.name; }
        } else if (cand.length > 1) {
          if (type) e('subject', `"${v.subject}" covers several ${ctx.cat.name} subjects (${[...new Set(cand.map((s) => baseName(s.name)))].join(', ')}); write one of them.`, 'INVALID_SUBJECT');
        } else {
          if (STREAM_WORDS.has(key(v.subject)) && ctx.otherStreams.some((o) => o.sectionNames.some((nm) => key(baseName(nm)) === key(v.subject) || (key(v.subject).startsWith('math') && key(nm) === 'mathematics') || (key(v.subject) === 'bio' && key(nm) === 'biology')))) {
            e('subject', `${v.subject} belongs to the other stream. This test series uses "${pattern!.name}"; import ${v.subject} questions into a series of the other stream.`, 'INVALID_SUBJECT');
          } else e('subject', `"${v.subject}" is not a ${ctx.cat.name} subject. Use one of: ${examSubjects(ctx).join(', ')}.`, 'INVALID_SUBJECT');
        }
        if (isBonus && bonus && sectionKey) {
          const d = (bonus.distribution as any[]).find((x) => key(x.label) === key(baseName(sectionName)));
          if (!d || !(Number(d.count) > 0)) e(BONUS_COLUMN, `The ${ctx.cat.name} bonus has no ${baseName(sectionName)} questions (bonus: ${(bonus.distribution as any[]).filter((x) => Number(x.count) > 0).map((x) => `${x.label} ${x.count}`).join(', ')}).`, 'INVALID_BONUS');
          else if (type && type !== 'objective') e(BONUS_COLUMN, `Bonus questions are MCQ only (got ${TYPE_LABEL[type]}).`, 'INVALID_BONUS');
          else { bonusLabel = d.label; sectionKey = 'BONUS'; sectionName = `Bonus — ${d.label}`; }
        }
      } else {
        const s = ctx.subjects.filter((x) => key(x.name) === key(v.subject));
        if (s.length === 1) { subjectId = s[0].id; sectionName = s[0].name; }
        else e('subject', `Subject "${v.subject}" does not exist. Existing subjects: ${ctx.subjects.map((x) => x.name).join(', ')}.`, 'INVALID_SUBJECT');
      }

      // Same rule as the question bank: the subject must be assigned to the series' course.
      if (subjectId && ctx.seriesCourse && !isSubjectAssignedToCourse(ctx.seriesCourse.id, subjectId)) {
        e('subject', `${ctx.subjects.find((x) => x.id === subjectId)?.name || v.subject} is not assigned to course "${ctx.seriesCourse.title}", which this test series belongs to. Assign the subject to the course first (Academic → Courses).`, 'INVALID_SUBJECT');
      }

      // chapter / topic (optional; matched to the Chapter Library or created on import)
      const chapterText = cleanName(v.chapter), topicText = cleanName(v.topic);
      let chapterId: number | null = null, chapterRef: string | null = null, chapterName: string | null = null, chapterIsNew = false;
      let topicId: number | null = null, topicRef: string | null = null, topicName: string | null = null, topicIsNew = false;
      if (topicText && !chapterText) e('topic', `Topic "${topicText}" needs a chapter: fill the chapter column, or leave the topic empty.`, 'TOPIC_WITHOUT_CHAPTER');
      if (chapterText.length > MAX_NAME) e('chapter', `Chapter names are at most ${MAX_NAME} characters.`, 'TOO_LONG');
      if (topicText.length > MAX_NAME) e('topic', `Topic names are at most ${MAX_NAME} characters.`, 'TOO_LONG');
      if (chapterText && subjectId && chapterText.length <= MAX_NAME) {
        const m = matchChapter(ctx.library, ctx.cat.key, subjectId, chapterText, ctx.courseIds);
        if (m.kind === 'archived') e('chapter', `Chapter "${m.chapter.name}" is archived in the Chapter Library. Restore it there, or use another chapter.`, 'ARCHIVED_CHAPTER');
        else if (m.kind === 'existing') {
          chapterId = m.chapter.id; chapterName = m.chapter.name;
          if (topicText && topicText.length <= MAX_NAME) {
            const t = matchTopic(m.chapter, topicText);
            if (t.kind === 'archived') e('topic', `Topic "${t.topic.name}" is archived in the Chapter Library. Restore it there, or use another topic.`, 'ARCHIVED_TOPIC');
            else if (t.kind === 'existing') { topicId = t.topic.id; topicName = t.topic.name; }
            else { topicRef = `${chapterId}|${key(topicText)}`; topicIsNew = true; topicName = newTopics.get(topicRef)?.name || topicText; }
          }
        } else {
          chapterRef = `${subjectId}|${key(chapterText)}`; chapterIsNew = true; chapterName = newChapters.get(chapterRef)?.name || chapterText;
          if (topicText && topicText.length <= MAX_NAME) { topicRef = `${chapterRef}|${key(topicText)}`; topicIsNew = true; topicName = newTopics.get(topicRef)?.name || topicText; }
        }
      }

      // question / options / answer
      if (!v.question) e('question', 'Required.', 'MISSING_REQUIRED');
      const opts = [v.option_a, v.option_b, v.option_c, v.option_d] as [string, string, string, string];
      let correct = '';
      const ans = v.correct_answer.replace(/\s+/g, '');
      const integerOnly = !!pattern?.marking?.rules?.some((x: any) => x.questionType === 'numerical' && x.integerOnly);
      if (type === 'objective' || type === 'multiple') {
        opts.forEach((o, k) => { if (!o) e(`option_${'abcd'[k]}`, `Option ${'ABCD'[k]} is required for ${TYPE_LABEL[type!]} questions.`, 'MISSING_REQUIRED'); });
        const filled = opts.filter(Boolean).map(normText);
        if (filled.length === 4 && new Set(filled).size < 4) e('option_a', 'Two or more options are identical.', 'INVALID_OPTIONS');
        const letters = ans.toUpperCase().replace(/^OPTION/, '').split(/[,;/|]+/).filter(Boolean);
        if (!ans) e('correct_answer', 'Required.', 'MISSING_REQUIRED');
        else if (type === 'objective') { if (letters.length !== 1 || !/^[ABCD]$/.test(letters[0])) e('correct_answer', `MCQ needs exactly one of A, B, C, D (got "${v.correct_answer}").`, 'INVALID_ANSWER'); else correct = letters[0]; }
        else { const ok = letters.length >= 1 && letters.every((l) => /^[ABCD]$/.test(l)) && new Set(letters).size === letters.length; if (!ok) e('correct_answer', `MSQ needs one or more of A, B, C, D separated by commas (got "${v.correct_answer}").`, 'INVALID_ANSWER'); else correct = [...letters].sort().join(','); }
      } else if (type === 'numerical') {
        if (opts.some(Boolean)) e('option_a', 'NUMERICAL questions have no options: leave option_a … option_d empty.', 'INVALID_OPTIONS');
        const m = ans.match(/^(-?\d+(?:\.\d+)?)(?:\.\.(-?\d+(?:\.\d+)?))?$/);
        if (!ans) e('correct_answer', 'Required.', 'MISSING_REQUIRED');
        else if (!m) e('correct_answer', `NUMERICAL needs a number${integerOnly ? '' : ' (25) or a range written 2.4..2.6'} (got "${v.correct_answer}").`, 'INVALID_ANSWER');
        else if (integerOnly && (m[2] !== undefined || !/^-?\d+$/.test(m[1]))) e('correct_answer', `${ctx.cat.name} numerical answers are whole numbers (got "${v.correct_answer}").`, 'INVALID_ANSWER');
        else if (m[2] !== undefined && Number(m[1]) > Number(m[2])) e('correct_answer', 'The range start is greater than its end.', 'INVALID_ANSWER');
        else correct = m[2] !== undefined ? `${m[1]}..${m[2]}` : m[1];
      }

      const d = key(v.difficulty);
      const difficulty = !d || d === 'medium' ? 'Medium' : d === 'easy' || d === 'low' ? 'Low' : d === 'hard' || d === 'high' ? 'High' : null;
      if (!difficulty) e('difficulty', `Use Easy, Medium or Hard (got "${v.difficulty}").`, 'INVALID_DIFFICULTY');
      for (const c of ['image_url', 'solution_image_url'] as const) {
        if (!v[c]) continue;
        if (v[c].length > MAX_URL || !URL_RE.test(v[c])) e(c, 'Must be a single https:// link to an image.', 'INVALID_URL');
      }
      for (const c of IGNORED_COLUMNS) {
        if (!v[c]) continue;
        if (!NUM.test(v[c])) e(c, `Must be a number if given (got "${v[c]}").`, 'OTHER');
        else warnings.push({ sheet: sh.name, row: rowNo, column: c, message: `${c} ${v[c]} is ignored: marks come from the ${ctx.cat.name} configuration.` });
      }

      // duplicates: inside the file, and against the target series (other series are independent)
      const img = v.image_url && URL_RE.test(v.image_url) ? `<p><img src="${htmlAttr(v.image_url)}" alt="Question image" loading="lazy" /></p>` : '';
      if (subjectId && v.question && type) {
        const dk = duplicateKey(subjectId, type, v.question + img, type === 'numerical' ? null : opts);
        const at = multiSheet ? `sheet "${sh.name}" row ${rowNo}` : `row ${rowNo}`;
        if (fileKeys.has(dk)) { e('question', `Duplicate of ${fileKeys.get(dk)} in this file.`, 'DUPLICATE_IN_FILE'); dupRows.add(rid); duplicates.push({ sheet: sh.name, row: rowNo, kind: 'IN_FILE', duplicateOf: fileKeys.get(dk)!, existingQuestionId: null }); }
        else fileKeys.set(dk, at);
        const existing = ctx.seriesBank.get(dk);
        if (existing) { e('question', `Already in this test series as question #${existing.id}${existing.active ? '' : ' (inactive)'} (same subject, type, text and options).`, 'DUPLICATE_IN_SERIES'); dupRows.add(rid); duplicates.push({ sheet: sh.name, row: rowNo, kind: 'IN_SERIES', duplicateOf: `question #${existing.id}`, existingQuestionId: existing.id }); }
      }

      if (errors.length === before && subjectId && type && difficulty) {
        const simg = v.solution_image_url ? `<p><img src="${htmlAttr(v.solution_image_url)}" alt="Solution image" loading="lazy" /></p>` : '';
        if (chapterRef) { const nc = newChapters.get(chapterRef) || { ref: chapterRef, subjectId, subjectName: subjectName(subjectId), name: chapterName!, rows: 0 }; nc.rows++; newChapters.set(chapterRef, nc); }
        if (topicRef) { const nt = newTopics.get(topicRef) || { ref: topicRef, chapterId, chapterRef, chapterName: chapterName!, subjectName: subjectName(subjectId), name: topicName!, rows: 0 }; nt.rows++; newTopics.set(topicRef, nt); }
        rows.push({
          sheet: sh.name, row: rowNo, subjectId, subjectName: subjectName(subjectId), sectionKey, sectionName, isBonus: sectionKey === 'BONUS', bonusLabel,
          chapterId, chapterRef, chapterName, chapterIsNew, topicId, topicRef, topicName, topicIsNew,
          type, question: v.question + img, options: type === 'numerical' ? null : opts, correct,
          explanation: v.explanation + simg, difficulty, imageUrl: v.image_url || null, solutionImageUrl: v.solution_image_url || null,
        });
      }
    }
  }
  if (total === 0 && !errors.length) errors.push({ row: 1, message: 'The file has a header row but no question rows.', code: 'FILE' });

  const batchId = crypto.createHash('sha256').update(`${ctx.cat.key}\n${pattern?.id ?? ''}\n${canonical.join('\n')}`).digest('hex').slice(0, 32);
  const groups = new Map<string, SectionCount>();
  for (const s of sections) groups.set(s.key, { sectionKey: s.key, name: s.name, subjectId: s.subjectId ? Number(s.subjectId) : null, imported: 0, configured: Number(s.questionCount) || 0, types: {}, bonus: false });
  if (bonus) for (const d of bonus.distribution as any[]) if (Number(d.count) > 0) groups.set(`BONUS:${d.label}`, { sectionKey: 'BONUS', name: `Bonus — ${d.label}`, subjectId: d.subjectId ?? null, imported: 0, configured: Number(d.count), types: {}, bonus: true });
  const bySubject: Record<string, number> = {}, byType: Record<string, number> = {};
  const byChapter = new Map<string, { subjectName: string; chapterName: string; isNew: boolean; count: number }>();
  const byTopic = new Map<string, { subjectName: string; chapterName: string; topicName: string; isNew: boolean; count: number }>();
  let withoutChapter = 0;
  for (const r of rows) {
    // a new chapter / topic takes the name of its first row everywhere
    if (r.chapterRef) r.chapterName = newChapters.get(r.chapterRef)!.name;
    if (r.topicRef) r.topicName = newTopics.get(r.topicRef)!.name;
    const k = r.sectionKey === 'BONUS' ? `BONUS:${r.bonusLabel}` : r.sectionKey || `subject-${r.subjectId}`;
    const g = groups.get(k) || { sectionKey: r.sectionKey, name: r.sectionName, subjectId: r.subjectId, imported: 0, configured: null, types: {}, bonus: false };
    g.imported++; g.types[TYPE_LABEL[r.type]] = (g.types[TYPE_LABEL[r.type]] || 0) + 1; groups.set(k, g);
    bySubject[r.subjectName] = (bySubject[r.subjectName] || 0) + 1;
    byType[TYPE_LABEL[r.type]] = (byType[TYPE_LABEL[r.type]] || 0) + 1;
    if (!r.chapterName) { withoutChapter++; continue; }
    const ck = `${r.subjectId}|${r.chapterId ?? r.chapterRef}`;
    const c = byChapter.get(ck) || { subjectName: r.subjectName, chapterName: r.chapterName, isNew: r.chapterIsNew, count: 0 }; c.count++; byChapter.set(ck, c);
    if (r.topicName) {
      const tk = `${ck}|${r.topicId ?? r.topicRef}`;
      const t = byTopic.get(tk) || { subjectName: r.subjectName, chapterName: r.chapterName, topicName: r.topicName, isNew: r.topicIsNew, count: 0 }; t.count++; byTopic.set(tk, t);
    }
  }
  const issueCounts: Partial<Record<IssueCode, number>> = {};
  const rowsByCode = new Map<IssueCode, Set<string>>();
  for (const x of errors) { const c = x.code || 'OTHER'; const s = rowsByCode.get(c) || new Set<string>(); s.add(`${x.sheet}|${x.row}`); rowsByCode.set(c, s); }
  for (const [c, s] of rowsByCode) issueCounts[c] = s.size;
  const bySection = [...groups.values()];
  const bonusCount = rows.filter((r) => r.isBonus).length;
  const fullMockReady = !!pattern && errors.length === 0 && bySection.every((g) => g.configured !== null && g.imported === g.configured) && (!bonus || bonusCount === Number(bonus.questionCount));
  const usedChapters = new Set(rows.map((r) => r.chapterRef).filter(Boolean)), usedTopics = new Set(rows.map((r) => r.topicRef).filter(Boolean));
  return {
    batchId,
    category: { key: ctx.cat.key, name: ctx.cat.name },
    configuration: { state: ctx.config.state, lifecycle: pattern?.lifecycle ?? null, patternId: pattern?.id ?? null, patternName: pattern?.name ?? null, bonusEnabled: !!bonus, bonusCount: bonus ? Number(bonus.questionCount) : 0 },
    seriesId: ctx.seriesId,
    sheets: sheets.map((s) => s.name),
    totalRows: total, validRows: rows.length, failedRows: failedRows.size, duplicateRows: dupRows.size, errors, warnings, rows,
    bySection, bySubject, byType,
    byChapter: [...byChapter.values()].sort((a, b) => a.subjectName.localeCompare(b.subjectName) || a.chapterName.localeCompare(b.chapterName)),
    byTopic: [...byTopic.values()].sort((a, b) => a.subjectName.localeCompare(b.subjectName) || a.chapterName.localeCompare(b.chapterName) || a.topicName.localeCompare(b.topicName)),
    withoutChapter,
    newChapters: [...newChapters.values()].filter((c) => usedChapters.has(c.ref)),
    newTopics: [...newTopics.values()].filter((t) => usedTopics.has(t.ref)),
    bonusCount, duplicates, issueCounts, fullMockReady,
    alreadyImported: ctx.seriesId ? findBatch(batchId, ctx.seriesId) : null,
  };
}

/** Error report (CSV text) for download. */
export function errorReportCsv(a: Pick<ImportAnalysis, 'errors' | 'warnings'>): string {
  const q = (s: unknown) => `"${String(s ?? '').replace(/"/g, '""').replace(/^[=+\-@\t\r]/, "'$&")}"`;
  const lines = ['sheet,row,column,severity,problem,message', ...a.errors.map((x) => [x.sheet || '', x.row, x.column || '', 'ERROR', x.code || '', x.message].map(q).join(',')), ...a.warnings.map((x) => [x.sheet || '', x.row, x.column || '', 'WARNING', x.code || '', x.message].map(q).join(','))];
  return '\ufeff' + lines.join('\r\n') + '\r\n';
}

/** QuestionInput for the existing bank validator / writer. Marks are never set here. */
export function toQuestionInput(r: ImportRow, seriesId: number, examId: number | null, ids: { chapterId: number | null; topicId: number | null }, importId?: string): QuestionInput {
  const base: QuestionInput = {
    ...(importId ? { importId } : {}),
    questionType: r.type, testSeriesId: seriesId, subjectId: r.subjectId, chapterId: ids.chapterId,
    ...(ids.topicId ? { topicId: ids.topicId } : {}), ...(examId ? { examId } : {}),
    questionContent: r.question, explanation: r.explanation || undefined, difficulty: r.difficulty, isActive: true,
  };
  if (r.type === 'objective') return { ...base, optionA: r.options![0], optionB: r.options![1], optionC: r.options![2], optionD: r.options![3], correctOption: r.correct as any };
  if (r.type === 'multiple') return { ...base, optionA: r.options![0], optionB: r.options![1], optionC: r.options![2], optionD: r.options![3], correctOptions: r.correct.split(',') };
  const [from, to] = r.correct.includes('..') ? r.correct.split('..') : [r.correct, r.correct];
  return { ...base, rangeFrom: from, rangeTo: to, tolerance: '0' };
}

// ---------------------------------------------------------------------------------------------- batches
// Process-wide (globalThis is shared by every Next.js bundle of this process, incl. instrumentation).
const G = globalThis as unknown as { __tenqImportChain?: Promise<unknown>; __tenqImportsInFlight?: Set<string> };
/** Serialises commits and recovery in this (single) application instance. */
export function withImportLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = (G.__tenqImportChain || Promise.resolve()).then(fn, fn);
  G.__tenqImportChain = run.catch(() => undefined);
  return run;
}
/** Imports running right now in this process: recovery never touches them. */
export const importsInFlight = (): Set<string> => (G.__tenqImportsInFlight ||= new Set<string>());
const isCommitted = (b: ImportBatch) => b.status === 'COMMITTED' || b.status === 'COMMITTED_TEST_NOT_UPDATED' || !b.status;
/** The COMMITTED batch of this file in this series (the same file may go into other, independent series). */
export const findBatch = (batchId: string, seriesId: number) => readJsonArraySafe<ImportBatch>(IMPORTS).find((b) => b.batchId === batchId && Number(b.seriesId) === Number(seriesId) && isCommitted(b)) || null;
/** Every journal record (committed, rolled back, pending) — the import history / audit trail. */
export const listBatches = () => readJsonArraySafe<ImportBatch>(IMPORTS);
export const pendingImports = () => readJsonArraySafe<ImportBatch>(IMPORTS).filter((b) => b.status === 'PENDING');

/** Journal step 0: record the import as PENDING before anything is written. */
// ---- processing lease (one commit or recovery per import id at a time)
const GL = globalThis as unknown as { __tenqImportInstance?: string };
/** This process instance (a restarted process — even with the same pid — is another instance). */
export const importInstanceId = (): string => (GL.__tenqImportInstance ||= crypto.randomUUID());
/** Lease length; renewed before every step. TENQ_IMPORT_LEASE_MS is honoured in tests only. */
export const leaseMs = (): number => (process.env.NODE_ENV === 'test' && Number(process.env.TENQ_IMPORT_LEASE_MS) > 0 ? Number(process.env.TENQ_IMPORT_LEASE_MS) : 120_000);
function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e: any) { return e?.code === 'EPERM'; }
}
/** Can this instance take the lease? Yes if none, ours, expired, or held by a dead process on this host. */
export function leaseAvailable(l: ImportLease | null | undefined, nowMs = Date.now()): boolean {
  if (!l) return true;
  if (l.owner === importInstanceId()) return true;
  if (!(Date.parse(l.expiresAt) > nowMs)) return true;
  if (l.host === os.hostname()) {
    if (Number(l.pid) === process.pid) return true; // an earlier incarnation that had our pid (e.g. container restart)
    if (!pidAlive(Number(l.pid))) return true;
  }
  return false;
}
const newLease = (op: ImportLease['op']): ImportLease => {
  const t = Date.now();
  return { owner: importInstanceId(), pid: process.pid, host: os.hostname(), op, claimedAt: new Date(t).toISOString(), expiresAt: new Date(t + leaseMs()).toISOString() };
};

/** Write the PENDING journal record (with this instance's commit lease) before any data is written. */
export function beginImport(b: ImportBatch): Promise<ImportBatch> {
  return mutateJsonStores<ImportBatch>([IMPORTS], (rows) => {
    const list = rows[IMPORTS] as ImportBatch[];
    const done = list.find((x) => x.batchId === b.batchId && Number(x.seriesId) === Number(b.seriesId) && isCommitted(x));
    if (done) throw new Error(`This file was already imported into this series on ${done.createdAt.slice(0, 10)}.`);
    if (list.some((x) => x.status === 'PENDING' && x.batchId === b.batchId && Number(x.seriesId) === Number(b.seriesId))) throw new Error('An earlier import of this file is still being finished or recovered. Try again in a moment.');
    const rec: ImportBatch = { ...b, status: 'PENDING', lease: newLease('commit') };
    return { rows: { [IMPORTS]: [...list, rec] }, result: rec };
  });
}

/**
 * Take the lease of an import in one of `statuses` for `op`. Returns the record, or a reason: 'busy'
 * (another live process holds it), 'state' (not in an allowed status) or 'missing'.
 */
export function claimImport(importId: string, op: ImportLease['op'], statuses: ImportBatch['status'][]): Promise<{ ok: true; rec: ImportBatch } | { ok: false; reason: 'busy' | 'state' | 'missing'; rec: ImportBatch | null }> {
  return mutateJsonStores<any>([IMPORTS], (rows) => {
    const list = rows[IMPORTS] as ImportBatch[];
    const i = list.findIndex((x) => x.importId === importId);
    if (i < 0) return { rows: null, result: { ok: false, reason: 'missing', rec: null } };
    if (!statuses.includes(list[i].status)) return { rows: null, result: { ok: false, reason: 'state', rec: list[i] } };
    if (!leaseAvailable(list[i].lease)) return { rows: null, result: { ok: false, reason: 'busy', rec: list[i] } };
    const next = list.slice(); next[i] = { ...list[i], lease: newLease(op) };
    return { rows: { [IMPORTS]: next }, result: { ok: true, rec: next[i] } };
  });
}

export class LeaseLostError extends Error {}
/** Extend this instance's lease; throws LeaseLostError if another process has taken it over. */
export function renewLease(importId: string): Promise<void> {
  return mutateJsonStores<void>([IMPORTS], (rows) => {
    const list = rows[IMPORTS] as ImportBatch[];
    const i = list.findIndex((x) => x.importId === importId);
    if (i < 0 || list[i].lease?.owner !== importInstanceId()) throw new LeaseLostError(`Import ${importId} is being handled by another process.`);
    const next = list.slice(); next[i] = { ...list[i], lease: { ...list[i].lease!, expiresAt: new Date(Date.now() + leaseMs()).toISOString() } };
    return { rows: { [IMPORTS]: next }, result: undefined };
  });
}

/**
 * Update one journal record (commit point, rollback outcome). Returns null when it does not exist.
 * With `expect`, the record must be in that status; with `leased`, this instance must hold its lease.
 */
export function updateImport(importId: string, patch: Partial<ImportBatch>, expect?: ImportBatch['status'], leased = false): Promise<ImportBatch | null> {
  return mutateJsonStores<ImportBatch | null>([IMPORTS], (rows) => {
    const list = rows[IMPORTS] as ImportBatch[];
    const i = list.findIndex((x) => x.importId === importId);
    if (i < 0) return { rows: null, result: null };
    if (expect && list[i].status !== expect) throw new Error(`Import ${importId} is ${list[i].status}, not ${expect}.`);
    if (leased && list[i].lease?.owner !== importInstanceId()) throw new LeaseLostError(`Import ${importId} is being handled by another process.`);
    const next = list.slice(); next[i] = { ...list[i], ...patch };
    return { rows: { [IMPORTS]: next }, result: next[i] };
  });
}
export function categoryOfSeries(series: { examTag?: unknown }) { return categoryForTag(series?.examTag); }
