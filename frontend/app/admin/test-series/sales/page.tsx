'use client';
import { useEffect, useState } from 'react';
import { TsHeader, useLoad, call, useFlash, card, inp, btnPrimary, btnGhost, Field, Loading, Notice, Pill, SALE_LABEL, fmtDate } from '@/components/admin/ts/kit';

const toLocal = (iso: string | null) => (iso ? new Date(new Date(iso).getTime() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '');
const fromLocal = (v: string) => (v ? new Date(v).toISOString() : null);

export default function TsSalesPage() {
  const overview = useLoad<any>('/api/admin/ts/overview');
  const [seriesId, setSeriesId] = useState('');
  // Opened from a series workspace: /admin/test-series/sales?seriesId=<id> preselects that series.
  useEffect(() => { const v = new URLSearchParams(window.location.search).get('seriesId'); if (v && /^\d{1,9}$/.test(v)) setSeriesId(v); }, []);
  const sell = useLoad<any>(seriesId ? `/api/admin/ts/series/${seriesId}/selling` : null);
  const access = useLoad<any>(seriesId ? `/api/admin/test-series/${seriesId}/access` : null);
  const { node, fromResult } = useFlash();
  const [indep, setIndep] = useState<any | null>(null);
  const [bundle, setBundle] = useState<any>({ courseId: '', accessStartsAt: '', accessEndsAt: '', note: '' });
  const [busy, setBusy] = useState(false);
  const s = sell.data;

  const put = async (body: any, ok: string) => {
    setBusy(true);
    const r = await call('PUT', `/api/admin/ts/series/${seriesId}/selling`, body);
    setBusy(false);
    if (fromResult(r, ok)) { sell.reload(); overview.reload(); setIndep(null); }
  };
  const startIndep = () => setIndep({ enabled: s.independentSaleEnabled, salesActive: s.independentSale?.salesActive !== false, accessDays: s.independentSale?.accessDays ?? '', accessEndsAt: s.independentSale?.accessEndsAt ?? null, salesEndsAt: s.independentSale?.salesEndsAt ?? null, price: s.price, isFree: s.isFree });

  return (
    <div className="space-y-4">
      <TsHeader title="Sales & Entitlements" subtitle="Model A: sold independently · Model B: included in course bundles · Model C: both. Paid access is only granted after server-verified payment or an audited admin grant." />
      {node}
      <div className={card}><Field label="Test series"><select className={inp} value={seriesId} onChange={(e) => { setSeriesId(e.target.value); setIndep(null); }}><option value="">Choose a series…</option>{(overview.data?.series || []).map((x: any) => <option key={x.id} value={x.id}>{x.title} — {SALE_LABEL[x.saleModel] || x.saleModel}</option>)}</select></Field></div>
      {sell.error && <Notice kind="error">{sell.error}</Notice>}
      {seriesId && (sell.loading && !s ? <Loading /> : s && (
        <>
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            <div className={`${card} space-y-3`}>
              <div className="flex items-center justify-between"><h2 className="text-sm font-black text-[#172B4D]">Independent sale (Model A)</h2><span className="text-xs font-bold text-slate-700">Current model: {SALE_LABEL[s.saleModel] || s.saleModel}</span></div>
              {!indep ? (
                <div className="space-y-1 text-sm text-slate-700">
                  <p>Sold on its own: <strong>{s.independentSaleEnabled ? 'Yes' : 'No'}</strong>{s.independentSaleEnabled && <> · {s.isFree ? 'Free for signed-in students' : `₹${Number(s.price || 0).toLocaleString('en-IN')}`} · sales {s.independentSale?.salesActive === false ? 'paused' : 'open'}</>}</p>
                  <p className="text-xs text-slate-600">Access: {s.independentSale?.accessDays ? `${s.independentSale.accessDays} days from purchase` : 'no time limit'}{s.independentSale?.accessEndsAt ? `, ends ${fmtDate(s.independentSale.accessEndsAt)}` : ''}{s.independentSale?.salesEndsAt ? ` · sales end ${fmtDate(s.independentSale.salesEndsAt)}` : ''}</p>
                  {s.independentSale?.rulesEffectiveFrom && <p className="text-[11px] text-slate-500">Access rules apply to purchases from {fmtDate(s.independentSale.rulesEffectiveFrom)}; earlier purchasers keep their access.</p>}
                  <button type="button" className={`${btnGhost} mt-2`} onClick={startIndep}>Change</button>
                </div>
              ) : (
                <div className="space-y-2">
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4 accent-[#1455C0]" checked={indep.enabled} onChange={(e) => setIndep({ ...indep, enabled: e.target.checked })} />Sell this series on its own</label>
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4 accent-[#1455C0]" checked={indep.salesActive} onChange={(e) => setIndep({ ...indep, salesActive: e.target.checked })} />Sales open (new purchases allowed)</label>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <Field label="Price (₹)"><input type="number" min={0} className={inp} value={indep.price} onChange={(e) => setIndep({ ...indep, price: e.target.value })} /></Field>
                    <label className="flex items-end gap-2 pb-2 text-sm"><input type="checkbox" className="h-4 w-4 accent-[#1455C0]" checked={indep.isFree} onChange={(e) => setIndep({ ...indep, isFree: e.target.checked })} />Free (price must be 0)</label>
                    <Field label="Access days after purchase" hint="Empty = no limit"><input type="number" min={1} className={inp} value={indep.accessDays} onChange={(e) => setIndep({ ...indep, accessDays: e.target.value })} /></Field>
                    <Field label="Access ends on (optional)"><input type="datetime-local" className={inp} value={toLocal(indep.accessEndsAt)} onChange={(e) => setIndep({ ...indep, accessEndsAt: fromLocal(e.target.value) })} /></Field>
                    <Field label="Sales end on (optional)"><input type="datetime-local" className={inp} value={toLocal(indep.salesEndsAt)} onChange={(e) => setIndep({ ...indep, salesEndsAt: fromLocal(e.target.value) })} /></Field>
                  </div>
                  <Notice kind="info">Changing access rules never shortens access for people who already bought.</Notice>
                  <div className="flex justify-end gap-2"><button type="button" className={btnGhost} onClick={() => setIndep(null)}>Cancel</button><button type="button" className={btnPrimary} disabled={busy} onClick={() => put({ action: 'independent', ...indep, price: Number(indep.price) || 0, accessDays: indep.accessDays === '' ? null : Number(indep.accessDays) }, 'Independent sale settings saved.')}>Save</button></div>
                </div>
              )}
            </div>
            <div className={`${card} space-y-3`}>
              <h2 className="text-sm font-black text-[#172B4D]">Course bundles (Model B)</h2>
              <ul className="divide-y divide-slate-100 text-sm">
                {s.bundles.map((b: any) => (
                  <li key={b.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <div><div className="font-semibold">{b.courseTitle || `Course #${b.courseId}`}{b.courseArchived ? ' (archived course)' : ''}</div><div className="text-[11px] text-slate-500">{b.accessStartsAt || b.accessEndsAt ? `Access ${b.accessStartsAt ? `from ${fmtDate(b.accessStartsAt)}` : ''} ${b.accessEndsAt ? `until ${fmtDate(b.accessEndsAt)}` : ''}` : 'Access for the whole enrolment'}{b.origin === 'legacy-courseId' ? ' · migrated link' : ''}</div></div>
                    <div className="flex items-center gap-2"><Pill v={b.status} /><button type="button" className={btnGhost} disabled={busy} onClick={() => put({ action: 'update-bundle', bundleId: b.id, status: b.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE', accessStartsAt: b.accessStartsAt, accessEndsAt: b.accessEndsAt }, b.status === 'ACTIVE' ? 'Bundle deactivated. Course students lose access through this course; individual purchases are unaffected.' : 'Bundle reactivated.')}>{b.status === 'ACTIVE' ? 'Deactivate' : 'Reactivate'}</button></div>
                  </li>
                ))}
                {s.bundles.length === 0 && <li className="py-2 text-xs text-slate-500">Not included in any course.</li>}
              </ul>
              <div className="grid grid-cols-1 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 sm:grid-cols-2">
                <Field label="Add to course"><select className={inp} value={bundle.courseId} onChange={(e) => setBundle({ ...bundle, courseId: e.target.value })}><option value="">Choose a course…</option>{(overview.data?.courses || []).map((c: any) => <option key={c.id} value={c.id}>{c.title}</option>)}</select></Field>
                <Field label="Note (optional)"><input className={inp} value={bundle.note} onChange={(e) => setBundle({ ...bundle, note: e.target.value })} /></Field>
                <Field label="Access from (optional)"><input type="datetime-local" className={inp} value={bundle.accessStartsAt} onChange={(e) => setBundle({ ...bundle, accessStartsAt: e.target.value })} /></Field>
                <Field label="Access until (optional)"><input type="datetime-local" className={inp} value={bundle.accessEndsAt} onChange={(e) => setBundle({ ...bundle, accessEndsAt: e.target.value })} /></Field>
                <div className="sm:col-span-2 flex justify-end"><button type="button" className={btnPrimary} disabled={busy || !bundle.courseId} onClick={async () => { await put({ action: 'add-bundle', courseId: Number(bundle.courseId), note: bundle.note, accessStartsAt: fromLocal(bundle.accessStartsAt), accessEndsAt: fromLocal(bundle.accessEndsAt) }, 'Added to the course bundle.'); setBundle({ courseId: '', accessStartsAt: '', accessEndsAt: '', note: '' }); }}>Add to course</button></div>
              </div>
            </div>
          </div>
          <div className={`${card} overflow-x-auto p-0`}>
            <h2 className="px-4 pt-3 text-sm font-black text-[#172B4D]">Purchases, grants and course enrolments</h2>
            <p className="px-4 text-[11px] text-slate-500">Admin grants are made from Enrolments (audited). Needs the Enrolments read permission.</p>
            {access.error ? <div className="p-4"><Notice kind="warn">{access.error}</Notice></div> : !access.data ? <Loading /> : (
              <table className="mt-2 min-w-[900px] w-full text-sm">
                <thead className="border-y border-slate-200 bg-slate-50 text-[11px] font-black uppercase tracking-wider text-slate-500"><tr><th className="px-3 py-2 text-left">Student</th><th className="px-3 py-2 text-left">Via</th><th className="px-3 py-2 text-left">Source</th><th className="px-3 py-2 text-left">Settlement</th><th className="px-3 py-2 text-left">Enrolled</th><th className="px-3 py-2 text-left">Access</th><th className="px-3 py-2 text-left">Attempts</th></tr></thead>
                <tbody className="divide-y divide-slate-100">
                  {(access.data.access || []).map((r: any) => (
                    <tr key={r.enrollmentId}><td className="px-3 py-1.5"><div className="font-semibold">{r.student.fullName || `User #${r.student.id}`}</div><div className="text-[11px] text-slate-500">{r.student.email}</div></td><td className="px-3 py-1.5 text-xs">{r.via === 'COURSE_ENROLMENT' ? `Course ${r.productKey}` : 'Series purchase / grant'}</td><td className="px-3 py-1.5 text-xs">{r.source}</td><td className="px-3 py-1.5 text-xs">{r.settlementStatus}</td><td className="px-3 py-1.5 text-xs">{fmtDate(r.enrolledAt)}</td><td className="px-3 py-1.5">{r.grantsAccess ? <Pill v="ACTIVE" label="Has access" /> : <Pill v="INACTIVE" label="No access" />}</td><td className="px-3 py-1.5 text-xs">{r.attempts.completed}/{r.attempts.total}{r.attempts.best !== null ? ` · best ${r.attempts.best}` : ''}</td></tr>
                  ))}
                  {(access.data.access || []).length === 0 && <tr><td colSpan={7} className="px-3 py-8 text-center text-slate-500">No purchases or enrolments yet.</td></tr>}
                </tbody>
              </table>
            )}
          </div>
        </>
      ))}
    </div>
  );
}
