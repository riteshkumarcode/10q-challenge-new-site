'use client';
import { use, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Plus, Search, ArrowUp, ArrowDown, X } from 'lucide-react';
import { TsHeader, useLoad, call, useFlash, card, inp, btnPrimary, btnGhost, btnDanger, Field, Loading, Notice, Pill, confirmAction } from '@/components/admin/ts/kit';
import { BonusEditor, NavigationEditor, SubmissionEditor, n, sv } from '@/components/admin/ts/rule-forms';

const TYPES: Record<string, string> = { FULL_MOCK: 'Full mock', SUBJECT: 'Subject test', SECTION: 'Section test', CHAPTER: 'Chapter test', TOPIC: 'Topic test', CUSTOM: 'Custom' };
const QT: Record<string, string> = { objective: 'MCQ', multiple: 'Multiple', numerical: 'Numerical' };
const toLocal = (iso: string | null) => (iso ? new Date(new Date(iso).getTime() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '');
const fromLocal = (v: string) => (v ? new Date(v).toISOString() : null);

export default function TestBuilderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const t = useLoad<any>(`/api/admin/ts/tests/${id}`);
  const schemes = useLoad<any[]>('/api/admin/ts/marking-schemes');
  const subjects = useLoad<any[]>('/api/admin/subjects');
  const { node, fromResult, setFlash } = useFlash();
  const [tab, setTab] = useState<'settings' | 'questions'>('questions');
  const [form, setForm] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const [secKey, setSecKey] = useState<string>('');
  const [bank, setBank] = useState<any>({ search: '', type: '', subjectId: '', difficulty: '', page: 1 });
  const [bankRes, setBankRes] = useState<any>(null);
  const subjectName = useMemo(() => new Map((subjects.data || []).map((s: any) => [Number(s.id), s.subjectName || s.name])), [subjects.data]);

  useEffect(() => { if (t.data) { setForm(JSON.parse(JSON.stringify(t.data))); if (!secKey && t.data.sections?.[0]) setSecKey(t.data.sections[0].key); } }, [t.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const sec = form?.sections?.find((s: any) => s.key === secKey) || null;
  useEffect(() => { if (new URLSearchParams(window.location.search).get('created')) setFlash({ kind: 'success', text: 'Draft test created from the exam configuration. Add questions to each section, then publish.' }); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Question bank opens on the section's subject: its subject, else a subject with the same name.
  useEffect(() => {
    if (!sec || !subjects.data) return;
    const byName = (subjects.data as any[]).find((x) => String(x.subjectName || x.name || '').trim().toLowerCase() === String(sec.name || '').trim().toLowerCase());
    const sid = sec.subjectId ?? byName?.id ?? null;
    setBank((b: any) => ({ ...b, subjectId: sid ? String(sid) : '', page: 1 }));
  }, [secKey, subjects.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const editable = form && form.status !== 'Archived';

  useEffect(() => {
    if (tab !== 'questions') return;
    const h = setTimeout(async () => {
      const q = new URLSearchParams({ page: String(bank.page), pageSize: '20', ...(bank.search ? { search: bank.search } : {}), ...(bank.type ? { type: bank.type } : {}), ...(bank.subjectId ? { subjectId: bank.subjectId } : {}), ...(bank.difficulty ? { difficulty: bank.difficulty } : {}) });
      const r = await call('GET', `/api/admin/ts/question-bank?${q}`);
      setBankRes(r.ok ? r.body : { error: r.error });
    }, 300);
    return () => clearTimeout(h);
  }, [bank, tab]);

  if (t.error) return <div className="space-y-4"><TsHeader title="Test Builder" /><Notice kind="error">{t.error}</Notice></div>;
  if (!form) return <Loading />;

  const reload = async () => { await t.reload(); };
  const saveSettings = async () => {
    setBusy(true);
    const { questions: _q, exam: _e, series: _s, publishProblems: _p, attempts: _a, ...rest } = form;
    const body = { ...rest, sections: form.sections.map(({ questions: _qs, ...s }: any) => s), expectedVersion: form.version };
    const r = await call('PUT', `/api/admin/ts/tests/${id}`, body);
    setBusy(false);
    if (fromResult(r, 'Test saved.')) reload();
  };
  const saveSection = async (key: string, ids: number[]) => {
    setBusy(true);
    const r = await call('POST', `/api/admin/ts/tests/${id}`, { action: 'set-questions', sectionKey: key, questionIds: ids, expectedVersion: form.version });
    setBusy(false);
    if (fromResult(r, 'Section questions saved.')) reload();
  };
  const act = async (action: string, text: string) => {
    if (action === 'delete') {
      if (!confirmAction('Delete this draft test? Only never-published tests without attempts can be deleted.')) return;
      const r = await call('DELETE', `/api/admin/ts/tests/${id}`);
      if (fromResult(r, 'Deleted.') && r.ok) router.push(`/admin/test-series/tests?seriesId=${form.seriesId}`);
      return;
    }
    if (['publish', 'unpublish', 'archive'].includes(action) && !confirmAction(text)) return;
    const r = await call('POST', `/api/admin/ts/tests/${id}`, { action });
    if (fromResult(r, action === 'duplicate' ? 'Duplicated as a new draft.' : 'Done.')) {
      if (action === 'duplicate' && r.ok) router.push(`/admin/test-series/tests/${(r.data as any).id}`); else reload();
    }
  };
  const setF = (k: string, v: unknown) => setForm({ ...form, [k]: v });
  const exam = form.exam || { category: null, pattern: null };
  const target = (key: string) => exam.pattern?.sections.find((x: any) => x.key === key)?.questionCount ?? (key === 'BONUS' && exam.pattern?.bonusCount ? exam.pattern.bonusCount : null);
  const unverifiedWarning = !exam.pattern ? 'This test does not use an exam configuration. ' : exam.pattern.verification !== 'VERIFIED' ? `Note: the ${exam.category?.name || ''} exam configuration (${exam.pattern.name}) has NOT been verified against the official brochure. ` : '';
  const assigned: any[] = sec?.questions || [];
  const currentIds = assigned.map((q) => q.id);
  const move = (i: number, d: number) => { const ids = [...currentIds]; const j = i + d; if (j < 0 || j >= ids.length) return; [ids[i], ids[j]] = [ids[j], ids[i]]; saveSection(secKey, ids); };
  const ov = form.questionOverrides || {};
  const setOv = (qid: number, v: any) => { const o = { ...ov }; if (v) o[String(qid)] = v; else delete o[String(qid)]; setF('questionOverrides', o); };

  return (
    <div className="space-y-4">
      <TsHeader title={form.title || `Test #${id}`} subtitle={`${TYPES[form.testType] || form.testType} · series ${form.series?.title || form.seriesId} · version ${form.version}${form.patternId ? ` · from pattern v${form.patternVersion}` : ''}`}
        actions={<>
          <Link className={btnGhost} href={`/admin/test-series/series/${form.seriesId}`}>Back to series</Link>
          {form.status === 'Draft' && <button type="button" className={btnPrimary} onClick={() => act('publish', `${unverifiedWarning}Publish this test? Students with access can start it; the published copy (questions and marking) is frozen.`)}>Publish</button>}
          {form.status === 'Published' && <button type="button" className={btnGhost} onClick={() => act('publish', 'Re-publish with the current working copy? New attempts use the new copy; earlier attempts keep theirs.')}>Re-publish changes</button>}
          {form.status === 'Published' && <button type="button" className={btnGhost} onClick={() => act('unpublish', 'Unpublish? Students can no longer start it; attempts in progress continue.')}>Unpublish</button>}
          <button type="button" className={btnGhost} onClick={() => act('duplicate', '')}>Duplicate</button>
          {form.status === 'Archived' ? <button type="button" className={btnGhost} onClick={() => act('restore', '')}>Restore</button> : <button type="button" className={btnGhost} onClick={() => act('archive', 'Archive this test? Results stay available.')}>Archive</button>}
          {!form.published && !form.legacy && form.attempts === 0 && <button type="button" className={btnDanger} onClick={() => act('delete', '')}>Delete</button>}
        </>} />
      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600"><Pill v={form.status} />{form.published && <span>Published copy v{form.published.version}, max marks {form.published.maxMarks}</span>}<span>{form.attempts} attempt(s)</span>{form.legacy && <span className="rounded bg-slate-100 px-2 py-0.5">{form.detached ? 'Migrated test, now edited here' : 'Migrated test: mirrors the series until edited here'}</span>}</div>
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700">
        <span className="font-bold">{exam.category ? exam.category.name : 'No exam category'}</span>
        <span className="text-slate-400">·</span>
        {exam.pattern ? <><span>Built from {exam.pattern.name} v{form.patternVersion ?? exam.pattern.version}</span>{exam.pattern.verification === 'VERIFIED' ? <Pill v="VERIFIED" label="Verified" /> : <Pill v="UNVERIFIED" label="Requires verification" />}</> : <span>Custom sections (no exam configuration)</span>}
        {form.bonus?.enabled && <span className="text-slate-500">· bonus questions share the main timer{form.bonus.separateTimer ? ' (separate bonus timer is set on this test)' : ''}</span>}
      </div>
      {node}
      {form.publishProblems?.length > 0 && form.status !== 'Archived' && <Notice kind="warn"><p className="font-semibold">To publish, fix:</p><ul className="list-disc pl-4">{form.publishProblems.slice(0, 10).map((p: string, i: number) => <li key={i}>{p}</li>)}</ul></Notice>}
      <div role="tablist" className="flex gap-1 border-b border-slate-200">
        {(['questions', 'settings'] as const).map((k) => <button key={k} role="tab" aria-selected={tab === k} type="button" onClick={() => { setFlash(null); setTab(k); }} className={`-mb-px border-b-2 px-3 py-2 text-xs font-bold ${tab === k ? 'border-[#1455C0] text-[#1455C0]' : 'border-transparent text-slate-500'}`}>{k === 'questions' ? 'Add questions' : 'Advanced: override exam defaults'}</button>)}
      </div>

      {tab === 'settings' && (
        <fieldset disabled={!editable} className={`${card} space-y-4`}>
          <Notice kind="info">Most tests need no changes here: sections, timing, marking, navigation and bonus rules come from the exam configuration. Change them only when this test must differ{exam.pattern ? '' : ' (this test has no exam configuration)'}. Published tests keep their frozen copy until re-published.</Notice>
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2 lg:grid-cols-4">
            <div className="lg:col-span-2"><Field label="Title"><input className={inp} value={form.title} onChange={(e) => setF('title', e.target.value)} /></Field></div>
            <Field label="Type"><select className={inp} value={form.testType} onChange={(e) => setF('testType', e.target.value)}>{Object.entries(TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
            <Field label="Duration (min)"><input type="number" min={1} className={inp} value={sv(form.durationMinutes)} onChange={(e) => setF('durationMinutes', Number(e.target.value) || 0)} /></Field>
            <Field label="Default marking scheme" hint={form.legacyMarking ? `Migrated marking: +${form.legacyMarking.positiveMarks}/−${form.legacyMarking.negativeMarks} until a scheme is chosen` : undefined}>
              <select className={inp} value={sv(form.defaultMarkingSchemeId)} onChange={(e) => setF('defaultMarkingSchemeId', n(e.target.value))}><option value="">{form.legacyMarking ? 'Keep migrated marking' : '—'}</option>{(schemes.data || []).filter((s) => s.status === 'Active' || s.id === form.defaultMarkingSchemeId).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
            </Field>
            <Field label="Opens (IST, optional)"><input type="datetime-local" className={inp} value={toLocal(form.availability?.startsAt)} onChange={(e) => setF('availability', { ...form.availability, startsAt: fromLocal(e.target.value) })} /></Field>
            <Field label="Closes (optional)"><input type="datetime-local" className={inp} value={toLocal(form.availability?.endsAt)} onChange={(e) => setF('availability', { ...form.availability, endsAt: fromLocal(e.target.value) })} /></Field>
            <Field label="Attempt limit" hint="Empty = unlimited"><input type="number" min={1} className={inp} value={sv(form.attemptLimit)} onChange={(e) => setF('attemptLimit', n(e.target.value))} /></Field>
            <Field label="Result visibility"><select className={inp} value={form.resultVisibility} onChange={(e) => setF('resultVisibility', e.target.value)}><option value="IMMEDIATE">Immediately after submission</option><option value="AFTER_WINDOW">After the test closes</option><option value="HIDDEN">Hidden from students</option></select></Field>
            <Field label="Solution visibility"><select className={inp} value={form.solutionVisibility} onChange={(e) => setF('solutionVisibility', e.target.value)}><option value="WITH_RESULT">With the result</option><option value="AFTER_WINDOW">After the test closes</option><option value="HIDDEN">Hidden</option></select></Field>
            <label className="flex items-end gap-2 pb-2 text-sm"><input type="checkbox" className="h-4 w-4 accent-[#1455C0]" checked={!!form.randomization?.shuffleQuestionsWithinSection} onChange={(e) => setF('randomization', { shuffleQuestionsWithinSection: e.target.checked })} />Shuffle question order within each section (per attempt)</label>
          </div>
          <Field label="Instructions shown before the test"><textarea rows={4} className={inp} value={form.instructions || ''} onChange={(e) => setF('instructions', e.target.value)} /></Field>
          <div className="space-y-2">
            <h3 className="text-xs font-black uppercase tracking-wider text-slate-500">Sections</h3>
            {form.sections.map((s: any, i: number) => (
              <div key={i} className="grid grid-cols-2 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-2 md:grid-cols-[90px_1.5fr_1fr_100px_1.2fr_auto]">
                <Field label="Key"><input className={inp} value={s.key} disabled={s.questionIds.length > 0} onChange={(e) => setF('sections', form.sections.map((x: any, j: number) => (j === i ? { ...x, key: e.target.value.toUpperCase() } : x)))} /></Field>
                <Field label="Name"><input className={inp} value={s.name} onChange={(e) => setF('sections', form.sections.map((x: any, j: number) => (j === i ? { ...x, name: e.target.value } : x)))} /></Field>
                <Field label="Subject"><select className={inp} value={sv(s.subjectId)} onChange={(e) => setF('sections', form.sections.map((x: any, j: number) => (j === i ? { ...x, subjectId: n(e.target.value) } : x)))}><option value="">—</option>{(subjects.data || []).map((x: any) => <option key={x.id} value={x.id}>{x.subjectName || x.name}</option>)}</select></Field>
                <Field label="Time (min)"><input type="number" min={1} className={inp} disabled={form.navigation.mode !== 'SEQUENTIAL' || s.isBonus} value={sv(s.durationMinutes)} onChange={(e) => setF('sections', form.sections.map((x: any, j: number) => (j === i ? { ...x, durationMinutes: n(e.target.value) } : x)))} /></Field>
                <Field label="Scheme"><select className={inp} value={sv(s.markingSchemeId)} onChange={(e) => setF('sections', form.sections.map((x: any, j: number) => (j === i ? { ...x, markingSchemeId: n(e.target.value) } : x)))}><option value="">Default</option>{(schemes.data || []).filter((x) => x.status === 'Active' || x.id === s.markingSchemeId).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
                <div className="flex items-end gap-1 pb-0.5">
                  <button type="button" aria-label="Move section up" className="px-1 disabled:opacity-30" disabled={i === 0} onClick={() => { const c = [...form.sections]; [c[i - 1], c[i]] = [c[i], c[i - 1]]; setF('sections', c); }}>↑</button>
                  <button type="button" aria-label="Move section down" className="px-1 disabled:opacity-30" disabled={i === form.sections.length - 1} onClick={() => { const c = [...form.sections]; [c[i + 1], c[i]] = [c[i], c[i + 1]]; setF('sections', c); }}>↓</button>
                  {s.questionIds.length === 0 && <button type="button" className="text-xs font-bold text-red-600" onClick={() => setF('sections', form.sections.filter((_: any, j: number) => j !== i))}>Remove</button>}
                  {s.isBonus && <span className="text-[10px] font-black text-amber-700">BONUS</span>}
                </div>
              </div>
            ))}
            <button type="button" className={btnGhost} onClick={() => setF('sections', [...form.sections, { key: `S${form.sections.length + 1}`, name: '', subjectId: null, durationMinutes: null, markingSchemeId: null, questionIds: [] }])}><Plus className="h-3.5 w-3.5" aria-hidden="true" />Add section</button>
          </div>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <NavigationEditor value={form.navigation} onChange={(v) => setF('navigation', v)} />
            <SubmissionEditor value={form.submission} onChange={(v) => setF('submission', v)} />
          </div>
          <BonusEditor value={form.bonus} onChange={(v) => setF('bonus', v)} schemes={schemes.data || []} />
          <div className="flex justify-end"><button type="button" className={btnPrimary} disabled={busy} onClick={saveSettings}>{busy ? 'Saving…' : 'Save settings'}</button></div>
        </fieldset>
      )}

      {tab === 'questions' && (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          <div className={`${card} space-y-3`}>
            <div className="flex flex-wrap gap-1" role="tablist" aria-label="Sections">
              {form.sections.map((s: any) => <button key={s.key} type="button" role="tab" aria-selected={secKey === s.key} onClick={() => setSecKey(s.key)} className={`rounded-lg px-2.5 py-1.5 text-xs font-bold ${secKey === s.key ? 'bg-[#172B4D] text-white' : 'bg-slate-100 text-slate-700'}`}>{s.name || s.key} <span className="opacity-70">({s.questionIds.length}{target(s.key) !== null ? ` / ${target(s.key)}` : ''})</span></button>)}
            </div>
            {sec && (
              <>
                <p className="text-xs text-slate-600">{sec.isBonus ? 'Bonus section: unlocked according to the bonus rules.' : 'Order here is the order students see (unless shuffling is on).'} Per-question marks overrides are saved with “Save overrides”.</p>
                <ol className="divide-y divide-slate-100 rounded-lg border border-slate-200">
                  {assigned.map((q: any, i: number) => {
                    const o = ov[String(q.id)];
                    return (
                      <li key={q.id} className="space-y-1 p-2">
                        <div className="flex items-start gap-2">
                          <span className="w-6 shrink-0 text-xs font-bold text-slate-400">{i + 1}</span>
                          <div className="min-w-0 flex-1 text-xs">
                            {q.missing ? <span className="text-red-700">Question #{q.id} no longer exists</span> : <><span className="font-semibold text-slate-900">#{q.id}</span> <span className="text-slate-500">{QT[q.type]} · {subjectName.get(Number(q.subjectId)) || `Subject ${q.subjectId}`} · {q.difficulty}{q.isActive ? '' : ' · INACTIVE'}</span><div className="line-clamp-2 text-slate-700">{q.text}</div></>}
                          </div>
                          {editable && <div className="flex shrink-0 items-center gap-0.5">
                            <button type="button" aria-label="Move up" disabled={busy || i === 0} onClick={() => move(i, -1)} className="p-1 disabled:opacity-30"><ArrowUp className="h-3.5 w-3.5" /></button>
                            <button type="button" aria-label="Move down" disabled={busy || i === assigned.length - 1} onClick={() => move(i, 1)} className="p-1 disabled:opacity-30"><ArrowDown className="h-3.5 w-3.5" /></button>
                            <button type="button" className="px-1 text-[10px] font-bold text-slate-600" onClick={() => setOv(q.id, o ? null : { correct: 4, incorrect: -1, unanswered: 0 })}>{o ? 'No override' : 'Override'}</button>
                            <button type="button" aria-label="Remove from section" disabled={busy} onClick={() => saveSection(secKey, currentIds.filter((x) => x !== q.id))} className="p-1 text-red-600"><X className="h-3.5 w-3.5" /></button>
                          </div>}
                        </div>
                        {o && <div className="ml-8 grid max-w-sm grid-cols-3 gap-1">{(['correct', 'incorrect', 'unanswered'] as const).map((k) => <input key={k} aria-label={`Override ${k}`} type="number" step="0.25" className={inp} value={sv(o[k])} onChange={(e) => setOv(q.id, { ...o, [k]: Number(e.target.value) })} />)}</div>}
                      </li>
                    );
                  })}
                  {assigned.length === 0 && <li className="p-4 text-center text-xs text-slate-500">No questions in this section yet. Add them from the question bank.</li>}
                </ol>
                {editable && <div className="flex justify-end"><button type="button" className={btnGhost} disabled={busy} onClick={saveSettings}>Save overrides</button></div>}
              </>
            )}
          </div>
          <div className={`${card} space-y-3`}>
            <h2 className="text-sm font-black text-[#172B4D]">Question bank</h2>
            <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
              <label className="relative col-span-2"><span className="sr-only">Search questions</span><Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" aria-hidden="true" /><input className={`${inp} pl-8`} placeholder="Text or question id" value={bank.search} onChange={(e) => setBank({ ...bank, search: e.target.value, page: 1 })} /></label>
              <select aria-label="Type" className={inp} value={bank.type} onChange={(e) => setBank({ ...bank, type: e.target.value, page: 1 })}><option value="">All types</option>{Object.entries(QT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
              <select aria-label="Difficulty" className={inp} value={bank.difficulty} onChange={(e) => setBank({ ...bank, difficulty: e.target.value, page: 1 })}><option value="">Any difficulty</option><option>Low</option><option>Medium</option><option>High</option></select>
              <select aria-label="Subject" className={`${inp} col-span-2`} value={bank.subjectId} onChange={(e) => setBank({ ...bank, subjectId: e.target.value, page: 1 })}><option value="">All subjects</option>{(subjects.data || []).map((x: any) => <option key={x.id} value={x.id}>{x.subjectName || x.name}</option>)}</select>
            </div>
            {bankRes?.error && <Notice kind="error">{bankRes.error}</Notice>}
            <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
              {(bankRes?.data || []).map((q: any) => {
                const here = currentIds.includes(q.id);
                const elsewhere = form.sections.some((s: any) => s.key !== secKey && s.questionIds.includes(q.id));
                return (
                  <li key={q.id} className="flex items-start gap-2 p-2 text-xs">
                    <div className="min-w-0 flex-1"><span className="font-semibold">#{q.id}</span> <span className="text-slate-500">{QT[q.type]} · {subjectName.get(Number(q.subjectId)) || `Subject ${q.subjectId}`} · {q.difficulty}{q.usedIn.length ? ` · used in ${q.usedIn.length} test section(s)` : ''}</span><div className="line-clamp-2 text-slate-700">{q.text}</div></div>
                    <button type="button" className={btnGhost} disabled={!editable || !sec || here || elsewhere || busy} onClick={() => saveSection(secKey, [...currentIds, q.id])}>{here ? 'Added' : elsewhere ? 'In another section' : 'Add'}</button>
                  </li>
                );
              })}
              {bankRes && (bankRes.data || []).length === 0 && <li className="p-4 text-center text-xs text-slate-500">No questions match.</li>}
            </ul>
            {bankRes?.pagination && <div className="flex items-center justify-between text-xs text-slate-600"><span>{bankRes.pagination.total} question(s)</span><div className="flex gap-2"><button type="button" className={btnGhost} disabled={bank.page <= 1} onClick={() => setBank({ ...bank, page: bank.page - 1 })}>Previous</button><button type="button" className={btnGhost} disabled={bank.page * 20 >= bankRes.pagination.total} onClick={() => setBank({ ...bank, page: bank.page + 1 })}>Next</button></div></div>}
          </div>
        </div>
      )}
    </div>
  );
}
