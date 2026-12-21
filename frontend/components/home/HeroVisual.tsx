import React from 'react';
import { Lock, Check, Flag, BarChart3, Sparkles, Clock3 } from 'lucide-react';
import type { HeroVisualKind } from './hero-slides';

// Built-in hero visuals: an abstract rendering of the 10Q computer-based test interface.
// Question text is drawn as neutral placeholder lines; no scores, ranks or results are claimed
// (the Test Series visual is explicitly labelled as a sample report).

const SUBJECTS: Record<Exclude<HeroVisualKind, 'series'>, string[]> = {
  bitsat: ['Physics', 'Chemistry', 'English', 'Logical Reasoning', 'Mathematics'],
  jee: ['Physics', 'Chemistry', 'Mathematics'],
  viteee: ['Mathematics', 'Physics', 'Chemistry', 'Aptitude', 'English'],
};

const TITLES: Record<HeroVisualKind, string> = {
  bitsat: 'BITSAT · Full-length mock',
  jee: 'JEE Main · Paper 1 mock',
  viteee: 'VITEEE · Sectional mock',
  series: 'Performance report',
};

// Deterministic palette states for the question grid (answered / review / visited / not visited).
const PALETTE = 'aaavaxannaaraxvannaaxarnnannnn';

function Lines({ widths }: { widths: number[] }) {
  return (
    <div className="space-y-2" aria-hidden>
      {widths.map((w, i) => <div key={i} className="hv-line" style={{ width: `${w}%` }} />)}
    </div>
  );
}

function Options({ selected = 1 }: { selected?: number }) {
  return (
    <div className="mt-4 grid gap-2" aria-hidden>
      {['A', 'B', 'C', 'D'].map((o, i) => (
        <div key={o} className={`hv-option ${i === selected ? 'is-selected' : ''}`}>
          <span className="hv-option-key">{i === selected ? <Check className="h-3 w-3" /> : o}</span>
          <span className="hv-line hv-line-soft" style={{ width: `${[58, 44, 66, 38][i]}%` }} />
        </div>
      ))}
    </div>
  );
}

function Palette() {
  return (
    <div className="hv-palette" aria-hidden>
      {PALETTE.split('').map((s, i) => (
        <span key={i} className={`hv-cell hv-cell-${s}`}>{i + 1}</span>
      ))}
    </div>
  );
}

function Body({ kind }: { kind: HeroVisualKind }) {
  if (kind === 'series') {
    const bars: Array<[string, number]> = [['Physics', 72], ['Chemistry', 84], ['Mathematics', 64]];
    return (
      <div className="hv-body hv-body-series">
        <div className="flex items-center justify-between">
          <span className="hv-eyebrow">Subject accuracy</span>
          <span className="hv-sample">Sample report</span>
        </div>
        <div className="mt-4 space-y-3.5">
          {bars.map(([s, v]) => (
            <div key={s}>
              <div className="flex justify-between text-[11px] font-semibold text-[#17152B]/70"><span>{s}</span><span>{v}%</span></div>
              <div className="hv-bar"><span style={{ width: `${v}%` }} /></div>
            </div>
          ))}
        </div>
        <div className="mt-5 grid grid-cols-3 gap-2.5">
          {[['Attempted', '3 mocks'], ['Time / question', '1m 12s'], ['Trend', 'Improving']].map(([k, v]) => (
            <div key={k} className="hv-stat"><span>{k}</span><strong>{v}</strong></div>
          ))}
        </div>
        <svg viewBox="0 0 300 70" className="mt-4 h-[70px] w-full" aria-hidden>
          <path d="M0 58 C40 52 60 44 90 46 S150 30 180 32 S240 14 300 10" fill="none" stroke="#302064" strokeWidth="2.5" strokeLinecap="round" />
          <path d="M0 58 C40 52 60 44 90 46 S150 30 180 32 S240 14 300 10 L300 70 L0 70Z" fill="url(#hvfill)" opacity=".18" />
          <defs><linearGradient id="hvfill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#302064" /><stop offset="1" stopColor="#302064" stopOpacity="0" /></linearGradient></defs>
          {[[90, 46], [180, 32], [300, 10]].map(([x, y]) => <circle key={x} cx={x === 300 ? 296 : x} cy={y} r="4" fill="#FFC000" stroke="#21164D" strokeWidth="1.5" />)}
        </svg>
      </div>
    );
  }

  const subjects = SUBJECTS[kind];
  return (
    <>
      <div className="hv-tabs" aria-hidden>
        {subjects.map((s, i) => (
          <span key={s} className={`hv-tab ${i === (kind === 'jee' ? 2 : 0) ? 'is-active' : ''}`}>
            {kind === 'viteee' && i > 0 && <Lock className="h-2.5 w-2.5" />}
            {s}
          </span>
        ))}
      </div>
      <div className="hv-body">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="hv-eyebrow">{kind === 'jee' ? 'Section B · Numerical' : 'Question 14'}</span>
            {kind === 'viteee' && <span className="hv-chip"><Clock3 className="h-3 w-3" /> Section timer</span>}
          </div>
          <div className="mt-3"><Lines widths={[94, 86, 52]} /></div>
          {kind === 'jee' ? (
            <div className="mt-4" aria-hidden>
              <div className="hv-numeric"><span>42</span><i /></div>
              <div className="mt-2.5 grid grid-cols-5 gap-1.5">
                {['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'].map((d) => <span key={d} className="hv-key">{d}</span>)}
              </div>
            </div>
          ) : (
            <Options selected={kind === 'viteee' ? 2 : 1} />
          )}
        </div>
        <div className="hidden sm:block"><Palette /></div>
      </div>
      <div className="hv-foot" aria-hidden>
        <span className="hv-btn-ghost"><Flag className="h-3 w-3" /> Mark for review</span>
        <span className="hv-btn">Save &amp; Next</span>
      </div>
    </>
  );
}

export default function HeroVisual({ kind, floating }: { kind: HeroVisualKind; floating: string }) {
  return (
    <div className="hv-wrap">
      <div className="hv-frame" role="img" aria-label={`Illustration of the 10Q Challenge ${kind === 'series' ? 'performance report' : 'computer-based test interface'}`}>
        <div className="hv-top">
          <div className="flex min-w-0 items-center gap-2">
            <span className="hv-logo">10Q</span>
            <span className="truncate text-[12px] font-semibold text-white/90">{TITLES[kind]}</span>
          </div>
          {kind === 'series'
            ? <span className="hv-timer"><BarChart3 className="h-3 w-3" /> Analysis</span>
            : <span className="hv-timer"><Clock3 className="h-3 w-3" /> {kind === 'viteee' ? '01:46:20' : '02:47:18'}</span>}
        </div>
        <Body kind={kind} />
      </div>
      <div className="hv-float" aria-hidden>
        <span className="hv-float-icon"><Sparkles className="h-3.5 w-3.5" /></span>
        {floating}
      </div>
    </div>
  );
}
