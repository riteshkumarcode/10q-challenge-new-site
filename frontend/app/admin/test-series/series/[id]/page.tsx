'use client';
// Series workspace: details, its tests, and a publish checklist. Everything goes through the existing
// APIs: series PUT (only the fields edited here are sent), selling GET, tests list.
import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { CheckCircle2, Circle, Plus } from 'lucide-react';
import { TsHeader, useLoad, call, useFlash, card, inp, btnPrimary, btnGhost, Field, Loading, Notice, Pill, SALE_LABEL, fmtDay, confirmAction } from '@/components/admin/ts/kit';
import { ConfigBadge, ConfigSummary, ThumbnailInput } from '@/components/admin/ts/category-kit';

const TYPES: Record<string, string> = { FULL_MOCK: 'Full mock', SUBJECT: 'Subject test', SECTION: 'Section test', CHAPTER: 'Chapter test', TOPIC: 'Topic test', CUSTOM: 'Custom test' };

function WorkspaceInner() {
  const { id } = useParams<{ id: string }>();
  const sp = useSearchParams();
  const sid = /^\d{1,9}$/.test(String(id)) ? String(id) : null;
  const series = useLoad<any>(sid ? `/api/admin/test-series/${sid}` : null);
  const selling = useLoad<any>(sid ? `/api/admin/ts/series/${sid}/selling` : null);
  const tests = useLoad<any[]>(sid ? `/api/admin/ts/tests?seriesId=${sid}` : null);
  const cats = useLoad<any>('/api/admin/ts/categories');
  const { node, fromResult, setFlash } = useFlash();
  const [edit, setEdit] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (sp.get('created')) setFlash({ kind: 'success', text: 'Draft series created. Next: add its first test.' }); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const s = series.data;
  const cat = s && cats.data ? (cats.data.categories as any[]).find((c) => c.seriesIds.includes(Number(s.id))) : null;
  const list = tests.data || [];
  const published = list.filter((t) => t.status === 'Published');
  const sale = selling.data;
  const accessReady = !!sale && (sale.saleModel === 'COURSE' || sale.saleModel === 'BOTH' || sale.isFree || Number(sale.price) > 0);

  const put = async (body: any, ok: string) => {
    setBusy(true);
    const r = await call('PUT', `/api/admin/test-series/${sid}`, body);
    setBusy(false);
    if (fromResult(r, ok)) { setEdit(null); series.reload(); selling.reload(); }
  };

  if (!sid) return <Notice kind="error">Invalid series number.</Notice>;
  return (
    <div className="space-y-4">
      <TsHeader title={s ? s.title : 'Test series'} subtitle={s ? `#${s.id} · ${cat ? cat.name : `exam tag “${s.examTag}”`}` : undefined}
        actions={s && <>
          <Link className={btnPrimary} href={`/admin/test-series/create-test?seriesId=${s.id}`}><Plus className="h-4 w-4" aria-hidden="true" />Add test</Link>
          <Link className={btnGhost} href={`/admin/test-series/series/${s.id}/questions`}>Questions by chapter</Link>
          <Link className={btnGhost} href={`/admin/test-series/imports?seriesId=${s.id}`}>Import questions (Excel)</Link>
          {cat && <Link className={btnGhost} href={`/admin/test-series/series?category=${cat.key}`}>All {cat.name} series</Link>}
        </>} />
      {node}
      {series.error && <Notice kind="error">{series.error}</Notice>}
      {!s ? (series.loading ? <Loading /> : null) : (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
          <div className="space-y-4 xl:col-span-2">
            <section className={`${card} p-0`} aria-labelledby="tests-h">
              <div className="flex items-center justify-between gap-2 px-4 pt-3"><h2 id="tests-h" className="text-sm font-black text-[#172B4D]">Tests in this series ({list.length})</h2><Link className={btnGhost} href={`/admin/test-series/create-test?seriesId=${s.id}`}><Plus className="h-3.5 w-3.5" aria-hidden="true" />Add test</Link></div>
              {tests.error && <div className="px-4 pt-2"><Notice kind="error">{tests.error}</Notice></div>}
              <div className="overflow-x-auto">
                <table className="mt-2 min-w-[640px] w-full text-sm">
                  <thead className="border-y border-slate-200 bg-slate-50 text-[11px] font-black uppercase tracking-wider text-slate-500"><tr><th className="px-3 py-2 text-left">Test</th><th className="px-3 py-2 text-left">Type</th><th className="px-3 py-2 text-left">Questions</th><th className="px-3 py-2 text-left">Available</th><th className="px-3 py-2 text-left">Status</th><th className="px-3 py-2" /></tr></thead>
                  <tbody className="divide-y divide-slate-100">
                    {list.map((t) => (
                      <tr key={t.id}>
                        <td className="px-3 py-2"><div className="font-semibold">{t.title}</div><div className="text-[11px] text-slate-500">#{t.id} · {t.durationMinutes} min{t.attempts ? ` · ${t.attempts} attempt(s)` : ''}</div></td>
                        <td className="px-3 py-2">{TYPES[t.testType] || t.testType}</td>
                        <td className="px-3 py-2">{t.questions}{t.bonusQuestions ? ` + ${t.bonusQuestions} bonus` : ''}</td>
                        <td className="px-3 py-2 text-xs">{t.availability?.startsAt || t.availability?.endsAt ? `${fmtDay(t.availability.startsAt)} – ${fmtDay(t.availability.endsAt)}` : 'Always'}</td>
                        <td className="px-3 py-2"><Pill v={t.status} /></td>
                        <td className="px-3 py-2 text-right"><Link className={btnGhost} href={`/admin/test-series/tests/${t.id}`}>{t.status === 'Draft' ? 'Add questions' : 'Open'}</Link></td>
                      </tr>
                    ))}
                    {list.length === 0 && !tests.loading && <tr><td colSpan={6} className="px-3 py-8 text-center text-slate-500">No tests yet. Use “Add test”.</td></tr>}
                  </tbody>
                </table>
              </div>
            </section>

            <section className={`${card} space-y-3`} aria-labelledby="det-h">
              <div className="flex items-center justify-between"><h2 id="det-h" className="text-sm font-black text-[#172B4D]">Details</h2>{!edit && <button type="button" className={btnGhost} onClick={() => setEdit({ title: s.title, description: s.description || '', thumbnailUrl: s.thumbnailUrl || '', targetYear: s.targetYear || '' })}>Edit details</button>}</div>
              {edit ? (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  <div className="md:col-span-2"><Field label="Series name"><input className={inp} value={edit.title} maxLength={200} onChange={(e) => setEdit({ ...edit, title: e.target.value })} /></Field></div>
                  <div className="md:col-span-2"><Field label="Description"><textarea className={`${inp} min-h-[90px]`} value={edit.description} maxLength={2000} onChange={(e) => setEdit({ ...edit, description: e.target.value })} /></Field></div>
                  <Field label="Target exam year"><input type="number" className={inp} value={edit.targetYear} onChange={(e) => setEdit({ ...edit, targetYear: e.target.value })} /></Field>
                  <div><span className="mb-1 block text-[11px] font-bold text-slate-600">Thumbnail</span><ThumbnailInput value={edit.thumbnailUrl} onChange={(u) => setEdit({ ...edit, thumbnailUrl: u })} /></div>
                  <div className="flex justify-end gap-2 md:col-span-2"><button type="button" className={btnGhost} onClick={() => setEdit(null)}>Cancel</button><button type="button" className={btnPrimary} disabled={busy || edit.title.trim().length < 3} onClick={() => put({ title: edit.title.trim(), description: edit.description.trim(), thumbnailUrl: edit.thumbnailUrl || null, ...(Number(edit.targetYear) ? { targetYear: Number(edit.targetYear) } : {}) }, 'Details saved.')}>Save</button></div>
                </div>
              ) : (
                <div className="flex flex-wrap gap-4 text-sm">
                  {s.thumbnailUrl ? <img src={s.thumbnailUrl} alt="" className="h-20 w-36 rounded-lg border border-slate-200 object-cover" /> : null}
                  <div className="min-w-0 flex-1 space-y-1"><p className="whitespace-pre-line text-slate-700">{s.description || <span className="text-slate-400">No description.</span>}</p><p className="text-xs text-slate-500">Target year {s.targetYear || '—'} · created {fmtDay(s.createdAt)}</p></div>
                </div>
              )}
            </section>
          </div>

          <div className="space-y-4">
            <section className={`${card} space-y-3`} aria-labelledby="pub-h">
              <div className="flex items-center justify-between"><h2 id="pub-h" className="text-sm font-black text-[#172B4D]">Publish</h2><Pill v={s.status} /></div>
              <ul className="space-y-1.5 text-sm">
                {[[list.length > 0, 'At least one test added'], [published.length > 0, `At least one test published (${published.length} of ${list.length})`], [accessReady, 'Access set (price, course or free)']].map(([ok, label]) => (
                  <li key={String(label)} className="flex items-start gap-2">{ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" /> : <Circle className="mt-0.5 h-4 w-4 shrink-0 text-slate-300" aria-hidden="true" />}<span className={ok ? 'text-slate-800' : 'text-slate-500'}>{label}</span><span className="sr-only">{ok ? 'done' : 'not done'}</span></li>
                ))}
              </ul>
              {s.status === 'Published' ? (
                <div className="space-y-2"><p className="text-xs text-slate-600">Students with access can see this series.</p>
                  <button type="button" className={btnGhost} disabled={busy} onClick={() => confirmAction('Move this series back to draft? Students will no longer see it in the catalogue. Their attempts and purchases are kept.') && put({ status: 'Draft' }, 'Series moved back to draft.')}>Move back to draft</button></div>
              ) : s.status === 'Archived' ? <p className="text-xs text-slate-600">Archived. Restore it from the full series library.</p> : (
                <button type="button" className={btnPrimary} disabled={busy || published.length === 0 || !accessReady} onClick={() => confirmAction(`Publish “${s.title}”? It will appear for students.`) && put({ status: 'Published' }, 'Series published.')}>Publish series</button>
              )}
            </section>

            <section className={`${card} space-y-2`} aria-labelledby="acc-h">
              <h2 id="acc-h" className="text-sm font-black text-[#172B4D]">Access</h2>
              {selling.error && <Notice kind="error">{selling.error}</Notice>}
              {sale && <>
                <p className="text-sm">{SALE_LABEL[sale.saleModel] || sale.saleModel}{Number(sale.price) > 0 ? ` · ₹${sale.price}` : ''}{sale.isFree ? ' · free' : ''}</p>
                {sale.bundles.filter((b: any) => b.status === 'ACTIVE').map((b: any) => <p key={b.id} className="text-xs text-slate-600">Included with {b.courseTitle || `course #${b.courseId}`}</p>)}
              </>}
              <Link className={btnGhost} href={`/admin/test-series/sales?seriesId=${s.id}`}>Change price or course access</Link>
            </section>

            {cat && (
              <section className={`${card} space-y-2`} aria-labelledby="cfg-h">
                <div className="flex items-center justify-between gap-2"><h2 id="cfg-h" className="text-sm font-black text-[#172B4D]">{cat.name} exam configuration</h2><ConfigBadge cfg={cat.configuration} /></div>
                <ConfigSummary cfg={cat.configuration} />
                <p className="text-[11px] text-slate-500">New tests in this series inherit it automatically.</p>
              </section>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export default function SeriesWorkspacePage() {
  return <Suspense fallback={<Loading />}><WorkspaceInner /></Suspense>;
}
