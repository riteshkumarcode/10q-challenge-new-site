// Strict RFC 4180 CSV parser for admin imports (quoted fields, "" escapes, CRLF/LF, BOM).
// Malformed input (unterminated quote, stray quote inside an unquoted field) is rejected,
// never guessed at, so no row is silently misread.
export interface ParsedCsv { headers: string[]; rows: string[][] }

export function parseCsv(text: string): { ok: true; csv: ParsedCsv } | { ok: false; error: string } {
  const src = text.replace(/^﻿/, '');
  const records: string[][] = [];
  let field = '';
  let record: string[] = [];
  let i = 0;
  let inQuotes = false;
  let fieldStarted = false;
  let line = 1;
  while (i < src.length) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i += 2; continue; }
        inQuotes = false; i++;
        const next = src[i];
        if (next !== undefined && next !== ',' && next !== '\n' && next !== '\r') return { ok: false, error: `Line ${line}: unexpected character after a closing quote.` };
        continue;
      }
      if (ch === '\n') line++;
      field += ch; i++; continue;
    }
    if (ch === '"') {
      if (fieldStarted && field.length > 0) return { ok: false, error: `Line ${line}: a quote appears inside an unquoted field.` };
      inQuotes = true; fieldStarted = true; i++; continue;
    }
    if (ch === ',') { record.push(field); field = ''; fieldStarted = false; i++; continue; }
    if (ch === '\r' || ch === '\n') {
      record.push(field); field = ''; fieldStarted = false;
      records.push(record); record = [];
      if (ch === '\r' && src[i + 1] === '\n') i++;
      i++; line++; continue;
    }
    field += ch; fieldStarted = true; i++;
  }
  if (inQuotes) return { ok: false, error: 'The file ends inside a quoted field (unterminated quote).' };
  if (fieldStarted || field.length > 0 || record.length > 0) { record.push(field); records.push(record); }
  const nonEmpty = records.filter((r) => !(r.length === 1 && r[0].trim() === ''));
  if (nonEmpty.length === 0) return { ok: false, error: 'The file is empty.' };
  const headers = nonEmpty[0].map((h) => h.trim());
  return { ok: true, csv: { headers, rows: nonEmpty.slice(1) } };
}
