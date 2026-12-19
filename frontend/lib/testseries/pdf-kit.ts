// ==============================================================================
// 10Q CHALLENGE — minimal multi-page PDF layout engine (dependency-free, PDF 1.4, A4).
// Standard Helvetica / Helvetica-Bold (WinAnsi) with real AFM widths for wrapping, flowing text,
// tables with repeated header rows, vector bar / line charts, "Page X of Y" footers.
// Text is transliterated to the WinAnsi-safe ASCII range (math and non-Latin characters are
// approximated; images are not embedded).
// ==============================================================================

const W_REG = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
const W_BOLD = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584];

export type Font = 'R' | 'B';
export type RGB = [number, number, number];
export const C = {
  navy: [0.09, 0.2, 0.45] as RGB,
  accent: [0.95, 0.47, 0.1] as RGB,
  text: [0.13, 0.15, 0.2] as RGB,
  muted: [0.42, 0.45, 0.52] as RGB,
  line: [0.85, 0.87, 0.9] as RGB,
  soft: [0.95, 0.96, 0.98] as RGB,
  green: [0.13, 0.6, 0.33] as RGB,
  red: [0.84, 0.2, 0.2] as RGB,
  amber: [0.93, 0.66, 0.12] as RGB,
  grey: [0.7, 0.72, 0.76] as RGB,
  blue: [0.2, 0.45, 0.85] as RGB,
  white: [1, 1, 1] as RGB,
};

const MAP: Record<string, string> = { '—': '-', '–': '-', '‘': "'", '’': "'", '“': '"', '”': '"', '…': '...', '±': '+/-', '×': 'x', '÷': '/', '≥': '>=', '≤': '<=', '≠': '!=', '→': '->', '₹': 'Rs.', '•': '-', '°': ' deg', 'µ': 'u', 'π': 'pi', 'θ': 'theta', 'α': 'alpha', 'β': 'beta', 'λ': 'lambda', 'Δ': 'Delta', 'Ω': 'Ohm', '√': 'sqrt', '∞': 'inf', '²': '^2', '³': '^3', ' ': ' ' };
export function safe(s: unknown): string {
  return String(s ?? '').replace(/[^\x20-\x7E\n]/g, (ch) => MAP[ch] ?? (ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7E]/g, '') || '?'));
}
const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');

export function textWidth(s: string, size: number, font: Font = 'R'): number {
  const w = font === 'B' ? W_BOLD : W_REG;
  let t = 0;
  for (const ch of safe(s)) { const c = ch.charCodeAt(0); t += c >= 32 && c <= 126 ? w[c - 32] : 556; }
  return (t * size) / 1000;
}

export function wrap(s: string, width: number, size: number, font: Font = 'R'): string[] {
  const out: string[] = [];
  for (const para of safe(s).split('\n')) {
    const words = para.split(/\s+/).filter(Boolean);
    if (!words.length) { out.push(''); continue; }
    let line = '';
    for (let w of words) {
      // hard-break words longer than the line
      while (textWidth(w, size, font) > width) {
        let k = w.length;
        while (k > 1 && textWidth(w.slice(0, k), size, font) > width) k--;
        if (line) { out.push(line); line = ''; }
        out.push(w.slice(0, k));
        w = w.slice(k);
      }
      const cand = line ? `${line} ${w}` : w;
      if (textWidth(cand, size, font) <= width) line = cand;
      else { if (line) out.push(line); line = w; }
    }
    if (line) out.push(line);
  }
  return out;
}

const n = (v: number) => (Math.round(v * 100) / 100).toString();
const rgb = (c: RGB) => `${n(c[0])} ${n(c[1])} ${n(c[2])}`;

export interface Column { title: string; width: number; align?: 'L' | 'R' | 'C' }

export class PdfDoc {
  readonly W = 595.28;
  readonly H = 841.89;
  readonly M = 40;
  readonly top = 70;
  readonly bottom = 56;
  private pages: string[][] = [];
  y = 0;
  header: (doc: PdfDoc, page: number) => void = () => {};
  footerText = '';

  get contentWidth() { return this.W - 2 * this.M; }
  get page() { return this.pages.length; }
  private get ops() { return this.pages[this.pages.length - 1]; }

  addPage() {
    this.pages.push([]);
    this.y = this.H - this.top;
    this.header(this, this.pages.length);
  }

  ensure(h: number) {
    if (!this.pages.length || this.y - h < this.bottom) { this.addPage(); return true; }
    return false;
  }

  // primitives (PDF coordinates: origin bottom-left; `y` is the baseline / top as documented)
  text(x: number, y: number, s: string, size = 10, font: Font = 'R', color: RGB = C.text) {
    this.ops.push(`BT /${font === 'B' ? 'F2' : 'F1'} ${n(size)} Tf ${rgb(color)} rg ${n(x)} ${n(y)} Td (${esc(safe(s))}) Tj ET`);
  }
  textRight(xRight: number, y: number, s: string, size = 10, font: Font = 'R', color: RGB = C.text) {
    this.text(xRight - textWidth(s, size, font), y, s, size, font, color);
  }
  textCenter(xc: number, y: number, s: string, size = 10, font: Font = 'R', color: RGB = C.text) {
    this.text(xc - textWidth(s, size, font) / 2, y, s, size, font, color);
  }
  rect(x: number, y: number, w: number, h: number, fill: RGB | null, stroke: RGB | null = null, lw = 0.6) {
    const parts = [];
    if (fill) parts.push(`${rgb(fill)} rg`);
    if (stroke) parts.push(`${rgb(stroke)} RG ${n(lw)} w`);
    parts.push(`${n(x)} ${n(y)} ${n(w)} ${n(h)} re ${fill && stroke ? 'B' : fill ? 'f' : 'S'}`);
    this.ops.push(parts.join(' '));
  }
  line(x1: number, y1: number, x2: number, y2: number, color: RGB = C.line, lw = 0.6) {
    this.ops.push(`${rgb(color)} RG ${n(lw)} w ${n(x1)} ${n(y1)} m ${n(x2)} ${n(y2)} l S`);
  }
  polyline(pts: Array<[number, number]>, color: RGB, lw = 1.2) {
    if (pts.length < 2) return;
    this.ops.push(`${rgb(color)} RG ${n(lw)} w ${pts.map(([x, y], i) => `${n(x)} ${n(y)} ${i ? 'l' : 'm'}`).join(' ')} S`);
  }

  // flow helpers (use and advance this.y)
  gap(h: number) { this.y -= h; }

  heading(s: string, size = 15) {
    this.ensure(size + 26);
    this.y -= size;
    this.rect(this.M, this.y - 4, 4, size + 4, C.accent);
    this.text(this.M + 12, this.y, s, size, 'B', C.navy);
    this.y -= 12;
  }

  subheading(s: string) {
    this.ensure(30);
    this.y -= 12;
    this.text(this.M, this.y, s, 11, 'B', C.navy);
    this.y -= 8;
  }

  paragraph(s: string, size = 9.5, color: RGB = C.text, font: Font = 'R', indent = 0) {
    const lh = size * 1.38;
    for (const l of wrap(s, this.contentWidth - indent, size, font)) {
      this.ensure(lh);
      this.y -= lh;
      this.text(this.M + indent, this.y + 2, l, size, font, color);
    }
  }

  bullets(items: string[], size = 9.5) {
    const lh = size * 1.38;
    for (const it of items) {
      const lines = wrap(it, this.contentWidth - 14, size);
      lines.forEach((l, i) => {
        this.ensure(lh);
        this.y -= lh;
        if (i === 0) this.rect(this.M + 2, this.y + 4, 3, 3, C.accent);
        this.text(this.M + 12, this.y + 2, l, size);
      });
      this.y -= 2;
    }
  }

  /** Key figures as boxes in a row. */
  stats(items: Array<{ label: string; value: string; color?: RGB }>, perRow = 4) {
    const gapX = 8, h = 46;
    const w = (this.contentWidth - gapX * (perRow - 1)) / perRow;
    for (let i = 0; i < items.length; i += perRow) {
      this.ensure(h + 8);
      this.y -= h;
      items.slice(i, i + perRow).forEach((it, j) => {
        const x = this.M + j * (w + gapX);
        this.rect(x, this.y, w, h, C.soft, C.line);
        this.text(x + 8, this.y + h - 15, it.label, 7.5, 'R', C.muted);
        this.text(x + 8, this.y + 10, it.value, 14, 'B', it.color || C.navy);
      });
      this.y -= 8;
    }
  }

  /** Table with wrapped cells; the header row repeats on every page; rows never split. */
  table(cols: Column[], rows: Array<Array<string | number | null>>, opts: { size?: number; zebra?: boolean; rowColor?: (i: number) => RGB | null } = {}) {
    const size = opts.size ?? 8;
    const lh = size * 1.32, pad = 4;
    const total = cols.reduce((m, c) => m + c.width, 0);
    const scale = this.contentWidth / total;
    const widths = cols.map((c) => c.width * scale);
    const drawHeader = () => {
      const lines = cols.map((c, i) => wrap(c.title, widths[i] - 2 * pad, size, 'B'));
      const h = Math.max(...lines.map((l) => l.length)) * lh + 2 * pad;
      this.ensure(h + lh * 2);
      this.y -= h;
      this.rect(this.M, this.y, this.contentWidth, h, C.navy);
      let x = this.M;
      lines.forEach((ls, i) => {
        ls.forEach((l, k) => {
          const ty = this.y + h - pad - (k + 1) * lh + 2.5;
          const al = cols[i].align || 'L';
          if (al === 'R') this.textRight(x + widths[i] - pad, ty, l, size, 'B', C.white);
          else if (al === 'C') this.textCenter(x + widths[i] / 2, ty, l, size, 'B', C.white);
          else this.text(x + pad, ty, l, size, 'B', C.white);
        });
        x += widths[i];
      });
    };
    drawHeader();
    rows.forEach((row, r) => {
      const lines = row.map((cell, i) => wrap(cell === null || cell === undefined ? '—' : String(cell), widths[i] - 2 * pad, size));
      const h = Math.max(1, ...lines.map((l) => l.length)) * lh + 2 * pad;
      if (this.y - h < this.bottom) { this.addPage(); drawHeader(); }
      this.y -= h;
      const bg = opts.rowColor?.(r) ?? (opts.zebra !== false && r % 2 ? C.soft : null);
      if (bg) this.rect(this.M, this.y, this.contentWidth, h, bg);
      this.line(this.M, this.y, this.M + this.contentWidth, this.y, C.line, 0.4);
      let x = this.M;
      lines.forEach((ls, i) => {
        ls.forEach((l, k) => {
          const ty = this.y + h - pad - (k + 1) * lh + 2.5;
          const al = cols[i].align || 'L';
          if (al === 'R') this.textRight(x + widths[i] - pad, ty, l, size);
          else if (al === 'C') this.textCenter(x + widths[i] / 2, ty, l, size);
          else this.text(x + pad, ty, l, size);
        });
        x += widths[i];
      });
    });
    this.y -= 6;
  }

  /** Horizontal bars (value 0..max), labels on the left, value text on the right. */
  barChart(title: string, items: Array<{ label: string; value: number; max: number; text: string; color?: RGB }>, legend?: Array<{ label: string; color: RGB }>) {
    const rowH = 16, labelW = 150, valueW = 70;
    const h = 22 + items.length * rowH + (legend ? 18 : 0) + 10;
    this.ensure(h);
    this.y -= 14;
    this.text(this.M, this.y, title, 10, 'B', C.navy);
    this.y -= 8;
    const barW = this.contentWidth - labelW - valueW;
    for (const it of items) {
      this.y -= rowH;
      const label = wrap(it.label, labelW - 8, 8)[0] || '';
      this.text(this.M, this.y + 4, label, 8);
      this.rect(this.M + labelW, this.y + 2, barW, 9, C.soft);
      const frac = it.max > 0 ? Math.max(0, Math.min(1, it.value / it.max)) : 0;
      if (frac > 0) this.rect(this.M + labelW, this.y + 2, barW * frac, 9, it.color || C.blue);
      this.textRight(this.M + this.contentWidth, this.y + 4, it.text, 8, 'B');
    }
    if (legend) this.legend(legend);
    this.y -= 8;
  }

  /** One stacked bar for parts of a whole, with a legend. */
  stackedBar(title: string, parts: Array<{ label: string; value: number; color: RGB }>) {
    this.ensure(70);
    this.y -= 14;
    this.text(this.M, this.y, title, 10, 'B', C.navy);
    this.y -= 26;
    const total = parts.reduce((m, p) => m + p.value, 0) || 1;
    let x = this.M;
    for (const p of parts) {
      const w = (this.contentWidth * p.value) / total;
      if (w > 0) {
        this.rect(x, this.y, w, 16, p.color);
        if (w > 22) this.textCenter(x + w / 2, this.y + 5, String(p.value), 8, 'B', C.white);
      }
      x += w;
    }
    this.legend(parts.map((p) => ({ label: `${p.label} (${p.value})`, color: p.color })));
    this.y -= 6;
  }

  legend(items: Array<{ label: string; color: RGB }>) {
    this.y -= 16;
    let x = this.M;
    for (const it of items) {
      const w = textWidth(it.label, 8) + 22;
      if (x + w > this.M + this.contentWidth) { this.y -= 13; x = this.M; }
      this.rect(x, this.y + 1, 8, 8, it.color);
      this.text(x + 12, this.y + 2, it.label, 8, 'R', C.muted);
      x += w;
    }
  }

  /** Line chart (x = index, y = value) with axes, axis titles and tick labels. */
  lineChart(title: string, pts: Array<{ x: number; y: number }>, xTitle: string, yTitle: string) {
    const h = 170;
    this.ensure(h + 30);
    this.y -= 14;
    this.text(this.M, this.y, title, 10, 'B', C.navy);
    const left = this.M + 34, right = this.M + this.contentWidth - 10, top = this.y - 12, bottomY = this.y - h + 16;
    const maxX = Math.max(1, ...pts.map((p) => p.x)), maxY = Math.max(1, ...pts.map((p) => p.y));
    this.line(left, bottomY, right, bottomY, C.muted, 0.8);
    this.line(left, bottomY, left, top, C.muted, 0.8);
    for (let i = 0; i <= 4; i++) {
      const yy = bottomY + ((top - bottomY) * i) / 4;
      this.line(left, yy, right, yy, C.line, 0.3);
      this.textRight(left - 4, yy - 3, String(Math.round((maxY * i) / 4)), 7, 'R', C.muted);
    }
    for (let i = 0; i <= 5; i++) {
      const xx = left + ((right - left) * i) / 5;
      this.textCenter(xx, bottomY - 10, String(Math.round((maxX * i) / 5)), 7, 'R', C.muted);
    }
    this.polyline(pts.map((p) => [left + ((right - left) * p.x) / maxX, bottomY + ((top - bottomY) * p.y) / maxY]), C.accent, 1.4);
    this.textCenter((left + right) / 2, bottomY - 22, xTitle, 8, 'R', C.muted);
    this.text(this.M, top + 4, yTitle, 8, 'R', C.muted);
    this.y = bottomY - 30;
  }

  /** Serialise. Footers ("Page X of Y") are drawn last, when the page count is known. */
  render(): Buffer {
    const total = this.pages.length;
    this.pages.forEach((ops, i) => {
      ops.push(`${rgb(C.line)} RG 0.5 w ${n(this.M)} ${n(this.bottom - 16)} m ${n(this.W - this.M)} ${n(this.bottom - 16)} l S`);
      ops.push(`BT /F1 7.5 Tf ${rgb(C.muted)} rg ${n(this.M)} ${n(this.bottom - 28)} Td (${esc(safe(this.footerText))}) Tj ET`);
      const label = `Page ${i + 1} of ${total}`;
      ops.push(`BT /F1 7.5 Tf ${rgb(C.muted)} rg ${n(this.W - this.M - textWidth(label, 7.5))} ${n(this.bottom - 28)} Td (${label}) Tj ET`);
    });
    const objs: string[] = [];
    const add = (s: string) => { objs.push(s); return objs.length; };
    add('<< /Type /Catalog /Pages 2 0 R >>');
    add('PAGES_PLACEHOLDER');
    const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    const kids: number[] = [];
    for (const ops of this.pages) {
      const stream = ops.join('\n');
      const c = add(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`);
      kids.push(add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${this.W} ${this.H}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${c} 0 R >>`));
    }
    objs[1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
    let out = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
    const offsets: number[] = [];
    objs.forEach((o, i) => { offsets.push(Buffer.byteLength(out, 'latin1')); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
    const xref = Buffer.byteLength(out, 'latin1');
    out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
    out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info << /Producer (10Q Challenge) >> >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(out, 'latin1');
  }
}
