'use client';
// Exam Categories: the starting point of the simplified Test Series workflow.
// Each category (BITSAT, JEE Main, COMEDK, …) groups the existing series by their exam tag and names
// the exam configuration (pattern) that new tests inherit. Nothing here re-tags series or links
// Exam Master records automatically.
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { Plus, Settings2 } from 'lucide-react';
import { ConfigBadge, ConfigSummary } from '@/components/admin/ts/category-kit';
import { TsHeader, useLoad, call, useFlash, card, inp, btnPrimary, btnGhost, Field, Loading, Notice, Pill } from '@/components/admin/ts/kit';

export default function ExamCategoriesPage() {
  const cats = useLoad<any>('/api/admin/ts/categories');
  const overview = useLoad<any>('/api/admin/ts/overview');
  const { node, fromResult } = useFlash();
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<any | null>(null);
  const [adding, setAdding] = useState<any | null>(null);

  const rows = useMemo(() => new Map<number, any>((overview.data?.series || []).map((s: any) => [Number(s.id), s])), [overview.data]);
  const statsOf = (ids: number[]) => {
    const list = ids.map((id) => rows.get(id)).filter(Boolean);
    return {
      series: list.length,
      published: list.filter((s: any) => s.status === 'Published').length,
      draft: list.filter((s: any) => s.status === 'Draft').length,
      tests: list.reduce((m: number, s: any) => m + s.tests.total, 0),
      testsPublished: list.reduce((m: number, s: any) => m + s.tests.published, 0),
    };
  };

  const save = async (key: string | null, body: any, okText: string) => {
    setBusy(true);
    const r = key ? await call('PUT', `/api/admin/ts/categories/${key}`, body) : await call('POST', '/api/admin/ts/categories', body);
    setBusy(false);
    if (fromResult(r, okText)) { setEditing(null); setAdding(null); cats.reload(); }
  };

  const loadReference = async () => {
    setBusy(true);
    // Exam Master links are left empty on purpose: duplicates there are resolved by a separate review.
    const r = await call('POST', '/api/admin/ts/patterns', { action: 'load-reference', examIds: { BITSAT: null, JEE: null, VITEEE: null } });
    setBusy(false);
    if (fromResult(r, r.ok && (r.data as any).created.length ? `Loaded: ${(r.data as any).created.join(', ')}. All are drafts that require verification.` : 'Reference configurations were already loaded.')) cats.reload();
  };

  const d = cats.data;
  const patterns: any[] = d?.patterns || [];
  const hasReference = patterns.some((p) => /\(reference\)$/.test(p.name));

  return (
    <div className="space-y-5">
      <TsHeader title="Exam Categories" subtitle="Pick an exam to see its test series. Each exam has one exam configuration (question count, subjects, marking, timing) that every new test inherits."
        actions={<>
          <Link href="/admin/test-series/series/new" className={btnPrimary}><Plus className="h-4 w-4" aria-hidden="true" />New test series</Link>
          <button type="button" className={btnGhost} onClick={() => setAdding({ key: '', name: '', examTags: '', defaultPatternId: '' })}>Add exam category</button>
        </>} />
      {node}
      {(cats.error || overview.error) && <Notice kind="error">{cats.error || overview.error}</Notice>}
      {!d || !overview.data ? <Loading /> : (
        <>
          {adding && (
            <div className={`${card} space-y-3 border-[#1455C0]`}>
              <h2 className="text-sm font-black text-[#172B4D]">New exam category</h2>
              <div className="grid grid-cols-1 gap-2 md:grid-cols-4">
                <Field label="Short key" hint="Capital letters, e.g. VITEEE"><input className={inp} value={adding.key} onChange={(e) => setAdding({ ...adding, key: e.target.value.toUpperCase() })} /></Field>
                <Field label="Name shown to staff and students"><input className={inp} value={adding.name} onChange={(e) => setAdding({ ...adding, name: e.target.value })} /></Field>
                <Field label="Exam tag of its series" hint="Series with this exact tag appear here. Comma-separate several."><input className={inp} value={adding.examTags} onChange={(e) => setAdding({ ...adding, examTags: e.target.value })} /></Field>
                <Field label="Exam configuration"><select className={inp} value={adding.defaultPatternId} onChange={(e) => setAdding({ ...adding, defaultPatternId: e.target.value })}><option value="">Choose later</option>{patterns.map((p) => <option key={p.id} value={p.id}>{p.name} v{p.version}{p.verification === 'VERIFIED' ? '' : ' (requires verification)'}</option>)}</select></Field>
              </div>
              <div className="flex justify-end gap-2"><button type="button" className={btnGhost} onClick={() => setAdding(null)}>Cancel</button>
                <button type="button" className={btnPrimary} disabled={busy} onClick={() => save(null, { key: adding.key, name: adding.name, examTags: adding.examTags.split(',').map((t: string) => t.trim()).filter(Boolean), defaultPatternId: adding.defaultPatternId || null }, 'Exam category added.')}>Add category</button></div>
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            {d.categories.map((c: any) => {
              const st = statsOf(c.seriesIds);
              const isEditing = editing?.key === c.key;
              return (
                <section key={c.key} className={`${card} flex flex-col gap-3 ${c.status === 'Hidden' ? 'opacity-70' : ''}`} aria-labelledby={`cat-${c.key}`}>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h2 id={`cat-${c.key}`} className="text-lg font-black text-[#172B4D]">{c.name}</h2>
                      <p className="text-[11px] text-slate-500">Series tagged {c.examTags.map((t: string) => `“${t}”`).join(', ')}{c.status === 'Hidden' ? ' · hidden from students' : ''}</p>
                    </div>
                    <ConfigBadge cfg={c.configuration} />
                  </div>
                  <div className="grid grid-cols-3 gap-2 text-center">
                    <div className="rounded-lg bg-slate-50 p-2"><div className="text-xl font-black text-[#172B4D]">{st.series}</div><div className="text-[10px] font-bold uppercase text-slate-500">Series</div></div>
                    <div className="rounded-lg bg-slate-50 p-2"><div className="text-xl font-black text-[#172B4D]">{st.tests}</div><div className="text-[10px] font-bold uppercase text-slate-500">Tests</div></div>
                    <div className="rounded-lg bg-slate-50 p-2"><div className="text-xl font-black text-emerald-700">{st.published}</div><div className="text-[10px] font-bold uppercase text-slate-500">Published</div></div>
                  </div>
                  <p className="text-[11px] text-slate-600">{st.draft} draft series · {st.testsPublished} of {st.tests} tests published</p>
                  <div className="rounded-lg border border-slate-200 p-3">
                    <div className="mb-1 text-[11px] font-black uppercase tracking-wider text-slate-500">Exam configuration</div>
                    <ConfigSummary cfg={c.configuration} />
                  </div>
                  {isEditing ? (
                    <div className="space-y-2 rounded-lg border border-[#1455C0] p-3">
                      <Field label="Name"><input className={inp} value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} /></Field>
                      <Field label="Exam configuration" hint="Only new tests use it. Published tests keep the configuration they were published with.">
                        <select className={inp} value={editing.defaultPatternId} onChange={(e) => setEditing({ ...editing, defaultPatternId: e.target.value })}><option value="">None</option>{patterns.map((p) => <option key={p.id} value={p.id}>{p.name} v{p.version}{p.verification === 'VERIFIED' ? '' : ' (requires verification)'}</option>)}</select>
                      </Field>
                      <Field label="Visible to students"><select className={inp} value={editing.status} onChange={(e) => setEditing({ ...editing, status: e.target.value })}><option value="Active">Yes</option><option value="Hidden">No (hidden)</option></select></Field>
                      <div className="flex justify-end gap-2"><button type="button" className={btnGhost} onClick={() => setEditing(null)}>Cancel</button>
                        <button type="button" className={btnPrimary} disabled={busy} onClick={() => save(c.key, { name: editing.name, defaultPatternId: editing.defaultPatternId || null, status: editing.status }, `${editing.name} saved.`)}>Save</button></div>
                    </div>
                  ) : (
                    <div className="mt-auto flex flex-wrap gap-2">
                      <Link className={btnPrimary} href={`/admin/test-series/series?category=${c.key}`}>Open {c.name} series</Link>
                      <Link className={btnGhost} href={`/admin/test-series/series/new?category=${c.key}`}>New series</Link>
                      <button type="button" className={btnGhost} onClick={() => setEditing({ key: c.key, name: c.name, defaultPatternId: c.defaultPatternId ?? '', status: c.status })}><Settings2 className="h-3.5 w-3.5" aria-hidden="true" />Settings</button>
                    </div>
                  )}
                </section>
              );
            })}
          </div>

          {d.uncategorised.length > 0 && (
            <div className={card}>
              <h2 className="text-sm font-black text-[#172B4D]">Series without a category ({d.uncategorised.length})</h2>
              <p className="mb-2 text-[11px] text-slate-600">Their exam tag matches no category exactly, so they are listed here unchanged. They are never re-tagged automatically: edit a series to change its tag, or add a category for the tag.</p>
              <ul className="divide-y divide-slate-100">
                {d.uncategorised.map((id: number) => { const s = rows.get(id); return s ? (
                  <li key={id} className="flex flex-wrap items-center justify-between gap-2 py-1.5 text-sm"><span><span className="font-semibold">{s.title}</span> <span className="text-xs text-slate-500">#{s.id} · tag “{s.examTag}”</span></span><span className="flex items-center gap-2"><Pill v={s.status} /><Link className={btnGhost} href={`/admin/test-series/series/${s.id}`}>Open</Link></span></li>
                ) : null; })}
              </ul>
            </div>
          )}

          <div className={`${card} space-y-2`}>
            <h2 className="text-sm font-black text-[#172B4D]">Exam configurations</h2>
            {!hasReference && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 p-3">
                <p className="text-xs text-slate-700">Start from reference values for <strong>BITSAT</strong> and <strong>JEE Main</strong> (also VITEEE). They are created as drafts that <strong>require verification</strong> against the official brochure. COMEDK is not pre-filled.</p>
                <button type="button" className={btnGhost} disabled={busy} onClick={loadReference}>Load reference configurations</button>
              </div>
            )}
            <Notice kind="warn">Official exam patterns are never guessed. A configuration stays marked <strong>requires verification</strong> until an administrator records the official source. The BITSAT bonus questions use the main timer; a separate bonus timer stays off until verified.</Notice>
            <details className="text-xs text-slate-700">
              <summary className="cursor-pointer font-bold text-slate-600">Advanced tools (specialists only)</summary>
              <ul className="mt-2 grid grid-cols-1 gap-1 sm:grid-cols-2">
                <li><Link className="text-[#1455C0] underline" href="/admin/test-series/patterns">Exam configuration library (patterns, verification)</Link></li>
                <li><Link className="text-[#1455C0] underline" href="/admin/test-series/marking-schemes">Marking schemes</Link></li>
                <li><Link className="text-[#1455C0] underline" href="/admin/exams">Exam Master</Link></li>
                <li><Link className="text-[#1455C0] underline" href="/admin/test-series/library">Full series library (duplicate, archive)</Link></li>
                <li><Link className="text-[#1455C0] underline" href="/admin/test-series/pages">Series detail pages</Link></li>
                <li><Link className="text-[#1455C0] underline" href="/admin/test-series/sales">Sales and access</Link></li>
                <li><Link className="text-[#1455C0] underline" href="/admin/test-series/overview">Platform overview</Link></li>
                <li><Link className="text-[#1455C0] underline" href="/admin/test-series">Classic series editor</Link></li>
              </ul>
            </details>
          </div>
        </>
      )}
    </div>
  );
}
