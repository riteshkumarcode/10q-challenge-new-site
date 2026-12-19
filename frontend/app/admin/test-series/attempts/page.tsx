'use client';
import { useEffect, useState } from 'react';
import { TsHeader, useLoad, call, card, inp, btnGhost, Loading, Notice, Pill, fmtDate } from '@/components/admin/ts/kit';

export default function TsAttemptsPage() {
  const overview = useLoad<any>('/api/admin/ts/overview');
  const [f, setF] = useState({ seriesId: '', status: '', search: '', page: 1 });
  const [res, setRes] = useState<any>(null);
  useEffect(() => {
    const t = setTimeout(async () => {
      const q = new URLSearchParams({ page: String(f.page), pageSize: '25', ...(f.seriesId ? { seriesId: f.seriesId } : {}), ...(f.status ? { status: f.status } : {}), ...(f.search ? { search: f.search } : {}) });
      const r = await call('GET', `/api/admin/ts/attempts?${q}`);
      setRes(r.ok ? r.body : { error: r.error });
    }, 250);
    return () => clearTimeout(t);
  }, [f]);
  const total = res?.pagination?.total || 0;
  return (
    <div className="space-y-4">
      <TsHeader title="Student Attempts" subtitle="Read-only list of attempts. Scores are computed on the server at submission and never edited here." />
      <div className={`${card} grid grid-cols-1 gap-2 sm:grid-cols-3`}>
        <select aria-label="Series" className={inp} value={f.seriesId} onChange={(e) => setF({ ...f, seriesId: e.target.value, page: 1 })}><option value="">All series</option>{(overview.data?.series || []).map((s: any) => <option key={s.id} value={s.id}>{s.title}</option>)}</select>
        <select aria-label="Status" className={inp} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value, page: 1 })}><option value="">All statuses</option><option value="IN_PROGRESS">In progress</option><option value="COMPLETED">Completed</option><option value="ABANDONED">Abandoned</option></select>
        <input aria-label="Search student" className={inp} placeholder="Student name, email or attempt id" value={f.search} onChange={(e) => setF({ ...f, search: e.target.value, page: 1 })} />
      </div>
      {res?.error && <Notice kind="error">{res.error}</Notice>}
      {!res ? <Loading /> : (
        <div className={`${card} overflow-x-auto p-0`}>
          <table className="min-w-[960px] w-full text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-black uppercase tracking-wider text-slate-500"><tr><th className="px-3 py-2 text-left">Student</th><th className="px-3 py-2 text-left">Test</th><th className="px-3 py-2 text-left">Status</th><th className="px-3 py-2 text-left">Started</th><th className="px-3 py-2 text-left">Submitted</th><th className="px-3 py-2 text-left">Score</th><th className="px-3 py-2 text-left">Accuracy</th><th className="px-3 py-2" /></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {(res.data || []).map((a: any) => (
                <tr key={a.id}>
                  <td className="px-3 py-2"><div className="font-semibold">{a.studentName}</div><div className="text-[11px] text-slate-500">{a.studentEmail}</div></td>
                  <td className="px-3 py-2"><div>{a.testTitle}</div><div className="text-[11px] text-slate-500">test #{a.testId} · series #{a.seriesId} · engine {a.engine}</div></td>
                  <td className="px-3 py-2"><Pill v={a.status} />{a.submissionReason === 'TIMEOUT' && <div className="text-[10px] text-slate-500">time-out</div>}</td>
                  <td className="px-3 py-2 text-xs">{fmtDate(a.startedAt)}</td>
                  <td className="px-3 py-2 text-xs">{fmtDate(a.submittedAt)}</td>
                  <td className="px-3 py-2 font-semibold">{a.score ? `${a.score.final} / ${a.score.max}` : '—'}</td>
                  <td className="px-3 py-2">{a.score ? `${a.score.accuracy}%` : '—'}</td>
                  <td className="px-3 py-2 text-right">{a.status === 'COMPLETED' && <a className={btnGhost} href={`/api/student/tests/attempts/${a.id}/report.pdf`} target="_blank" rel="noreferrer">PDF report</a>}</td>
                </tr>
              ))}
              {(res.data || []).length === 0 && <tr><td colSpan={8} className="px-3 py-10 text-center text-slate-500">No attempts match.</td></tr>}
            </tbody>
          </table>
          <div className="flex items-center justify-between border-t border-slate-200 px-3 py-2 text-xs text-slate-600"><span>{total} attempt(s)</span><div className="flex gap-2"><button type="button" className={btnGhost} disabled={f.page <= 1} onClick={() => setF({ ...f, page: f.page - 1 })}>Previous</button><button type="button" className={btnGhost} disabled={f.page * 25 >= total} onClick={() => setF({ ...f, page: f.page + 1 })}>Next</button></div></div>
        </div>
      )}
    </div>
  );
}
