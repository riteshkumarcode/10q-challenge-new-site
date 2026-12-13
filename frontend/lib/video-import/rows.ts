// ==============================================================================
// Turns the positioned text lines of an import PDF into candidate rows:
//   Topic | Video Title | Vimeo URL  (+ optional Course, Subject, Chapter, Description, Sequence)
//
// Strategy:
//   1. Header table: a line naming a Topic column and a URL / Vimeo / Link column defines the
//      columns by x position; every later text item is placed in the column whose header starts
//      at or left of it. A row starts on a line whose URL cell starts a link (or whose sequence
//      cell is a number); other lines continue the open row (wrapped cell text, wrapped URLs).
//      A repeated header on later pages is skipped.
//   2. No header: every line holding a Vimeo link is a row; the text before the link is split on
//      column gaps (tabs) or " | " / " – " separators into [sequence] topic [title] [description].
//   3. Document defaults: lines like "Course: …", "Subject: …", "Chapter: …" apply to all rows.
// Nothing here decides what gets imported: the admin reviews every row in the preview.
// ==============================================================================
import type { TextLine, TextItem } from './pdf-text';
import { looksLikeVimeo } from './vimeo';

export type ImportField = 'sequence' | 'course' | 'subject' | 'chapter' | 'topic' | 'title' | 'url' | 'description';

export interface ExtractedRow {
  rowNo: number;
  page: number;
  sequence: string;
  course: string;
  subject: string;
  chapter: string;
  topic: string;
  title: string;
  url: string;
  description: string;
}

export interface RowParseResult {
  rows: ExtractedRow[];
  layout: 'TABLE_HEADER' | 'LINE_BY_LINE' | 'NONE';
  columns: ImportField[];
  defaults: { course: string; subject: string; chapter: string };
  warnings: string[];
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function classifyHeader(text: string): ImportField | null {
  if (/^\s*(#|no\.?|s\.\s*no\.?)\s*$/i.test(text)) return 'sequence';
  const t = norm(text);
  if (!t) return null;
  if (/^(s ?no|sl ?no|sr ?no|serial( no| number)?|no|#|seq|sequence( no)?|order|sort order|display order|lecture no|video no)$/.test(t)) return 'sequence';
  if (/^(course|course name|course id)$/.test(t)) return 'course';
  if (/^(subject|subject name|subject id)$/.test(t)) return 'subject';
  if (/^(chapter|chapter name|chapter id)$/.test(t)) return 'chapter';
  if (/^(topic|topic name|topics|topic title)$/.test(t)) return 'topic';
  if (/^(video title|title|video name|lecture title|lecture name|video)$/.test(t)) return 'title';
  if (/(url|link|vimeo)/.test(t)) return 'url';
  if (/^(description|video description|notes|remarks|details)$/.test(t)) return 'description';
  return null;
}

/** Splits a line into cells by visible gaps (same rule as the line text tabs). */
function cells(line: TextLine): Array<{ x: number; text: string }> {
  const out: Array<{ x: number; x2: number; text: string; size: number }> = [];
  for (const it of line.items) {
    const last = out[out.length - 1];
    const unit = Math.max(it.size, last?.size || 0);
    if (last && it.x - last.x2 <= unit * 0.6) {
      const gap = it.x - last.x2;
      last.text += (gap > unit * 0.15 && !last.text.endsWith(' ') && !it.text.startsWith(' ') ? ' ' : '') + it.text;
      last.x2 = it.x2;
    } else out.push({ x: it.x, x2: it.x2, text: it.text, size: it.size });
  }
  return out.map((c) => ({ x: c.x, text: c.text.replace(/\s+/g, ' ').trim() })).filter((c) => c.text);
}

type ColField = ImportField | 'ignore';
interface Header { index: number; end: number; cols: Array<{ field: ColField; x: number }> }

/**
 * Finds the header line. Header cells that wrap onto following lines ("S." / "No.") are merged
 * before the cells are classified. Unknown header cells stay as ignored columns so their content
 * never leaks into a neighbouring column.
 */
function findHeader(lines: TextLine[]): Header | null {
  for (let i = 0; i < lines.length; i++) {
    const cs = cells(lines[i]).map((c) => ({ ...c }));
    if (cs.length < 2) continue;
    let end = i;
    const size = Math.max(...lines[i].items.map((x) => x.size));
    for (let j = i + 1; j < lines.length && j <= i + 3; j++) {
      const l = lines[j];
      if (l.page !== lines[i].page || Math.abs(lines[end].y - l.y) > size * 1.6 || looksLikeVimeo(l.text)) break;
      const next = cells(l);
      if (!next.every((c) => cs.some((h) => Math.abs(h.x - c.x) <= 4))) break;
      for (const c of next) { const h = cs.find((k) => Math.abs(k.x - c.x) <= 4)!; h.text = `${h.text} ${c.text}`; }
      end = j;
    }
    const cols: Array<{ field: ColField; x: number }> = [];
    for (const c of cs) {
      const f = classifyHeader(c.text);
      cols.push({ field: f && !cols.some((k) => k.field === f) ? f : 'ignore', x: c.x });
    }
    if (cols.some((c) => c.field === 'url') && (cols.some((c) => c.field === 'topic') || cols.some((c) => c.field === 'title'))) {
      return { index: i, end, cols: cols.sort((a, b) => a.x - b.x) };
    }
  }
  return null;
}

const DEFAULT_RE = /^\s*(course|subject|chapter)(?:\s*name)?\s*[:\-–]\s*(.+?)\s*$/i;

function readDefaults(lines: TextLine[], upTo: number): RowParseResult['defaults'] {
  const d = { course: '', subject: '', chapter: '' };
  for (let i = 0; i < upTo; i++) {
    const m = DEFAULT_RE.exec(lines[i].text.replace(/\t/g, ' '));
    if (m) (d as any)[m[1].toLowerCase()] = m[2].trim();
  }
  return d;
}

const emptyRow = (rowNo: number, page: number): ExtractedRow => ({ rowNo, page, sequence: '', course: '', subject: '', chapter: '', topic: '', title: '', url: '', description: '' });

function appendCell(row: ExtractedRow, field: ImportField, text: string) {
  const cur = (row as any)[field] as string;
  if (field === 'url') (row as any)[field] = cur + text.replace(/\s+/g, '');
  else (row as any)[field] = cur ? `${cur} ${text}` : text;
}

function tableRows(lines: TextLine[], header: Header): ExtractedRow[] {
  const cols = header.cols;
  const headerSig = norm(lines[header.index].text);
  const colFor = (it: TextItem): ColField => {
    let best: ColField = cols[0].field;
    for (const c of cols) if (c.x <= it.x + 3) best = c.field;
    return best;
  };
  const hasSeq = cols.some((c) => c.field === 'sequence');
  const rows: ExtractedRow[] = [];
  let open: ExtractedRow | null = null;
  let prevLine: TextLine | null = null;
  for (let i = header.end + 1; i < lines.length; i++) {
    const line = lines[i];
    if (norm(line.text) === headerSig) { prevLine = null; continue; } // header repeated on a new page
    // Column texts for this line, joined with the same gap rule as the line text.
    const parts = new Map<ColField, TextItem[]>();
    for (const it of line.items) { const f = colFor(it); parts.set(f, [...(parts.get(f) || []), it]); }
    const byCol = new Map<ColField, string>();
    for (const [f, its] of parts) {
      let t = ''; let prev: TextItem | null = null;
      for (const it of its) {
        if (prev && f !== 'url') { const gap = it.x - prev.x2; if (gap > Math.max(prev.size, it.size) * 0.15 && !t.endsWith(' ') && !it.text.startsWith(' ')) t += ' '; }
        t += it.text; prev = it;
      }
      byCol.set(f, t.replace(/\s+/g, f === 'url' ? '' : ' ').trim());
    }
    const urlCell = byCol.get('url') || '';
    const seqCell = byCol.get('sequence') || '';
    const startsRow = looksLikeVimeo(urlCell) || /^https?:/i.test(urlCell) || (hasSeq && /^\d{1,4}\.?$/.test(seqCell));
    const size = Math.max(...line.items.map((x) => x.size));
    // A continuation (wrapped cell text) sits one line height below the previous line of the row.
    const adjacent = !!prevLine && prevLine.page === line.page && Math.abs(prevLine.y - line.y) <= Math.max(size, 6) * 1.6;
    if (startsRow) {
      open = emptyRow(rows.length + 1, line.page);
      rows.push(open);
    } else if (!open || !adjacent) {
      if (open && !adjacent) open = null; // left the table (titles, footers, notes)
      prevLine = null;
      continue;
    }
    for (const [f, v] of byCol) if (v && f !== 'ignore') appendCell(open!, f, v);
    prevLine = line;
  }
  for (const r of rows) r.sequence = r.sequence.replace(/\.$/, '');
  return rows;
}

function lineRows(lines: TextLine[]): ExtractedRow[] {
  const rows: ExtractedRow[] = [];
  for (const line of lines) {
    const text = line.text;
    const m = /((?:https?:\/\/)?(?:www\.|player\.|m\.)?vimeo\.com\/[^\s]+)/i.exec(text);
    if (!m) continue;
    const before = text.slice(0, m.index);
    const after = text.slice(m.index + m[0].length).replace(/^[\s|–-]+/, '').trim();
    let parts = before.split(/\t|\s+\|\s+|\s+[–—]\s+|\s+-\s+/).map((s) => s.trim()).filter(Boolean);
    const row = emptyRow(rows.length + 1, line.page);
    if (parts.length && /^\d{1,4}[.)]?$/.test(parts[0])) { row.sequence = parts[0].replace(/[.)]$/, ''); parts = parts.slice(1); }
    if (parts.length >= 1 && /^\d{1,4}[.)]\s+/.test(parts[0])) { row.sequence = parts[0].match(/^\d+/)![0]; parts[0] = parts[0].replace(/^\d{1,4}[.)]\s+/, ''); }
    row.topic = parts[0] || '';
    row.title = parts[1] || parts[0] || '';
    row.description = [parts.slice(2).join(' '), after].filter(Boolean).join(' ').trim();
    row.url = m[1].replace(/\s+/g, '');
    rows.push(row);
  }
  return rows;
}

export function parseImportRows(lines: TextLine[]): RowParseResult {
  const warnings: string[] = [];
  const header = findHeader(lines);
  if (header) {
    const rows = tableRows(lines, header);
    const defaults = readDefaults(lines, header.index);
    if (rows.length > 0) {
      for (const r of rows) if (!r.title && r.topic) r.title = r.topic;
      if (!header.cols.some((c) => c.field === 'topic')) warnings.push('No "Topic" column was found; each row\'s video title is used as its topic name. Check the topic matches in the preview.');
      for (const r of rows) if (!r.topic && r.title) r.topic = r.title;
      return { rows, layout: 'TABLE_HEADER', columns: header.cols.map((c) => c.field).filter((f): f is ImportField => f !== 'ignore'), defaults, warnings };
    }
    warnings.push('A table header was found but no rows with a Vimeo link were found under it.');
  }
  const rows = lineRows(lines);
  const defaults = readDefaults(lines, lines.length);
  if (rows.length === 0) {
    warnings.push('No Vimeo links were found in this PDF. Each row needs a link such as https://vimeo.com/123456789.');
    return { rows, layout: 'NONE', columns: [], defaults, warnings };
  }
  if (!header) warnings.push('No table header (Topic / Video Title / Vimeo URL) was found; rows were read line by line. Check every topic and title in the preview.');
  return { rows, layout: 'LINE_BY_LINE', columns: ['sequence', 'topic', 'title', 'url', 'description'], defaults, warnings };
}
