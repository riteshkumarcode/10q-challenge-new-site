'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { Copy, Archive, RotateCcw, Pencil, Search } from 'lucide-react';
import { TsHeader, useLoad, call, useFlash, card, inp, btnGhost, th, td, Loading, Notice, Pill, SALE_LABEL, fmtDay, confirmAction } from '@/components/admin/ts/kit';

const PAGE = 15;
type SortKey = 'title' | 'updatedAt' | 'createdAt' | 'price' | 'tests';

export default function TsLibraryPage() {
  const { data, error, loading, reload } = useLoad<any>('/api/admin/ts/overview');
  const { node, fromResult } = useFlash();
  const [q, setQ] = useState('');
  const [exam, setExam] = useState('');
  const [status, setStatus] = useState('');
  const [model, setModel] = useState('');
  const [course, setCourse] = useState('');
  const [sort, setSort] = useState<SortKey>('updatedAt');
  const [dir, setDir] = useState<1 | -1>(-1);
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState<number | null>(null);

  const rows = useMemo(() => {
    let r: any[] = data?.series || [];
    const s = q.trim().toLowerCase();
    if (s) r = r.filter((x) => x.title.toLowerCase().includes(s) || String(x.id) === s || String(x.examTag || '').toLowerCase().includes(s));
    if (exam) r = r.filter((x) => String(x.examId ?? '') === exam || (!x.examId && x.examTag === exam));
    if (status) r = r.filter((x) => x.status === status);
    if (model) r = r.filter((x) => x.saleModel === model);
    if (course) r = r.filter((x) => x.courses.some((c: any) => String(c.id) === course));
    const key = (x: any) => (sort === 'tests' ? x.tests.total : sort === 'price' ? Number(x.price) : sort === 'title' ? x.title.toLowerCase() : String(x[sort] || ''));
    return [...r].sort((a, b) => (key(a) > key(b) ? dir : key(a) < key(b) ? -dir : 0));
  }, [data, q, exam, status, model, course, sort, dir]);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const view = rows.slice((Math.min(page, pages) - 1) * PAGE, Math.min(page, pages) * PAGE);
  const tags = useMemo(() => [...new Set((data?.series || []).filter((x: any) => !x.examId).map((x: any) => x.examTag))] as string[], [data]);

  const act = async (id: number, action: string, label: string) => {
    if (action !== 'duplicate' && !confirmAction(`${label} test series #${id}?${action === 'archive' ? ' Students keep their results; nobody can start new attempts.' : ''}`)) return;
    setBusy(id);
    const r = await call('POST', `/api/admin/ts/series/${id}/actions`, { action });
    fromResult(r, action === 'duplicate' && r.ok ? `Duplicated as draft series #${(r.data as any).id}. Course links and purchases were not copied.` : `${label} done.`);
    setBusy(null);
    if (r.ok) reload();
  };
  const sortBtn = (k: SortKey, label: string) => (
    <button type="button" className="font-black uppercase" onClick={() => { if (sort === k) setDir((d) => (d === 1 ? -1 : 1)); else { setSort(k); setDir(k === 'title' ? 1 : -1); } }}>
      {label}{sort === k ? (dir === 1 ? ' ↑' : ' ↓') : ''}
    </button>
  );

  return (
    <div className="space-y-4">
      <TsHeader title="Test Series Library" subtitle="Every series with its exam, pattern, tests, selling model and status. Series with history are archived, never deleted."
        actions={<Link href="/admin/test-series" className={btnGhost}>Create / edit series</Link>} />
      {node}
      {error && <Notice kind="error">{error}</Notice>}
      <div className={`${card} grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-6`}>
        <label className="relative lg:col-span-2"><span className="sr-only">Search</span>
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" aria-hidden="true" />
          <input className={`${inp} pl-8`} placeholder="Search name, id or exam" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
        </label>
        <select aria-label="Exam" className={inp} value={exam} onChange={(e) => { setExam(e.target.value); setPage(1); }}>
          <option value="">All exams</option>
          {(data?.exams || []).map((e: any) => <option key={e.id} value={String(e.id)}>{e.name}</option>)}
          {tags.map((t) => <option key={t} value={t}>{t} (exam tag)</option>)}
        </select>
        <select aria-label="Status" className={inp} value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="">All statuses</option><option>Published</option><option>Draft</option><option>Archived</option>
        </select>
        <select aria-label="Selling model" className={inp} value={model} onChange={(e) => { setModel(e.target.value); setPage(1); }}>
          <option value="">All selling models</option>{Object.entries(SALE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <select aria-label="Linked course" className={inp} value={course} onChange={(e) => { setCourse(e.target.value); setPage(1); }}>
          <option value="">All courses</option>{(data?.courses || []).map((c: any) => <option key={c.id} value={String(c.id)}>{c.title}</option>)}
        </select>
      </div>
      {loading && !data ? <Loading /> : (
        <div className={`${card} overflow-x-auto p-0`}>
          <table className="min-w-[1100px] w-full">
            <thead className="border-b border-slate-200 bg-slate-50">
              <tr><th className={th}>{sortBtn('title', 'Name')}</th><th className={th}>Exam</th><th className={th}>Pattern</th><th className={th}>{sortBtn('tests', 'Tests')}</th><th className={th}>Selling</th><th className={th}>{sortBtn('price', 'Price')}</th><th className={th}>Courses</th><th className={th}>Status</th><th className={th}>{sortBtn('createdAt', 'Created')}</th><th className={th}>{sortBtn('updatedAt', 'Updated')}</th><th className={th}>Actions</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {view.map((s: any) => (
                <tr key={s.id}>
                  <td className={td}><div className="font-semibold text-slate-900">{s.title}</div><div className="text-[11px] text-slate-500">#{s.id} · {s.attempts.total} attempt(s){s.page.published ? ' · page published' : ''}</div></td>
                  <td className={td}>{s.examName || <span className="text-slate-500">{s.examTag}</span>}</td>
                  <td className={td}>{s.pattern ? <span>{s.pattern.name} <span className="text-[11px] text-slate-500">v{s.pattern.version}</span></span> : <span className="text-slate-400">—</span>}</td>
                  <td className={td}>{s.tests.total}<span className="text-[11px] text-slate-500"> ({s.tests.published} live)</span></td>
                  <td className={td}>{SALE_LABEL[s.saleModel] || s.saleModel}</td>
                  <td className={td}>{s.isFree ? 'Free' : `₹${Number(s.price || 0).toLocaleString('en-IN')}`}</td>
                  <td className={td}>{s.courses.length ? s.courses.map((c: any) => <div key={c.id} className="text-xs">{c.title}</div>) : <span className="text-slate-400">—</span>}</td>
                  <td className={td}><Pill v={s.status} /></td>
                  <td className={td}>{fmtDay(s.createdAt)}</td>
                  <td className={td}>{fmtDay(s.updatedAt)}</td>
                  <td className={td}>
                    <div className="flex flex-wrap gap-1">
                      <Link href={`/admin/test-series/tests?seriesId=${s.id}`} className={btnGhost} title="Tests"><Pencil className="h-3.5 w-3.5" aria-hidden="true" />Tests</Link>
                      <button type="button" className={btnGhost} disabled={busy === s.id} onClick={() => act(s.id, 'duplicate', 'Duplicate')}><Copy className="h-3.5 w-3.5" aria-hidden="true" />Duplicate</button>
                      {s.status === 'Archived'
                        ? <button type="button" className={btnGhost} disabled={busy === s.id} onClick={() => act(s.id, 'restore', 'Restore')}><RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />Restore</button>
                        : <button type="button" className={btnGhost} disabled={busy === s.id} onClick={() => act(s.id, 'archive', 'Archive')}><Archive className="h-3.5 w-3.5" aria-hidden="true" />Archive</button>}
                    </div>
                  </td>
                </tr>
              ))}
              {view.length === 0 && <tr><td colSpan={11} className="px-3 py-10 text-center text-sm text-slate-500">No test series match these filters.</td></tr>}
            </tbody>
          </table>
          <div className="flex items-center justify-between border-t border-slate-200 px-3 py-2 text-xs text-slate-600">
            <span>{rows.length} series</span>
            <div className="flex items-center gap-2">
              <button type="button" className={btnGhost} disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</button>
              <span>Page {Math.min(page, pages)} of {pages}</span>
              <button type="button" className={btnGhost} disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>Next</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
