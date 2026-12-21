'use client';
// Create Test: exam → series → name and type. Sections, marking, timing, navigation and bonus come
// from the exam configuration (POST /api/admin/ts/tests with patternId); the test is created as a
// draft and opens in the builder to add questions.
import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { TsHeader, useLoad, call, card, inp, btnPrimary, btnGhost, Field, Loading, Notice } from '@/components/admin/ts/kit';
import { ConfigBadge, ConfigSummary } from '@/components/admin/ts/category-kit';

const toIso = (v: string) => (v ? new Date(v).toISOString() : null);

function CreateTestInner() {
  const sp = useSearchParams();
  const router = useRouter();
  const cats = useLoad<any>('/api/admin/ts/categories');
  const overview = useLoad<any>('/api/admin/ts/overview');
  const [f, setF] = useState({ category: '', seriesId: sp.get('seriesId') || '', title: '', testType: 'FULL_MOCK', sectionKey: '', durationMinutes: '', startsAt: '', endsAt: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; details?: string[] } | null>(null);

  const allCategories: any[] = cats.data?.categories || [];
  const categories: any[] = allCategories.filter((c) => c.status === 'Active');
  const seriesRows: any[] = (overview.data?.series || []).filter((s: any) => s.status !== 'Archived');
  const catOfSeries = (id: number) => allCategories.find((c) => c.seriesIds.includes(Number(id)));
  // Preselected series → its category.
  useEffect(() => {
    if (f.seriesId && !f.category && cats.data) { const c = catOfSeries(Number(f.seriesId)); if (c) setF((x) => ({ ...x, category: c.key })); }
  }, [cats.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const cat = categories.find((c) => c.key === f.category);
  const inCategory = seriesRows.filter((s) => (cat ? cat.seriesIds.includes(Number(s.id)) : !catOfSeries(Number(s.id))));
  const series = seriesRows.find((s) => String(s.id) === f.seriesId);
  const baseCfg = cat?.configuration;
  // The series' own stream (for example BITSAT Biology) when it is one of the exam's built-in configurations.
  const stream = series?.pattern && baseCfg?.pattern && series.pattern.id !== baseCfg.pattern.id ? (baseCfg.pattern.alternatives || []).find((x: any) => x.id === series.pattern.id) : null;
  const cfg = baseCfg && stream ? { ...baseCfg, pattern: { ...baseCfg.pattern, ...stream, bonus: { ...baseCfg.pattern.bonus, ...stream.bonus }, alternatives: [] } } : baseCfg;
  const pattern = cfg?.pattern && cfg.state !== 'ARCHIVED' && cfg.state !== 'MISSING' ? cfg.pattern : null;
  const section = pattern?.sections.find((s: any) => s.key === f.sectionKey);
  const usablePatternId = pattern ? pattern.id : null;
  // Without a usable configuration only a custom test is possible.
  useEffect(() => { if (cat && !pattern && f.testType !== 'CUSTOM') setF((x) => ({ ...x, testType: 'CUSTOM', durationMinutes: '' })); }, [cat, pattern, f.testType]);

  // Duration default follows the configuration; an administrator only types it when nothing applies.
  const defaultDuration = !pattern ? '' : f.testType === 'FULL_MOCK' ? String(pattern.durationMinutes) : f.testType === 'SUBJECT' && section?.durationMinutes ? String(section.durationMinutes) : '';
  const duration = f.durationMinutes || defaultDuration;
  const ready = !!series && f.title.trim().length >= 3 && Number(duration) > 0 && (f.testType !== 'FULL_MOCK' || !!pattern) && (f.testType !== 'SUBJECT' || !!section);

  const create = async () => {
    setBusy(true); setError(null);
    const body: any = {
      seriesId: Number(f.seriesId), title: f.title.trim(), testType: f.testType, patternId: usablePatternId,
      durationMinutes: Number(duration), availability: { startsAt: toIso(f.startsAt), endsAt: toIso(f.endsAt) },
    };
    if (f.testType === 'SUBJECT' && section) {
      body.sections = [{ key: section.key, name: section.name, subjectId: section.subjectId, durationMinutes: null, questionIds: [] }];
      body.bonus = { enabled: false };
    } else if (f.testType === 'CUSTOM') {
      body.sections = [{ key: 'MAIN', name: 'Questions', subjectId: null, durationMinutes: null, questionIds: [] }];
      body.bonus = { enabled: false };
    }
    const r = await call<any>('POST', '/api/admin/ts/tests', body);
    setBusy(false);
    if (!r.ok) { setError({ text: r.error, details: r.details }); return; }
    router.push(`/admin/test-series/tests/${r.data.id}?created=1`);
  };

  return (
    <div className="space-y-4">
      <TsHeader title="Create test" subtitle="Choose the exam and series, name the test, pick its type. The exam configuration fills in sections, marking, timing and navigation." />
      {(cats.error || overview.error) && <Notice kind="error">{cats.error || overview.error}</Notice>}
      {error && <Notice kind="error"><p className="font-semibold">{error.text}</p>{error.details && error.details.length > 1 && <ul className="mt-1 list-disc pl-4">{error.details.map((d, i) => <li key={i}>{d}</li>)}</ul>}</Notice>}
      {!cats.data || !overview.data ? <Loading /> : (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
          <div className={`${card} space-y-4 xl:col-span-2`}>
            <fieldset className="space-y-2">
              <legend className="text-[11px] font-black uppercase tracking-wider text-slate-500">1 · Exam</legend>
              <div className="flex flex-wrap gap-2">
                {categories.map((c) => (
                  <button key={c.key} type="button" aria-pressed={f.category === c.key} onClick={() => setF({ ...f, category: c.key, seriesId: '', sectionKey: '', durationMinutes: '' })}
                    className={`rounded-lg border px-4 py-2 text-sm font-bold ${f.category === c.key ? 'border-[#1455C0] bg-[#1455C0] text-white' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'}`}>{c.name}</button>
                ))}
              </div>
            </fieldset>
            <fieldset className="space-y-2" disabled={!cat}>
              <legend className="text-[11px] font-black uppercase tracking-wider text-slate-500">2 · Test series</legend>
              <select aria-label="Test series" className={inp} value={f.seriesId} onChange={(e) => setF({ ...f, seriesId: e.target.value })}>
                <option value="">{cat ? (inCategory.length ? `Choose a ${cat.name} series…` : `No ${cat.name} series yet`) : 'Choose the exam first'}</option>
                {inCategory.map((s) => <option key={s.id} value={s.id}>{s.title} ({s.status})</option>)}
              </select>
              {(cats.data.uncategorised || []).length > 0 && <p className="text-[11px] text-slate-500">Series without an exam category are handled in the <Link className="underline" href="/admin/test-series/tests">full test builder</Link>.</p>}
              {cat && inCategory.length === 0 && <Link className="text-xs font-bold text-[#1455C0] underline" href={`/admin/test-series/series/new?category=${cat.key}`}>Create a {cat.name} series first</Link>}
            </fieldset>
            <fieldset className="space-y-3" disabled={!series}>
              <legend className="text-[11px] font-black uppercase tracking-wider text-slate-500">3 · Test</legend>
              <Field label="Test name" hint="For example: Full Mock Test 1"><input className={inp} value={f.title} maxLength={200} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
              <div role="radiogroup" aria-label="Test type" className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {[['FULL_MOCK', 'Full mock', 'Complete exam: every subject, exam question counts.'], ['SUBJECT', 'Subject test', 'One subject or section of the exam.'], ['CUSTOM', 'Custom test', 'Any questions, one section.']].map(([k, t, h]) => (
                  <button key={k} type="button" role="radio" aria-checked={f.testType === k} disabled={k === 'FULL_MOCK' && !pattern || k === 'SUBJECT' && !pattern} onClick={() => setF({ ...f, testType: k, durationMinutes: '' })}
                    className={`rounded-xl border-2 p-3 text-left disabled:cursor-not-allowed disabled:opacity-50 ${f.testType === k ? 'border-[#1455C0] bg-[#1455C0]/5' : 'border-slate-200 hover:border-slate-300'}`}>
                    <div className="text-sm font-bold text-slate-900">{t}</div><div className="text-xs text-slate-600">{h}</div>
                  </button>
                ))}
              </div>
              {cat && !pattern && <Notice kind="warn">{cat.name} has no usable exam configuration, so only a custom test can be created, and it needs a marking scheme (Advanced settings in the builder) before it can be published. Full mocks need an exam configuration chosen under Exam Categories → Settings.</Notice>}
              {f.testType === 'SUBJECT' && pattern && (
                <Field label="Subject / section"><select className={inp} value={f.sectionKey} onChange={(e) => setF({ ...f, sectionKey: e.target.value, durationMinutes: '' })}><option value="">Choose…</option>{pattern.sections.map((s: any) => <option key={s.key} value={s.key}>{s.name} ({s.questionCount} questions in the full exam)</option>)}</select></Field>
              )}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <Field label="Duration (minutes)" hint={defaultDuration ? 'From the exam configuration' : 'Required'}><input type="number" min={1} max={600} className={inp} value={duration} onChange={(e) => setF({ ...f, durationMinutes: e.target.value })} /></Field>
                <Field label="Available from (optional)"><input type="datetime-local" className={inp} value={f.startsAt} onChange={(e) => setF({ ...f, startsAt: e.target.value })} /></Field>
                <Field label="Available until (optional)"><input type="datetime-local" className={inp} value={f.endsAt} onChange={(e) => setF({ ...f, endsAt: e.target.value })} /></Field>
              </div>
            </fieldset>
            <div className="flex justify-between gap-2 border-t border-slate-100 pt-3">
              <Link className={btnGhost} href={series ? `/admin/test-series/series/${series.id}` : '/admin/test-series/series'}>Cancel</Link>
              <button type="button" className={btnPrimary} disabled={busy || !ready} onClick={create}>{busy ? 'Creating…' : 'Create draft and add questions'}</button>
            </div>
          </div>
          <aside className={`${card} h-fit space-y-2`} aria-label="Exam configuration">
            <div className="flex items-center justify-between gap-2"><h2 className="text-sm font-black text-[#172B4D]">{cat ? `${cat.name} configuration` : 'Exam configuration'}</h2>{cfg && <ConfigBadge cfg={cfg} />}</div>
            {cfg ? <ConfigSummary cfg={cfg} /> : <p className="text-xs text-slate-500">Choose an exam to see what the test inherits.</p>}
            {f.testType === 'FULL_MOCK' && pattern && <p className="text-[11px] text-slate-600">A full mock can be published only when every section has exactly the configured number of questions.</p>}
            {cfg && cfg.state !== 'VERIFIED' && <p className="text-[11px] text-amber-800">You can build and publish tests while the configuration is unverified; the builder asks for confirmation before publishing.</p>}
          </aside>
        </div>
      )}
    </div>
  );
}

export default function CreateTestPage() {
  return <Suspense fallback={<Loading />}><CreateTestInner /></Suspense>;
}
