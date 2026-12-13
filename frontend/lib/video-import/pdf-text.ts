// ==============================================================================
// Minimal, dependency-free PDF text extractor for the Video Master bulk import.
//
// It reads the text a PDF draws, with positions, so table rows can be rebuilt:
//   * objects (also inside compressed object streams), FlateDecode / ASCIIHex / ASCII85 streams
//     (PNG predictors supported);
//   * page tree with inherited resources, content streams (single or arrays);
//   * fonts: ToUnicode CMaps (bfchar / bfrange, 1- and 2-byte codes), simple fonts with
//     WinAnsi / Standard encodings and /Differences glyph names; glyph widths for positions;
//   * text operators Tj TJ ' " Td TD Tm T* TL Tc Tw Tz Ts Tf BT/ET, graphics cm q Q.
// It does NOT do OCR: a scanned (image-only) PDF yields no text and is reported as such.
// Encrypted PDFs are refused. Input size is capped by the caller; parsing is bounded here.
// ==============================================================================
import zlib from 'zlib';

export class PdfExtractError extends Error {
  constructor(public code: 'NOT_PDF' | 'ENCRYPTED' | 'NO_PAGES' | 'NO_TEXT' | 'TOO_COMPLEX' | 'CORRUPT', message: string) {
    super(message);
    this.name = 'PdfExtractError';
  }
}

export interface TextItem { page: number; x: number; y: number; x2: number; size: number; text: string }
export interface TextLine { page: number; y: number; items: TextItem[]; text: string }
export interface PdfTextResult { pageCount: number; items: TextItem[]; lines: TextLine[]; unmappedGlyphs: number }

type PdfName = { n: string };
type PdfRef = { r: number; g: number };
type PdfStream = { dict: Record<string, any>; raw: Buffer };
const isName = (v: any): v is PdfName => !!v && typeof v === 'object' && typeof v.n === 'string' && Object.keys(v).length === 1;
const isRef = (v: any): v is PdfRef => !!v && typeof v === 'object' && typeof v.r === 'number' && typeof v.g === 'number';
const isStream = (v: any): v is PdfStream => !!v && typeof v === 'object' && Buffer.isBuffer(v.raw);
const isDict = (v: any): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v) && !isName(v) && !isRef(v) && !isStream(v) && !Buffer.isBuffer(v);

const MAX_OBJECTS = 200000;
const MAX_OPS = 2_000_000;
const MAX_DECODED = 64 * 1024 * 1024;

// ------------------------------------------------------------------ lexer / parser
const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set([40, 41, 60, 62, 91, 93, 123, 125, 47, 37]);

class Parser {
  pos = 0;
  constructor(public buf: Buffer, start = 0) { this.pos = start; }
  skipWs() {
    const b = this.buf;
    while (this.pos < b.length) {
      const c = b[this.pos];
      if (WS.has(c)) this.pos++;
      else if (c === 37) { while (this.pos < b.length && b[this.pos] !== 10 && b[this.pos] !== 13) this.pos++; }
      else break;
    }
  }
  regular(): string {
    const b = this.buf; const s = this.pos;
    while (this.pos < b.length && !WS.has(b[this.pos]) && !DELIM.has(b[this.pos])) this.pos++;
    return b.toString('latin1', s, this.pos);
  }
  literalString(): Buffer {
    const b = this.buf; this.pos++; let depth = 1; const out: number[] = [];
    while (this.pos < b.length) {
      const c = b[this.pos++];
      if (c === 92) {
        const n = b[this.pos++];
        if (n === 110) out.push(10); else if (n === 114) out.push(13); else if (n === 116) out.push(9);
        else if (n === 98) out.push(8); else if (n === 102) out.push(12);
        else if (n === 13) { if (b[this.pos] === 10) this.pos++; }
        else if (n === 10) { /* line continuation */ }
        else if (n >= 48 && n <= 55) {
          let v = n - 48;
          for (let k = 0; k < 2 && b[this.pos] >= 48 && b[this.pos] <= 55; k++) v = v * 8 + (b[this.pos++] - 48);
          out.push(v & 255);
        } else out.push(n);
      } else if (c === 40) { depth++; out.push(c); }
      else if (c === 41) { if (--depth === 0) break; out.push(c); }
      else out.push(c);
    }
    return Buffer.from(out);
  }
  hexString(): Buffer {
    const b = this.buf; this.pos++; let hex = '';
    while (this.pos < b.length && b[this.pos] !== 62) { const ch = String.fromCharCode(b[this.pos++]); if (/[0-9a-fA-F]/.test(ch)) hex += ch; }
    this.pos++;
    if (hex.length % 2) hex += '0';
    return Buffer.from(hex, 'hex');
  }
  name(): PdfName {
    this.pos++;
    const raw = this.regular();
    return { n: raw.replace(/#([0-9a-fA-F]{2})/g, (_m, h) => String.fromCharCode(parseInt(h, 16))) };
  }
  /** Parses one value. Returns undefined at an operator / end. */
  value(): any {
    this.skipWs();
    const b = this.buf;
    if (this.pos >= b.length) return undefined;
    const c = b[this.pos];
    if (c === 47) return this.name();
    if (c === 40) return this.literalString();
    if (c === 60) {
      if (b[this.pos + 1] === 60) {
        this.pos += 2; const d: Record<string, any> = {};
        for (;;) {
          this.skipWs();
          if (this.pos >= b.length) break;
          if (b[this.pos] === 62 && b[this.pos + 1] === 62) { this.pos += 2; break; }
          const k = this.value();
          if (!isName(k)) { if (k === undefined) { this.pos++; } continue; }
          d[k.n] = this.value();
        }
        return d;
      }
      return this.hexString();
    }
    if (c === 91) {
      this.pos++; const a: any[] = [];
      for (;;) {
        this.skipWs();
        if (this.pos >= b.length) break;
        if (b[this.pos] === 93) { this.pos++; break; }
        const v = this.value();
        if (v === undefined) { this.pos++; continue; }
        a.push(v);
      }
      return a;
    }
    if (c === 93 || c === 62 || c === 41 || c === 123 || c === 125) { this.pos++; return undefined; }
    const save = this.pos;
    const tok = this.regular();
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(tok)) {
      // integer followed by "g R" is a reference
      if (/^\d+$/.test(tok)) {
        const after = this.pos;
        this.skipWs(); const g = this.regular();
        if (/^\d+$/.test(g)) { this.skipWs(); const r = this.regular(); if (r === 'R') return { r: Number(tok), g: Number(g) }; }
        this.pos = after;
      }
      return Number(tok);
    }
    if (tok === 'true') return true;
    if (tok === 'false') return false;
    if (tok === 'null') return null;
    this.pos = save;
    return undefined;
  }
}

// ------------------------------------------------------------------ filters
function pngUnpredict(data: Buffer, columns: number, colors: number, bpc: number): Buffer {
  const bpp = Math.max(1, Math.ceil((colors * bpc) / 8));
  const rowLen = Math.ceil((columns * colors * bpc) / 8);
  const out: Buffer[] = []; let prev = Buffer.alloc(rowLen);
  for (let i = 0; i + rowLen < data.length + 1 && i < data.length; i += rowLen + 1) {
    const type = data[i]; const row = Buffer.from(data.subarray(i + 1, i + 1 + rowLen));
    for (let x = 0; x < row.length; x++) {
      const a = x >= bpp ? row[x - bpp] : 0, up = prev[x] || 0, c = x >= bpp ? prev[x - bpp] || 0 : 0;
      if (type === 1) row[x] = (row[x] + a) & 255;
      else if (type === 2) row[x] = (row[x] + up) & 255;
      else if (type === 3) row[x] = (row[x] + ((a + up) >> 1)) & 255;
      else if (type === 4) { const p = a + up - c, pa = Math.abs(p - a), pb = Math.abs(p - up), pc = Math.abs(p - c); row[x] = (row[x] + (pa <= pb && pa <= pc ? a : pb <= pc ? up : c)) & 255; }
    }
    out.push(row); prev = row;
  }
  return Buffer.concat(out);
}

function ascii85(data: Buffer): Buffer {
  const s = data.toString('latin1').replace(/\s+/g, '').replace(/^<~/, '').replace(/~>.*$/, '');
  const out: number[] = []; let group: number[] = [];
  for (const ch of s) {
    if (ch === 'z' && group.length === 0) { out.push(0, 0, 0, 0); continue; }
    group.push(ch.charCodeAt(0) - 33);
    if (group.length === 5) { let v = 0; for (const g of group) v = v * 85 + g; out.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255); group = []; }
  }
  if (group.length) { const n = group.length; while (group.length < 5) group.push(84); let v = 0; for (const g of group) v = v * 85 + g; const bytes = [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]; out.push(...bytes.slice(0, n - 1)); }
  return Buffer.from(out);
}

function inflate(data: Buffer): Buffer {
  try { return zlib.inflateSync(data, { maxOutputLength: MAX_DECODED }); } catch {}
  try { return zlib.inflateRawSync(data, { maxOutputLength: MAX_DECODED }); } catch {}
  // Truncated streams: take what decodes.
  try { return zlib.inflateSync(data, { finishFlush: zlib.constants.Z_SYNC_FLUSH, maxOutputLength: MAX_DECODED }); } catch {}
  throw new PdfExtractError('CORRUPT', 'A compressed part of the PDF could not be decoded.');
}

// ------------------------------------------------------------------ document
class PdfDoc {
  objects = new Map<number, any>();
  constructor(public buf: Buffer) {}

  resolve(v: any, depth = 0): any {
    while (isRef(v) && depth++ < 32) v = this.objects.get(v.r);
    return v;
  }

  decode(stream: PdfStream): Buffer {
    let data = stream.raw;
    const fRaw = this.resolve(stream.dict.Filter);
    const filters: string[] = (Array.isArray(fRaw) ? fRaw : fRaw ? [fRaw] : []).map((f: any) => (isName(f) ? f.n : String(f)));
    const pRaw = this.resolve(stream.dict.DecodeParms);
    const parms: any[] = Array.isArray(pRaw) ? pRaw : [pRaw];
    filters.forEach((f, i) => {
      const p = this.resolve(parms[i]) || {};
      if (f === 'FlateDecode' || f === 'Fl') {
        data = inflate(data);
        const pred = Number(p.Predictor || 1);
        if (pred >= 10) data = pngUnpredict(data, Number(p.Columns || 1), Number(p.Colors || 1), Number(p.BitsPerComponent || 8));
      } else if (f === 'ASCIIHexDecode' || f === 'AHx') {
        data = Buffer.from(data.toString('latin1').replace(/[^0-9a-fA-F]/g, '').replace(/^(.(..)*)$/, '$10'), 'hex');
      } else if (f === 'ASCII85Decode' || f === 'A85') {
        data = ascii85(data);
      } else {
        throw new PdfExtractError('TOO_COMPLEX', `Unsupported PDF compression (${f}).`);
      }
      if (data.length > MAX_DECODED) throw new PdfExtractError('TOO_COMPLEX', 'The PDF is too large to read.');
    });
    return data;
  }

  /** Parses "N G obj ... endobj" at offset; returns the value (stream objects get their raw bytes). */
  parseObjectAt(start: number): any {
    const p = new Parser(this.buf, start);
    const val = p.value();
    p.skipWs();
    if (isDict(val) && this.buf.toString('latin1', p.pos, p.pos + 6) === 'stream') {
      let s = p.pos + 6;
      if (this.buf[s] === 13) s++;
      if (this.buf[s] === 10) s++;
      const lenVal = val.Length;
      let len = typeof lenVal === 'number' ? lenVal : -1;
      if (isRef(lenVal)) { const r = this.objects.get(lenVal.r); if (typeof r === 'number') len = r; }
      let end = len >= 0 ? s + len : -1;
      if (end < 0 || end > this.buf.length || this.buf.toString('latin1', end, end + 30).indexOf('endstream') < 0) {
        const idx = this.buf.indexOf('endstream', s, 'latin1');
        end = idx < 0 ? this.buf.length : idx;
        while (end > s && (this.buf[end - 1] === 10 || this.buf[end - 1] === 13)) end--;
      }
      return { dict: val, raw: this.buf.subarray(s, end) } as PdfStream;
    }
    return val;
  }

  load() {
    const src = this.buf.toString('latin1');
    if (!/^%PDF-/.test(src.slice(0, 1024).trimStart()) && src.indexOf('%PDF-') < 0) throw new PdfExtractError('NOT_PDF', 'The file is not a PDF.');
    if (/\/Encrypt\s*(\d+\s+\d+\s+R|<<)/.test(src)) throw new PdfExtractError('ENCRYPTED', 'The PDF is password-protected or encrypted. Save an unprotected copy and upload that.');
    const re = /(\d+)\s+(\d+)\s+obj\b/g;
    const found: Array<{ num: number; at: number }> = [];
    let m: RegExpExecArray | null;
    while ((m = re.exec(src))) {
      found.push({ num: Number(m[1]), at: m.index + m[0].length });
      if (found.length > MAX_OBJECTS) throw new PdfExtractError('TOO_COMPLEX', 'The PDF has too many objects.');
    }
    // Two passes so indirect /Length values resolve.
    for (const f of found) { try { const v = this.parseObjectAt(f.at); if (typeof v === 'number') this.objects.set(f.num, v); } catch {} }
    for (const f of found) {
      try { this.objects.set(f.num, this.parseObjectAt(f.at)); } catch {}
    }
    // Object streams
    for (const [, v] of [...this.objects]) {
      if (!isStream(v) || !isName(v.dict.Type) || v.dict.Type.n !== 'ObjStm') continue;
      try {
        const data = this.decode(v);
        const n = Number(v.dict.N), first = Number(v.dict.First);
        const head = new Parser(data, 0); const pairs: number[] = [];
        for (let i = 0; i < n * 2; i++) { const x = head.value(); if (typeof x !== 'number') break; pairs.push(x); }
        for (let i = 0; i + 1 < pairs.length; i += 2) {
          if (this.objects.has(pairs[i])) continue;
          const val = new Parser(data, first + pairs[i + 1]).value();
          if (val !== undefined) this.objects.set(pairs[i], val);
        }
      } catch {}
    }
  }

  pages(): Array<{ dict: Record<string, any>; resources: any }> {
    const out: Array<{ dict: Record<string, any>; resources: any }> = [];
    const seen = new Set<any>();
    const walk = (node: any, inherited: any, depth: number) => {
      const d = this.resolve(node);
      if (!isDict(d) || seen.has(d) || depth > 64) return;
      seen.add(d);
      const res = d.Resources !== undefined ? d.Resources : inherited;
      const type = isName(d.Type) ? d.Type.n : '';
      if (type === 'Pages' || Array.isArray(this.resolve(d.Kids))) {
        for (const k of this.resolve(d.Kids) || []) walk(k, res, depth + 1);
      } else if (type === 'Page' || d.Contents !== undefined) {
        out.push({ dict: d, resources: res });
      }
    };
    const catalog = [...this.objects.values()].find((v) => isDict(v) && isName(v.Type) && v.Type.n === 'Catalog');
    if (catalog) walk(catalog.Pages, undefined, 0);
    if (out.length === 0) {
      const nums = [...this.objects.keys()].sort((a, b) => a - b);
      for (const k of nums) {
        const v = this.objects.get(k);
        if (isDict(v) && isName(v.Type) && v.Type.n === 'Page') out.push({ dict: v, resources: v.Resources });
      }
    }
    return out;
  }
}

// ------------------------------------------------------------------ fonts
const WIN_ANSI_EXTRA: Record<number, number> = {
  0x80: 0x20ac, 0x82: 0x201a, 0x83: 0x0192, 0x84: 0x201e, 0x85: 0x2026, 0x86: 0x2020, 0x87: 0x2021, 0x88: 0x02c6, 0x89: 0x2030,
  0x8a: 0x0160, 0x8b: 0x2039, 0x8c: 0x0152, 0x8e: 0x017d, 0x91: 0x2018, 0x92: 0x2019, 0x93: 0x201c, 0x94: 0x201d, 0x95: 0x2022,
  0x96: 0x2013, 0x97: 0x2014, 0x98: 0x02dc, 0x99: 0x2122, 0x9a: 0x0161, 0x9b: 0x203a, 0x9c: 0x0153, 0x9e: 0x017e, 0x9f: 0x0178,
};
const GLYPHS: Record<string, string> = {
  space: ' ', exclam: '!', quotedbl: '"', numbersign: '#', dollar: '$', percent: '%', ampersand: '&', quotesingle: "'", quoteright: '’',
  quoteleft: '‘', parenleft: '(', parenright: ')', asterisk: '*', plus: '+', comma: ',', hyphen: '-', minus: '-', period: '.', slash: '/',
  zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', colon: ':', semicolon: ';',
  less: '<', equal: '=', greater: '>', question: '?', at: '@', bracketleft: '[', backslash: '\\', bracketright: ']', asciicircum: '^',
  underscore: '_', grave: '`', braceleft: '{', bar: '|', braceright: '}', asciitilde: '~', endash: '–', emdash: '—',
  quotedblleft: '“', quotedblright: '”', bullet: '•', ellipsis: '…', fi: 'fi', fl: 'fl', nbspace: ' ', uni00A0: ' ',
};
function glyphToText(name: string): string | null {
  if (GLYPHS[name] !== undefined) return GLYPHS[name];
  if (/^[A-Za-z]$/.test(name)) return name;
  const u = /^uni([0-9A-Fa-f]{4})$/.exec(name) || /^u([0-9A-Fa-f]{4,6})$/.exec(name);
  if (u) return String.fromCodePoint(parseInt(u[1], 16));
  const base = name.split('.')[0];
  if (base !== name) return glyphToText(base);
  return null;
}

interface FontInfo {
  twoByte: boolean;
  codeLengths: number[]; // byte lengths of codes, from CMap codespace ranges (ToUnicode)
  map: Map<number, string>;
  simple: boolean;
  differences: Map<number, string>;
  widths: (code: number) => number; // 1/1000 text space units
  unicodeless: boolean;
}

function parseCMap(data: Buffer): { map: Map<number, string>; lengths: number[] } {
  const map = new Map<number, string>(); const lengths = new Set<number>();
  const s = data.toString('latin1');
  const hexToStr = (h: string) => { const b = Buffer.from(h.length % 4 ? h.padStart(Math.ceil(h.length / 4) * 4, '0') : h, 'hex'); let out = ''; for (let i = 0; i + 1 < b.length; i += 2) out += String.fromCharCode(b.readUInt16BE(i)); return out; };
  for (const block of s.match(/begincodespacerange([\s\S]*?)endcodespacerange/g) || []) {
    for (const mm of block.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) lengths.add(mm[1].length / 2);
  }
  for (const block of s.match(/beginbfchar([\s\S]*?)endbfchar/g) || []) {
    for (const mm of block.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g)) { map.set(parseInt(mm[1], 16), hexToStr(mm[2])); lengths.add(mm[1].length / 2); }
  }
  for (const block of s.match(/beginbfrange([\s\S]*?)endbfrange/g) || []) {
    for (const mm of block.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<[0-9a-fA-F]*>|\[[^\]]*\])/g)) {
      const lo = parseInt(mm[1], 16), hi = parseInt(mm[2], 16);
      lengths.add(mm[1].length / 2);
      if (hi - lo > 65535) continue;
      if (mm[3].startsWith('[')) {
        const items = [...mm[3].matchAll(/<([0-9a-fA-F]*)>/g)].map((x) => x[1]);
        items.forEach((h, i) => { if (lo + i <= hi) map.set(lo + i, hexToStr(h)); });
      } else {
        const h = mm[3].slice(1, -1); const base = hexToStr(h);
        for (let c = lo; c <= hi; c++) {
          const last = base.charCodeAt(base.length - 1) + (c - lo);
          map.set(c, base.slice(0, -1) + String.fromCharCode(last));
        }
      }
    }
  }
  return { map, lengths: [...lengths].filter((n) => n >= 1 && n <= 4).sort((a, b) => a - b) };
}

function buildFont(doc: PdfDoc, fontRef: any): FontInfo {
  const f = doc.resolve(fontRef) || {};
  const subtype = isName(f.Subtype) ? f.Subtype.n : '';
  const type0 = subtype === 'Type0';
  let map = new Map<number, string>(); let lengths: number[] = [];
  const tu = doc.resolve(f.ToUnicode);
  if (isStream(tu)) { try { const c = parseCMap(doc.decode(tu)); map = c.map; lengths = c.lengths; } catch {} }
  const differences = new Map<number, string>();
  let baseEnc = 'StandardEncoding';
  const enc = doc.resolve(f.Encoding);
  if (isName(enc)) baseEnc = enc.n;
  else if (isDict(enc)) {
    if (isName(enc.BaseEncoding)) baseEnc = enc.BaseEncoding.n;
    let code = 0;
    for (const d of doc.resolve(enc.Differences) || []) {
      if (typeof d === 'number') code = d; else if (isName(d)) differences.set(code++, d.n);
    }
  }
  void baseEnc;
  // widths
  let widths: (code: number) => number = () => 500;
  if (type0) {
    const desc = doc.resolve((doc.resolve(f.DescendantFonts) || [])[0]) || {};
    const dw = Number(doc.resolve(desc.DW) ?? 1000);
    const w = doc.resolve(desc.W) || []; const table = new Map<number, number>();
    for (let i = 0; i < w.length;) {
      const a = doc.resolve(w[i]); const b = doc.resolve(w[i + 1]);
      if (Array.isArray(b)) { b.forEach((x: any, k: number) => table.set(a + k, Number(doc.resolve(x)))); i += 2; }
      else { const v = Number(doc.resolve(w[i + 2])); for (let c = a; c <= b && c - a < 65536; c++) table.set(c, v); i += 3; }
    }
    widths = (c) => table.get(c) ?? dw;
  } else {
    const first = Number(doc.resolve(f.FirstChar) ?? 0); const ws = doc.resolve(f.Widths);
    if (Array.isArray(ws)) widths = (c) => { const v = Number(doc.resolve(ws[c - first])); return Number.isFinite(v) && v > 0 ? v : 500; };
  }
  return { twoByte: type0, codeLengths: lengths.length ? lengths : [type0 ? 2 : 1], map, simple: !type0, differences, widths, unicodeless: map.size === 0 && type0 };
}

function decodeText(font: FontInfo | null, bytes: Buffer): { codes: number[]; text: string[]; unmapped: number } {
  const codes: number[] = []; const text: string[] = []; let unmapped = 0;
  const lens = font ? font.codeLengths : [1];
  for (let i = 0; i < bytes.length;) {
    let len = lens[0]; let code = 0;
    if (font && lens.length > 1 && font.map.size) {
      // choose the shortest length that has a mapping
      for (const L of lens) { let c = 0; for (let k = 0; k < L && i + k < bytes.length; k++) c = c * 256 + bytes[i + k]; if (font.map.has(c)) { len = L; break; } }
    }
    for (let k = 0; k < len && i + k < bytes.length; k++) code = code * 256 + bytes[i + k];
    i += Math.max(1, len);
    codes.push(code);
    let t: string | null = null;
    if (font && font.map.has(code)) t = font.map.get(code)!;
    else if (font && font.differences.has(code)) t = glyphToText(font.differences.get(code)!);
    else if (!font || font.simple) t = String.fromCharCode(WIN_ANSI_EXTRA[code] ?? code);
    if (t === null) { unmapped++; t = '�'; }
    text.push(t);
  }
  return { codes, text, unmapped };
}

// ------------------------------------------------------------------ content interpretation
type M = [number, number, number, number, number, number];
const mul = (a: M, b: M): M => [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];
const ID: M = [1, 0, 0, 1, 0, 0];

function runContent(doc: PdfDoc, content: Buffer, resources: any, pageNo: number, out: TextItem[], stats: { ops: number; unmapped: number }, depth = 0) {
  const res = doc.resolve(resources) || {};
  const fontsDict = doc.resolve(res.Font) || {};
  const fontCache = new Map<string, FontInfo>();
  const getFont = (name: string) => {
    if (!fontCache.has(name)) fontCache.set(name, buildFont(doc, fontsDict[name]));
    return fontCache.get(name)!;
  };
  let ctm: M = ID; const stack: M[] = [];
  let tm: M = ID, tlm: M = ID; let font: FontInfo | null = null; let fs = 12, tc = 0, tw = 0, th = 1, tl = 0, rise = 0;
  const p = new Parser(content, 0); const operands: any[] = [];

  const show = (bytes: Buffer) => {
    const { codes, text, unmapped } = decodeText(font, bytes);
    stats.unmapped += unmapped;
    const m = mul(tm, ctm);
    const start = mul([1, 0, 0, 1, 0, rise], m);
    let adv = 0;
    codes.forEach((c, i) => {
      const w = (font ? font.widths(c) : 500) / 1000;
      adv += (w * fs + tc + (text[i] === ' ' && bytes.length === codes.length ? tw : 0)) * th;
    });
    const sx = Math.hypot(m[0], m[1]) || 1;
    const size = Math.abs(fs) * (Math.hypot(m[2], m[3]) || 1);
    out.push({ page: pageNo, x: start[4], y: start[5], x2: start[4] + adv * sx, size: size || 10, text: text.join('') });
    tm = mul([1, 0, 0, 1, adv, 0], tm);
  };

  for (;;) {
    if (++stats.ops > MAX_OPS) throw new PdfExtractError('TOO_COMPLEX', 'The PDF is too complex to read.');
    p.skipWs();
    if (p.pos >= content.length) break;
    const c = content[p.pos];
    const isOperandStart = c === 47 || c === 40 || c === 60 || c === 91 || c === 43 || c === 45 || c === 46 || (c >= 48 && c <= 57);
    if (isOperandStart) {
      const before = p.pos;
      const v = p.value();
      if (v === undefined && p.pos === before) p.pos++;
      else operands.push(v);
      continue;
    }
    const op = p.regular();
    if (!op) { p.pos++; operands.length = 0; continue; }
    const num = (i: number) => Number(operands[i]) || 0;
    switch (op) {
      case 'q': stack.push(ctm); break;
      case 'Q': ctm = stack.pop() || ID; break;
      case 'cm': if (operands.length >= 6) ctm = mul([num(0), num(1), num(2), num(3), num(4), num(5)], ctm); break;
      case 'BT': tm = ID; tlm = ID; break;
      case 'ET': break;
      case 'Tf': if (isName(operands[0])) font = getFont(operands[0].n); fs = num(1); break;
      case 'Tc': tc = num(0); break;
      case 'Tw': tw = num(0); break;
      case 'Tz': th = num(0) / 100; break;
      case 'TL': tl = num(0); break;
      case 'Ts': rise = num(0); break;
      case 'Td': tlm = mul([1, 0, 0, 1, num(0), num(1)], tlm); tm = tlm; break;
      case 'TD': tl = -num(1); tlm = mul([1, 0, 0, 1, num(0), num(1)], tlm); tm = tlm; break;
      case 'Tm': tlm = [num(0), num(1), num(2), num(3), num(4), num(5)]; tm = tlm; break;
      case 'T*': tlm = mul([1, 0, 0, 1, 0, -tl], tlm); tm = tlm; break;
      case 'Tj': if (Buffer.isBuffer(operands[0])) show(operands[0]); break;
      case "'": tlm = mul([1, 0, 0, 1, 0, -tl], tlm); tm = tlm; if (Buffer.isBuffer(operands[0])) show(operands[0]); break;
      case '"': tw = num(0); tc = num(1); tlm = mul([1, 0, 0, 1, 0, -tl], tlm); tm = tlm; if (Buffer.isBuffer(operands[2])) show(operands[2]); break;
      case 'TJ': {
        const arr = Array.isArray(operands[0]) ? operands[0] : [];
        for (const el of arr) {
          if (Buffer.isBuffer(el)) show(el);
          else if (typeof el === 'number') {
            const dx = (-el / 1000) * fs * th;
            // A large negative kerning is a visible gap: emit a space so words do not merge.
            if (el < -250 && out.length && out[out.length - 1].page === pageNo) out[out.length - 1].text += ' ';
            tm = mul([1, 0, 0, 1, dx, 0], tm);
          }
        }
        break;
      }
      case 'Do': {
        if (depth < 8 && isName(operands[0])) {
          const xo = doc.resolve((doc.resolve(res.XObject) || {})[operands[0].n]);
          if (isStream(xo) && isName(xo.dict.Subtype) && xo.dict.Subtype.n === 'Form') {
            try {
              const mtx = Array.isArray(xo.dict.Matrix) ? (xo.dict.Matrix.map(Number) as M) : ID;
              const sub: TextItem[] = [];
              runContent(doc, doc.decode(xo), xo.dict.Resources ?? resources, pageNo, sub, stats, depth + 1);
              const t = mul(mtx, ctm);
              for (const it of sub) {
                const a = mul([1, 0, 0, 1, it.x, it.y], t); const b = mul([1, 0, 0, 1, it.x2, it.y], t);
                out.push({ ...it, x: a[4], y: a[5], x2: b[4] });
              }
            } catch {}
          }
        }
        break;
      }
      case 'BI': { // inline image: skip to EI
        const idx = content.indexOf('EI', p.pos, 'latin1');
        p.pos = idx < 0 ? content.length : idx + 2;
        break;
      }
      default: break;
    }
    operands.length = 0;
  }
}

// ------------------------------------------------------------------ layout
export function groupLines(items: TextItem[]): TextLine[] {
  const lines: TextLine[] = [];
  const pages = [...new Set(items.map((i) => i.page))].sort((a, b) => a - b);
  for (const pg of pages) {
    const its = items.filter((i) => i.page === pg && i.text.trim() !== '').sort((a, b) => b.y - a.y || a.x - b.x);
    const pageLines: TextLine[] = [];
    for (const it of its) {
      const tol = Math.max(2, it.size * 0.45);
      const line = pageLines.find((l) => Math.abs(l.y - it.y) <= tol);
      if (line) line.items.push(it); else pageLines.push({ page: pg, y: it.y, items: [it], text: '' });
    }
    for (const l of pageLines) {
      l.items.sort((a, b) => a.x - b.x);
      let text = ''; let prev: TextItem | null = null;
      for (const it of l.items) {
        if (prev) {
          const gap = it.x - prev.x2; const unit = Math.max(prev.size, it.size);
          if (gap > unit * 0.6) text += '\t';
          else if (gap > unit * 0.15 && !text.endsWith(' ') && !it.text.startsWith(' ')) text += ' ';
        }
        text += it.text; prev = it;
      }
      l.text = text.replace(/[  ]+/g, ' ').trim();
    }
    pageLines.sort((a, b) => b.y - a.y);
    lines.push(...pageLines);
  }
  return lines;
}

/** Extracts positioned text from a PDF buffer. Throws PdfExtractError with a clear code. */
export function extractPdfText(buf: Buffer): PdfTextResult {
  const doc = new PdfDoc(buf);
  doc.load();
  const pages = doc.pages();
  if (pages.length === 0) throw new PdfExtractError('NO_PAGES', 'No pages could be read from this PDF.');
  const items: TextItem[] = []; const stats = { ops: 0, unmapped: 0 };
  pages.forEach((pg, i) => {
    const cRaw = doc.resolve(pg.dict.Contents);
    const parts = (Array.isArray(cRaw) ? cRaw : [cRaw]).map((x: any) => doc.resolve(x)).filter(isStream);
    const content = Buffer.concat(parts.flatMap((s: PdfStream) => { try { return [doc.decode(s), Buffer.from('\n')]; } catch { return []; } }));
    runContent(doc, content, pg.resources, i + 1, items, stats);
  });
  const visible = items.filter((it) => it.text.replace(/[\s�]/g, '') !== '');
  if (visible.length === 0) {
    throw new PdfExtractError('NO_TEXT', 'No readable text was found. The PDF is probably scanned (an image of text) and would need OCR, which this importer does not do. Export the table as a text PDF (for example "Save as PDF" from Word or Google Docs) and upload that.');
  }
  return { pageCount: pages.length, items: visible, lines: groupLines(visible), unmappedGlyphs: stats.unmapped };
}
