// ==============================================================================
// 10Q CHALLENGE — Test Series question import (Excel .xlsx / .csv).
//
// Flow: template → upload → validate + preview (writes nothing) → commit (all rows or nothing).
//
//   * One sheet or several (for example one per subject). The "Instructions" sheet is ignored. When a
//     row has no subject, the sheet name is used as the subject.
//   * Rows are matched to EXISTING records by name: the exam (exam column), the configured section
//     (subject + optional section column), the chapter of that subject and an optional topic. Nothing in
//     the academic hierarchy is created here; unknown names are row errors.
//   * Exam rules come from the built-in exam configuration of the series (BITSAT / JEE Main / VITEEE):
//     allowed sections and question types, the stream (Mathematics or Biology), JEE Section A (MCQ) and
//     Section B (numerical), and the BITSAT bonus distribution (section column "Bonus").
//   * Marks always come from the configuration's marking scheme. marks / negative_marks columns are
//     accepted but NOT applied (each value is reported as a warning): the file can never override marks.
//   * Duplicates are refused: within the file, and against active questions of the same subject.
//   * The same file cannot be imported twice: the batch id is the sha-256 of the exam configuration and
//     the normalised rows, recorded in ts-question-imports.json. Existing questions are never changed.
//   * Writes go through bulkCreateQuestionsInSeries (validated again, written in one store write, rolled
//     back if linking fails); questions are then placed in a DRAFT test. Nothing is published here.
//
// The .xlsx reader / writer is self-contained (zip + SpreadsheetML via node:zlib): no third-party
// spreadsheet dependency, bounded sizes, no formulas evaluated, no external references followed.
// ==============================================================================
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { parseCsv } from '@/lib/admin/csv';
import { readSubjectsFromDb } from '@/lib/db/subjects';
import { readChaptersFromDb } from '@/lib/db/chapters';
import { readTopicsFromDb } from '@/lib/db/topics';
import { readQuestionsFromDb, type QuestionInput } from '@/lib/db/questions';
import { mutateJsonStores, readJsonArraySafe } from '../academic/json-store';
import { configurationOf, listCategories, categoryForTag, type ExamCategory } from './categories';
import { readPatterns } from './library';

export const IMPORTS = 'ts-question-imports.json';
export const TEMPLATE_COLUMNS = ['exam', 'subject', 'section', 'chapter', 'topic', 'question', 'question_type', 'option_a', 'option_b', 'option_c', 'option_d', 'correct_answer', 'explanation', 'difficulty', 'image_url', 'solution_image_url'] as const;
/** Accepted for compatibility but never applied (reported as warnings). */
const IGNORED_COLUMNS = ['marks', 'negative_marks'] as const;
const ALL_COLUMNS = [...TEMPLATE_COLUMNS, ...IGNORED_COLUMNS] as const;
type Col = (typeof ALL_COLUMNS)[number];
const REQUIRED_COLUMNS = ['exam', 'chapter', 'question', 'question_type', 'correct_answer'];
export const MAX_ROWS = 2000;
export const MAX_FILE_BYTES = 3 * 1024 * 1024;
const MAX_SHEETS = 20;
const MAX_TEXT = 20000;
const MAX_URL = 1000;

export type TsType = 'objective' | 'multiple' | 'numerical';
export interface RowIssue { sheet?: string; row: number; column?: string; message: string }
export interface Sheet { name: string; rows: string[][] }
export interface ImportRow {
  sheet: string;
  row: number;                // spreadsheet row number (header = 1)
  subjectId: number;
  subjectName: string;
  sectionKey: string | null;  // configured section (BONUS for bonus rows)
  sectionName: string;
  bonusLabel: string | null;  // BITSAT bonus group (Physics, Chemistry, …)
  chapterId: number;
  chapterName: string;
  topicId: number | null;
  topicName: string | null;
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
export interface ImportAnalysis {
  batchId: string;
  category: { key: string; name: string };
  configuration: { state: string; lifecycle: string | null; patternId: number | null; patternName: string | null; bonusEnabled: boolean; bonusCount: number };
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
  fullMockReady: boolean;     // every configured section (and the bonus) has exactly its configured count
  alreadyImported: ImportBatch | null;
}
export interface ImportBatch {
  batchId: string;
  categoryKey: string;
  patternId: number | null;
  seriesId: number;
  testId: number | null;
  fileName: string;
  questionIds: number[];
  rows: number;
  status: 'COMMITTED' | 'COMMITTED_TEST_NOT_UPDATED';
  note: string | null;
  createdAt: string;
  createdBy: string;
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
const COL_WIDTHS = [12, 20, 12, 24, 20, 60, 14, 24, 24, 24, 24, 16, 40, 12, 30, 30];

/** Template workbook: one question sheet per subject (header row + one example row), and "Instructions". */
export function buildTemplateXlsx(sheets: Array<{ name: string; example: string[] | null }>, help: string[][]): Buffer {
  const W = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const all = [...sheets.map((s) => ({ name: sheetName(s.name), xml: sheetXml(s.example ? [[...TEMPLATE_COLUMNS], s.example] : [[...TEMPLATE_COLUMNS]], COL_WIDTHS) })), { name: 'Instructions', xml: sheetXml(help, [28, 110]) }];
  const seen = new Set<string>();
  for (const s of all) { let n = s.name, k = 2; while (seen.has(n.toLowerCase())) n = `${s.name.slice(0, 28)} ${k++}`; s.name = n; seen.add(n.toLowerCase()); }
  return writeZip([
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${all.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`],
    ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="${W}" xmlns:r="${R}"><sheets>${all.map((s, i) => `<sheet name="${xmlEsc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${all.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${R}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`],
    ...all.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, s.xml] as [string, string]),
  ]);
}

/** CSV template: header row + example rows. */
export function buildTemplateCsv(examples: string[][]): string {
  const q = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  return '\ufeff' + [[...TEMPLATE_COLUMNS], ...examples].map((r) => r.map(q).join(',')).join('\r\n') + '\r\n';
}

// ---------------------------------------------------------------------------------------------- reading
const key = (s: unknown) => String(s ?? '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '');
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

// ---------------------------------------------------------------------------------------------- context
export interface Ctx {
  cat: ExamCategory;
  config: ReturnType<typeof configurationOf>;
  /** Other built-in streams of this exam (for the stream message). */
  otherStreams: Array<{ id: number; name: string; sectionNames: string[] }>;
  subjects: Array<{ id: number; name: string }>;
  chapters: Array<{ id: number; subjectId: number; courseId: number | null; name: string }>;
  topics: Array<{ id: number; chapterId: number; name: string }>;
  bank: Map<string, number>;   // subjectId|normalised text -> existing question id
  courseIds: number[];         // courses of the target series (chapter disambiguation)
}

/** Patterns a category may use: its default configuration and the other built-in streams of the same exam. */
export function categoryPatternIds(cat: ExamCategory): number[] {
  const cfg = configurationOf(cat);
  if (!cfg.pattern) return [];
  return [cfg.pattern.id, ...(cfg.pattern.alternatives || []).map((a: any) => Number(a.id))];
}

export function buildContext(categoryKey: string, opts: { courseIds?: number[]; patternId?: number | null } = {}): Ctx | null {
  const cat = listCategories().find((c) => c.key === categoryKey);
  if (!cat) return null;
  const allowed = categoryPatternIds(cat);
  const pid = opts.patternId && allowed.includes(Number(opts.patternId)) ? Number(opts.patternId) : cat.defaultPatternId;
  const config = configurationOf({ ...cat, defaultPatternId: pid });
  const patterns = readPatterns();
  const otherStreams = allowed.filter((id) => id !== pid).map((id) => patterns.find((p) => Number(p.id) === id)).filter(Boolean).map((p) => ({ id: p!.id, name: p!.name, sectionNames: p!.sections.map((s) => s.name) }));
  const bank = new Map<string, number>();
  for (const q of readQuestionsFromDb()) if (q.isActive !== false) bank.set(`${Number(q.subjectId)}|${plain(q.questionContent)}`, Number(q.id));
  return {
    cat, config, otherStreams,
    subjects: readSubjectsFromDb().map((s: any) => ({ id: Number(s.id), name: String(s.subjectName) })),
    chapters: readChaptersFromDb().map((c: any) => ({ id: Number(c.id), subjectId: Number(c.subjectId), courseId: c.courseId ? Number(c.courseId) : null, name: String(c.chapterName) })),
    topics: readTopicsFromDb().map((t: any) => ({ id: Number(t.id), chapterId: Number(t.chapterId), name: String(t.topicName) })),
    bank, courseIds: opts.courseIds || [],
  };
}

const usable = (ctx: Ctx) => (ctx.config.pattern && ctx.config.state !== 'ARCHIVED' ? ctx.config.pattern : null);
const TYPE_LABEL: Record<TsType, string> = { objective: 'MCQ', multiple: 'MSQ', numerical: 'NUMERICAL' };

/** Template sheets: one per subject of the configuration (+ Bonus for BITSAT), with an example row each. */
export function templateSheets(ctx: Ctx): Array<{ name: string; example: string[] | null }> {
  const p = usable(ctx);
  const exam = ctx.cat.name;
  const ex = (subject: string, section: string, type: TsType): string[] => {
    const numerical = type === 'numerical';
    return [exam, subject, section, 'Example chapter (use an existing chapter name)', '', numerical ? 'Example: the value of \\(2^5\\) is ____. (delete this row)' : 'Example: which of these is a vector quantity? (delete this row)', TYPE_LABEL[type],
      numerical ? '' : 'Mass', numerical ? '' : 'Speed', numerical ? '' : 'Velocity', numerical ? '' : 'Energy', numerical ? '32' : 'C', 'Optional explanation.', 'Medium', '', ''];
  };
  if (!p) return [{ name: 'Questions', example: null }];
  const bySubject = new Map<string, any[]>();
  for (const s of p.sections as any[]) { const n = s.name.split(' — ')[0]; bySubject.set(n, [...(bySubject.get(n) || []), s]); }
  const out = [...bySubject.entries()].map(([name, secs]) => ({ name, example: ex(name, secs.length > 1 ? 'Section A' : '', secs[0].questionTypes.includes('objective') ? 'objective' : secs[0].questionTypes[0]) }));
  if (p.bonus?.enabled) out.push({ name: 'Bonus', example: ex((p.bonus.distribution[0]?.label as string) || 'Physics', 'Bonus', 'objective') });
  return out;
}

/** Instructions sheet for the template (only values that exist; nothing invented). */
export function templateHelp(ctx: Ctx): string[][] {
  const p = usable(ctx);
  const rows: string[][] = [
    ['10Q Challenge question import', `Exam: ${ctx.cat.name}. Fill one sheet per subject (or a single sheet), one question per row. Keep the header row exactly as it is. Delete the example rows.`],
    ['Configuration', p ? `${p.name} (version ${p.version}, ${String(p.lifecycle || '').replace(/_/g, ' ').toLowerCase()}). Marks come from this configuration only.` : `${ctx.cat.name} has no exam configuration.`],
    ['exam', `Must be "${ctx.cat.name}" on every row.`],
  ];
  if (p) {
    const names = [...new Set((p.sections as any[]).map((s) => s.name.split(' — ')[0]))];
    rows.push(['subject', `One of: ${names.join(', ')}. If empty, the sheet name is used.`]);
    for (const s of p.sections as any[]) rows.push([`  ${s.name}`, `${s.questionCount} questions in a full mock; type ${s.questionTypes.map((t: TsType) => TYPE_LABEL[t] || t).join(' / ')}${s.subjectId ? '' : ' — NO SUBJECT LINKED YET: create the subject under Academic → Subjects first'}.`]);
    if ((p.sections as any[]).some((s) => / — Section [AB]/.test(s.name))) rows.push(['section', 'JEE Main: "Section A" (MCQ) or "Section B" (numerical). If empty, MCQ rows go to Section A and NUMERICAL rows to Section B.']);
    else if (p.bonus?.enabled) rows.push(['section', `Empty for main questions. "Bonus" for bonus questions: ${p.bonus.questionCount} in a full mock — ${p.bonus.distribution.map((d: any) => `${d.label} ${d.count}`).join(', ')}; no bonus questions in other subjects.`]);
    else rows.push(['section', 'Leave empty.']);
    if (ctx.otherStreams.length) rows.push(['Stream', `This configuration is one stream; ${ctx.otherStreams.map((o) => o.name).join(', ')} is a separate configuration. Questions of the other stream are refused.`]);
  } else {
    rows.push(['subject', `Any existing subject: ${ctx.subjects.map((s) => s.name).join(', ')}.`]);
  }
  rows.push(['chapter', 'Required. Must already exist for that subject (Academic → Chapters). Existing chapters:']);
  for (const s of ctx.subjects) { const ch = ctx.chapters.filter((c) => c.subjectId === s.id).map((c) => c.name); if (ch.length) rows.push([`  ${s.name}`, [...new Set(ch)].join(' | ')]); }
  rows.push(
    ['topic', 'Optional. If given, must already exist in that chapter.'],
    ['question', 'Required. Plain text, simple HTML or LaTeX between \\( and \\). Unicode (Hindi, symbols) is kept as typed.'],
    ['question_type', 'MCQ (one correct option) or NUMERICAL. MSQ (one or more correct options) only where the configuration allows it.'],
    ['option_a … option_d', 'All four required for MCQ; leave empty for NUMERICAL.'],
    ['correct_answer', 'MCQ: A, B, C or D. NUMERICAL: a number (JEE Main: a whole number such as 25) or, outside JEE Main, a range written 2.4..2.6.'],
    ['explanation', 'Optional. Shown with the solution after the test.'],
    ['difficulty', 'Easy, Medium or Hard (empty = Medium).'],
    ['image_url / solution_image_url', 'Optional https:// link to an image shown under the question / the explanation.'],
    ['marks / negative_marks', 'Do not add these columns: marks always come from the exam configuration. If present they are ignored and reported.'],
    ['Limits', `At most ${MAX_ROWS} rows, ${MAX_SHEETS} sheets and ${MAX_FILE_BYTES / 1024 / 1024} MB per file. A file is imported completely or not at all, and the same file cannot be imported twice.`],
  );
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
const NUM = /^-?\d+(\.\d+)?$/;
const URL_RE = /^https:\/\/[^\s"'<>`\\]+$/i;
const isBonusWord = (v: string) => ['bonus', 'bonusquestions', 'bonussection', 'bonusquestion'].includes(key(v));
const STREAM_WORDS = new Set(['mathematics', 'maths', 'math', 'biology', 'bio']);
const baseName = (sectionName: string) => sectionName.split(' — ')[0];

export function analyse(sheets: Sheet[], ctx: Ctx): ImportAnalysis {
  const errors: RowIssue[] = [], warnings: RowIssue[] = [], rows: ImportRow[] = [];
  const pattern = usable(ctx);
  const sections: any[] = pattern ? pattern.sections : [];
  const bonus = pattern?.bonus?.enabled ? pattern.bonus : null;
  const fileKeys = new Map<string, string>();
  const canonical: string[] = [];
  const dupRows = new Set<string>(), failedRows = new Set<string>();
  let total = 0;
  const multiSheet = sheets.length > 1;

  for (const sh of sheets) {
    const raw = sh.rows;
    const headerIdx = raw.findIndex((r) => r.some((c) => String(c).trim()));
    if (headerIdx < 0) { if (!multiSheet) errors.push({ sheet: sh.name, row: 0, message: 'The file has no header row.' }); continue; }
    const header = raw[headerIdx].map((h) => String(h).trim().toLowerCase().replace(/[\s-]+/g, '_'));
    const col = new Map<string, number>(); header.forEach((h, i) => { if (h && !col.has(h)) col.set(h, i); });
    const missing = REQUIRED_COLUMNS.filter((c) => !col.has(c));
    const dupCols = header.filter((h, i) => h && header.indexOf(h) !== i);
    if (missing.length || dupCols.length) {
      if (missing.length) errors.push({ sheet: sh.name, row: headerIdx + 1, message: `Missing required column(s): ${missing.join(', ')}. Download the template for the exact header row.` });
      if (dupCols.length) errors.push({ sheet: sh.name, row: headerIdx + 1, message: `Duplicate column(s): ${[...new Set(dupCols)].join(', ')}.` });
      continue;
    }
    const unknown = header.filter((h) => h && !(ALL_COLUMNS as readonly string[]).includes(h));
    if (unknown.length) warnings.push({ sheet: sh.name, row: headerIdx + 1, message: `Column(s) not in the template are ignored: ${unknown.join(', ')}.` });
    const get = (r: string[], c: string) => { const i = col.get(c); return i === undefined ? '' : String(r[i] ?? '').trim(); };
    const sheetSubject = ['questions', 'sheet1', 'csv', 'bonus'].includes(key(sh.name)) ? '' : sh.name;
    const sheetIsBonus = key(sh.name) === 'bonus';

    for (let i = headerIdx + 1; i < raw.length; i++) {
      const r = raw[i] || [];
      if (!r.some((c) => String(c ?? '').trim())) continue;
      total++;
      const rowNo = i + 1;
      const rid = `${sh.name}|${rowNo}`;
      if (total > MAX_ROWS) { errors.push({ sheet: sh.name, row: rowNo, message: `At most ${MAX_ROWS} question rows per file; split the file.` }); break; }
      const before = errors.length;
      const e = (column: string, message: string) => { errors.push({ sheet: sh.name, row: rowNo, column, message }); failedRows.add(rid); };
      const v = Object.fromEntries(ALL_COLUMNS.map((c) => [c, get(r, c)])) as Record<Col, string>;
      if (!v.subject && sheetSubject) v.subject = sheetSubject;
      if (!v.section && sheetIsBonus) v.section = 'Bonus';
      canonical.push([sh.name, ...ALL_COLUMNS.map((c) => v[c])].join('\u0001'));
      for (const c of ALL_COLUMNS) if (v[c].length > MAX_TEXT) e(c, `Longer than ${MAX_TEXT} characters.`);

      // exam
      if (!v.exam) e('exam', 'Required.');
      else if (![ctx.cat.name, ctx.cat.key, ...ctx.cat.examTags].some((x) => key(x) === key(v.exam))) e('exam', `"${v.exam}" is not ${ctx.cat.name}. Every row must belong to the exam selected for this import.`);

      const type = parseType(v.question_type);
      if (!v.question_type) e('question_type', 'Required.');
      else if (!type) e('question_type', `"${v.question_type}" is not a supported type. Use MCQ or NUMERICAL${sections.some((s) => s.questionTypes.includes('multiple')) ? ' (or MSQ)' : ''}.`);

      // subject / section
      let subjectId: number | null = null, sectionKey: string | null = null, sectionName = '', allowed: TsType[] | null = null, bonusLabel: string | null = null;
      const isBonus = !!v.section && isBonusWord(v.section);
      if (!v.subject) e('subject', 'Required (or name the sheet after the subject).');
      else if (sections.length) {
        // candidate sections for this subject: by section name / key, by the subject linked to the section, or by the name before " — "
        let cand = sections.filter((s) => key(s.name) === key(v.subject) || key(s.key) === key(v.subject) || key(baseName(s.name)) === key(v.subject));
        if (!cand.length) cand = sections.filter((s) => s.subjectId && key(ctx.subjects.find((x) => x.id === Number(s.subjectId))?.name) === key(v.subject));
        if (cand.length > 1 && v.section && !isBonus) {
          const sk = key(v.section).replace(/^section/, '');
          const narrowed = cand.filter((s) => key(s.key) === key(v.section) || key(s.name) === key(v.section) || (sk.length === 1 && s.key.toLowerCase().endsWith(`_${sk}`)));
          if (narrowed.length) cand = narrowed;
          else e('section', `"${v.section}" is not a section of ${v.subject}. Use ${cand.map((s) => (/_([AB])$/.test(s.key) ? `Section ${s.key.slice(-1)}` : s.name)).join(' or ')}.`);
        } else if (cand.length === 1 && v.section && !isBonus && !(key(cand[0].key) === key(v.section) || key(cand[0].name) === key(v.section) || (key(v.section).replace(/^section/, '').length === 1 && cand[0].key.toLowerCase().endsWith(`_${key(v.section).replace(/^section/, '')}`)))) {
          e('section', `"${v.section}" is not a section of ${ctx.cat.name} ${baseName(cand[0].name)}. ${bonus ? 'Use "Bonus" for bonus questions or leave it empty.' : 'Leave it empty.'}`);
        }
        if (cand.length > 1 && type) { const t = cand.filter((s) => s.questionTypes.includes(type)); if (t.length) cand = t; }
        if (cand.length === 1) {
          const s = cand[0];
          if (!s.subjectId) e('subject', `${ctx.cat.name} section "${s.name}" has no subject: create a subject named "${baseName(s.name)}" under Academic → Subjects first.`);
          else { subjectId = Number(s.subjectId); sectionKey = s.key; sectionName = s.name; allowed = s.questionTypes; }
        } else if (cand.length > 1) e('subject', `"${v.subject}" matches several ${ctx.cat.name} sections (${cand.map((s) => s.name).join(', ')}); write the section name (for example "${cand[0].name}").`);
        else if (STREAM_WORDS.has(key(v.subject)) && ctx.otherStreams.some((o) => o.sectionNames.some((n) => key(baseName(n)) === key(v.subject) || (key(v.subject).startsWith('math') && key(n) === 'mathematics') || (key(v.subject) === 'bio' && key(n) === 'biology')))) {
          e('subject', `${v.subject} belongs to the other stream. This test series uses "${pattern!.name}"; import ${v.subject} questions into a series of the other stream.`);
        } else e('subject', `"${v.subject}" is not a ${ctx.cat.name} subject. Use one of: ${[...new Set(sections.map((s) => baseName(s.name)))].join(', ')}.`);
        if (isBonus) {
          if (!bonus) e('section', `${ctx.cat.name} has no bonus questions; leave the section empty.`);
          else if (sectionKey) {
            const d = (bonus.distribution as any[]).find((x) => key(x.label) === key(baseName(sectionName)));
            if (!d || !(Number(d.count) > 0)) e('section', `The ${ctx.cat.name} bonus has no ${baseName(sectionName)} questions (bonus: ${(bonus.distribution as any[]).map((x) => `${x.label} ${x.count}`).join(', ')}).`);
            else { bonusLabel = d.label; sectionKey = 'BONUS'; sectionName = `Bonus — ${d.label}`; allowed = ['objective']; }
          }
        }
      } else {
        const s = ctx.subjects.filter((x) => key(x.name) === key(v.subject));
        if (s.length === 1) { subjectId = s[0].id; sectionName = s[0].name; }
        else e('subject', `Subject "${v.subject}" does not exist. Existing subjects: ${ctx.subjects.map((x) => x.name).join(', ')}.`);
        if (isBonus) e('section', `${ctx.cat.name} has no bonus questions; leave the section empty.`);
      }
      if (type && allowed && !allowed.includes(type)) e('question_type', `${sectionName} takes ${allowed.map((t) => TYPE_LABEL[t]).join(' / ')} questions only (got ${TYPE_LABEL[type]}).`);

      // chapter / topic (existing records only)
      let chapterId: number | null = null, chapterName = '', topicId: number | null = null;
      if (!v.chapter) e('chapter', 'Required.');
      else if (subjectId) {
        const all = ctx.chapters.filter((c) => c.subjectId === subjectId && key(c.name) === key(v.chapter));
        const inCourse = all.filter((c) => c.courseId && ctx.courseIds.includes(c.courseId));
        const pick = inCourse[0] || all.find((c) => !c.courseId) || [...all].sort((a, b) => a.id - b.id)[0];
        if (!pick) e('chapter', `Chapter "${v.chapter}" does not exist for ${ctx.subjects.find((x) => x.id === subjectId)?.name}. Create it under Academic → Chapters, or correct the name.`);
        else { chapterId = pick.id; chapterName = pick.name; }
      }
      if (v.topic && chapterId) {
        const t = ctx.topics.find((x) => x.chapterId === chapterId && key(x.name) === key(v.topic));
        if (!t) e('topic', `Topic "${v.topic}" does not exist in chapter "${chapterName}". Leave it empty or create the topic first.`);
        else topicId = t.id;
      }

      // question / options / answer
      if (!v.question) e('question', 'Required.');
      const opts = [v.option_a, v.option_b, v.option_c, v.option_d] as [string, string, string, string];
      let correct = '';
      const ans = v.correct_answer.replace(/\s+/g, '');
      const integerOnly = !!pattern?.marking?.rules?.some((x: any) => x.questionType === 'numerical' && x.integerOnly);
      if (type === 'objective' || type === 'multiple') {
        opts.forEach((o, k) => { if (!o) e(`option_${'abcd'[k]}`, `Option ${'ABCD'[k]} is required for ${TYPE_LABEL[type]} questions.`); });
        const filled = opts.filter(Boolean).map(plain);
        if (filled.length === 4 && new Set(filled).size < 4) e('option_a', 'Two or more options are identical.');
        const letters = ans.toUpperCase().replace(/^OPTION/, '').split(/[,;/|]+/).filter(Boolean);
        if (!ans) e('correct_answer', 'Required.');
        else if (type === 'objective') { if (letters.length !== 1 || !/^[ABCD]$/.test(letters[0])) e('correct_answer', `MCQ needs exactly one of A, B, C, D (got "${v.correct_answer}").`); else correct = letters[0]; }
        else { const ok = letters.length >= 1 && letters.every((l) => /^[ABCD]$/.test(l)) && new Set(letters).size === letters.length; if (!ok) e('correct_answer', `MSQ needs one or more of A, B, C, D separated by commas (got "${v.correct_answer}").`); else correct = [...letters].sort().join(','); }
      } else if (type === 'numerical') {
        if (opts.some(Boolean)) warnings.push({ sheet: sh.name, row: rowNo, column: 'option_a', message: 'Options are ignored for NUMERICAL questions.' });
        const m = ans.match(/^(-?\d+(?:\.\d+)?)(?:\.\.(-?\d+(?:\.\d+)?))?$/);
        if (!ans) e('correct_answer', 'Required.');
        else if (!m) e('correct_answer', `NUMERICAL needs a number (25) or a range written 2.4..2.6 (got "${v.correct_answer}").`);
        else if (integerOnly && (m[2] !== undefined || !/^-?\d+$/.test(m[1]))) e('correct_answer', `${ctx.cat.name} numerical answers are whole numbers (got "${v.correct_answer}").`);
        else if (m[2] !== undefined && Number(m[1]) > Number(m[2])) e('correct_answer', 'The range start is greater than its end.');
        else correct = m[2] !== undefined ? `${m[1]}..${m[2]}` : m[1];
      }

      const d = key(v.difficulty);
      const difficulty = !d || d === 'medium' ? 'Medium' : d === 'easy' || d === 'low' ? 'Low' : d === 'hard' || d === 'high' ? 'High' : null;
      if (!difficulty) e('difficulty', `Use Easy, Medium or Hard (got "${v.difficulty}").`);
      for (const c of ['image_url', 'solution_image_url'] as const) {
        if (!v[c]) continue;
        if (v[c].length > MAX_URL || !URL_RE.test(v[c])) e(c, 'Must be a single https:// link to an image.');
      }
      for (const c of IGNORED_COLUMNS) {
        if (!v[c]) continue;
        if (!NUM.test(v[c])) e(c, `Must be a number if given (got "${v[c]}").`);
        else warnings.push({ sheet: sh.name, row: rowNo, column: c, message: `${c} ${v[c]} is ignored: marks come from the ${ctx.cat.name} configuration.` });
      }

      // duplicates
      if (subjectId && v.question) {
        const qk = `${subjectId}|${plain(v.question)}`;
        const fk = `${qk}|${opts.map(plain).join('|')}`;
        if (fileKeys.has(fk)) { e('question', `Duplicate of ${fileKeys.get(fk)} in this file.`); dupRows.add(rid); }
        else fileKeys.set(fk, multiSheet ? `sheet "${sh.name}" row ${rowNo}` : `row ${rowNo}`);
        const existing = ctx.bank.get(qk);
        if (existing) { e('question', `Already in the question bank as question #${existing} (same subject and text).`); dupRows.add(rid); }
      }

      if (errors.length === before && subjectId && chapterId && type && difficulty) {
        const img = v.image_url ? `<p><img src="${htmlAttr(v.image_url)}" alt="Question image" loading="lazy" /></p>` : '';
        const simg = v.solution_image_url ? `<p><img src="${htmlAttr(v.solution_image_url)}" alt="Solution image" loading="lazy" /></p>` : '';
        rows.push({
          sheet: sh.name, row: rowNo, subjectId, subjectName: ctx.subjects.find((x) => x.id === subjectId)?.name || '', sectionKey, sectionName, bonusLabel,
          chapterId, chapterName, topicId, topicName: topicId ? v.topic : null, type, question: v.question + img, options: type === 'numerical' ? null : opts, correct,
          explanation: v.explanation + simg, difficulty, imageUrl: v.image_url || null, solutionImageUrl: v.solution_image_url || null,
        });
      }
    }
  }
  if (total === 0 && !errors.length) errors.push({ row: 1, message: 'The file has a header row but no question rows.' });

  const batchId = crypto.createHash('sha256').update(`${ctx.cat.key}\n${pattern?.id ?? ''}\n${canonical.join('\n')}`).digest('hex').slice(0, 32);
  const groups = new Map<string, SectionCount>();
  for (const s of sections) groups.set(s.key, { sectionKey: s.key, name: s.name, subjectId: s.subjectId ? Number(s.subjectId) : null, imported: 0, configured: Number(s.questionCount) || 0, types: {}, bonus: false });
  if (bonus) for (const d of bonus.distribution as any[]) if (Number(d.count) > 0) groups.set(`BONUS:${d.label}`, { sectionKey: 'BONUS', name: `Bonus — ${d.label}`, subjectId: d.subjectId ?? null, imported: 0, configured: Number(d.count), types: {}, bonus: true });
  const bySubject: Record<string, number> = {}, byType: Record<string, number> = {};
  for (const r of rows) {
    const k = r.sectionKey === 'BONUS' ? `BONUS:${r.bonusLabel}` : r.sectionKey || `subject-${r.subjectId}`;
    const g = groups.get(k) || { sectionKey: r.sectionKey, name: r.sectionName, subjectId: r.subjectId, imported: 0, configured: null, types: {}, bonus: false };
    g.imported++; g.types[TYPE_LABEL[r.type]] = (g.types[TYPE_LABEL[r.type]] || 0) + 1; groups.set(k, g);
    bySubject[r.subjectName] = (bySubject[r.subjectName] || 0) + 1;
    byType[TYPE_LABEL[r.type]] = (byType[TYPE_LABEL[r.type]] || 0) + 1;
  }
  const bySection = [...groups.values()];
  const fullMockReady = !!pattern && errors.length === 0 && bySection.every((g) => g.configured !== null && g.imported === g.configured) && (!bonus || rows.filter((r) => r.sectionKey === 'BONUS').length === Number(bonus.questionCount));
  return {
    batchId,
    category: { key: ctx.cat.key, name: ctx.cat.name },
    configuration: { state: ctx.config.state, lifecycle: pattern?.lifecycle ?? null, patternId: pattern?.id ?? null, patternName: pattern?.name ?? null, bonusEnabled: !!bonus, bonusCount: bonus ? Number(bonus.questionCount) : 0 },
    sheets: sheets.map((s) => s.name),
    totalRows: total, validRows: rows.length, failedRows: failedRows.size, duplicateRows: dupRows.size, errors, warnings, rows,
    bySection, bySubject, byType, fullMockReady,
    alreadyImported: readJsonArraySafe<ImportBatch>(IMPORTS).find((b) => b.batchId === batchId) || null,
  };
}

/** Error report (CSV text) for download. */
export function errorReportCsv(a: Pick<ImportAnalysis, 'errors' | 'warnings'>): string {
  const q = (s: unknown) => `"${String(s ?? '').replace(/"/g, '""')}"`;
  const lines = ['sheet,row,column,severity,message', ...a.errors.map((x) => [x.sheet || '', x.row, x.column || '', 'ERROR', x.message].map(q).join(',')), ...a.warnings.map((x) => [x.sheet || '', x.row, x.column || '', 'WARNING', x.message].map(q).join(','))];
  return '\ufeff' + lines.join('\r\n') + '\r\n';
}

/** QuestionInput for the existing bank validator / writer. Marks are never set here. */
export function toQuestionInput(r: ImportRow, seriesId: number, examId: number | null): QuestionInput {
  const base: QuestionInput = {
    questionType: r.type, testSeriesId: seriesId, subjectId: r.subjectId, chapterId: r.chapterId,
    ...(r.topicId ? { topicId: r.topicId } : {}), ...(examId ? { examId } : {}),
    questionContent: r.question, explanation: r.explanation || undefined, difficulty: r.difficulty, isActive: true,
  };
  if (r.type === 'objective') return { ...base, optionA: r.options![0], optionB: r.options![1], optionC: r.options![2], optionD: r.options![3], correctOption: r.correct as any };
  if (r.type === 'multiple') return { ...base, optionA: r.options![0], optionB: r.options![1], optionC: r.options![2], optionD: r.options![3], correctOptions: r.correct.split(',') };
  const [from, to] = r.correct.includes('..') ? r.correct.split('..') : [r.correct, r.correct];
  return { ...base, rangeFrom: from, rangeTo: to, tolerance: '0' };
}

// ---------------------------------------------------------------------------------------------- batches
let chain: Promise<unknown> = Promise.resolve();
/** Serialises commits in this (single) application instance. */
export function withImportLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
}
export const findBatch = (batchId: string) => readJsonArraySafe<ImportBatch>(IMPORTS).find((b) => b.batchId === batchId) || null;
export const listBatches = () => readJsonArraySafe<ImportBatch>(IMPORTS);
export function recordBatch(b: ImportBatch): Promise<ImportBatch> {
  return mutateJsonStores<ImportBatch>([IMPORTS], (rows) => {
    const list = rows[IMPORTS] as ImportBatch[];
    const existing = list.find((x) => x.batchId === b.batchId);
    if (existing) return { rows: null, result: existing };
    return { rows: { [IMPORTS]: [...list, b] }, result: b };
  });
}
export function categoryOfSeries(series: { examTag?: unknown }) { return categoryForTag(series?.examTag); }
