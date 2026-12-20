'use client';
// New test series wizard: exam → details → access → create (always as a Draft).
// Uses the existing series API (POST /api/admin/test-series) and selling API; the series inherits the
// category's exam tag and exam configuration, so no marking or timing settings are asked for here.
import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Check } from 'lucide-react';
import { TsHeader, useLoad, call, card, inp, btnPrimary, btnGhost, Field, Loading, Notice } from '@/components/admin/ts/kit';
import { ConfigBadge, ConfigSummary, ThumbnailInput } from '@/components/admin/ts/category-kit';

const STEPS = ['Exam', 'Details', 'Access', 'Create'];

function WizardInner() {
  const sp = useSearchParams();
  const router = useRouter();
  const cats = useLoad<any>('/api/admin/ts/categories');
  const overview = useLoad<any>('/api/admin/ts/overview');
  const [step, setStep] = useState(0);
  const [f, setF] = useState({ category: sp.get('category') || '', title: '', description: '', thumbnailUrl: '', targetYear: String(new Date().getFullYear() + 1), access: 'PAID', price: '', courseId: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; seriesId?: number } | null>(null);

  const categories: any[] = (cats.data?.categories || []).filter((c: any) => c.status === 'Active');
  const cat = categories.find((c) => c.key === f.category);
  const courses: any[] = overview.data?.courses || [];
  useEffect(() => { if (sp.get('category') && cat && step === 0) setStep(1); }, [cat]); // eslint-disable-line react-hooks/exhaustive-deps

  const detailsOk = f.title.trim().length >= 3;
  const priceNum = Number(f.price);
  const accessOk = f.access === 'FREE' || (f.access === 'PAID' && priceNum > 0) || (f.access === 'COURSE' && !!f.courseId) || (f.access === 'BOTH' && !!f.courseId && priceNum > 0);
  const canNext = [!!cat, detailsOk, accessOk, true][step];

  const create = async () => {
    if (!cat) return;
    setBusy(true); setError(null);
    const pattern = cat.configuration.pattern;
    const paid = f.access === 'PAID' || f.access === 'BOTH';
    const r = await call<any>('POST', '/api/admin/test-series', {
      title: f.title.trim(), description: f.description.trim(), examTag: cat.examTags[0],
      ...(cat.defaultPatternId && pattern ? { patternId: cat.defaultPatternId } : {}),
      ...(cat.examId ? { examId: cat.examId } : {}),
      durationMinutes: pattern?.durationMinutes || 180, targetYear: Number(f.targetYear) || undefined,
      price: paid ? priceNum : 0, isFree: f.access === 'FREE', thumbnailUrl: f.thumbnailUrl || undefined,
      status: 'Draft', showOnPublicSite: true,
    });
    if (!r.ok) { setBusy(false); setError({ text: r.error }); return; }
    const id = Number(r.data.id);
    if (f.access === 'COURSE' || f.access === 'BOTH') {
      const b = await call('PUT', `/api/admin/ts/series/${id}/selling`, { action: 'add-bundle', courseId: Number(f.courseId) });
      if (!b.ok) { setBusy(false); setError({ text: `The series was created as a draft, but the course could not be linked: ${b.error}`, seriesId: id }); return; }
      if (f.access === 'COURSE') {
        const s = await call('PUT', `/api/admin/ts/series/${id}/selling`, { action: 'independent', enabled: false, salesActive: true, accessDays: null, accessEndsAt: null, salesEndsAt: null });
        if (!s.ok) { setBusy(false); setError({ text: `The series was created and linked to the course, but separate sale could not be switched off: ${s.error}`, seriesId: id }); return; }
      }
    }
    router.push(`/admin/test-series/series/${id}?created=1`);
  };

  const accessText = { PAID: `Sold separately at ₹${f.price || '—'}`, COURSE: `Included with ${courses.find((c) => String(c.id) === f.courseId)?.title || 'a course'}`, BOTH: `Included with ${courses.find((c) => String(c.id) === f.courseId)?.title || 'a course'} and sold separately at ₹${f.price || '—'}`, FREE: 'Free for every signed-in student' }[f.access];

  return (
    <div className="space-y-4">
      <TsHeader title="New test series" subtitle="Four short steps. The series starts as a draft; you publish it after adding at least one published test." />
      <ol className="flex flex-wrap gap-2" aria-label="Steps">
        {STEPS.map((s, i) => (
          <li key={s} aria-current={i === step ? 'step' : undefined} className={`flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-bold ${i === step ? 'bg-[#1455C0] text-white' : i < step ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}>
            <span className="flex h-5 w-5 items-center justify-center rounded-full bg-white/20">{i < step ? <Check className="h-3 w-3" aria-hidden="true" /> : i + 1}</span>{s}
          </li>
        ))}
      </ol>
      {cats.error && <Notice kind="error">{cats.error}</Notice>}
      {error && <Notice kind="error"><p className="font-semibold">{error.text}</p>{error.seriesId && <Link className="underline" href={`/admin/test-series/series/${error.seriesId}`}>Open the draft series</Link>}</Notice>}
      {!cats.data || !overview.data ? <Loading /> : (
        <div className={`${card} space-y-4`}>
          {step === 0 && (
            <fieldset className="space-y-3">
              <legend className="text-sm font-black text-[#172B4D]">Which exam is this test series for?</legend>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                {categories.map((c) => (
                  <label key={c.key} className={`cursor-pointer rounded-xl border-2 p-4 ${f.category === c.key ? 'border-[#1455C0] bg-[#1455C0]/5' : 'border-slate-200 hover:border-slate-300'}`}>
                    <input type="radio" name="category" className="sr-only" checked={f.category === c.key} onChange={() => setF({ ...f, category: c.key })} />
                    <div className="flex items-center justify-between gap-2"><span className="text-lg font-black text-[#172B4D]">{c.name}</span><ConfigBadge cfg={c.configuration} /></div>
                    <div className="mt-2"><ConfigSummary cfg={c.configuration} /></div>
                  </label>
                ))}
              </div>
              {cat && cat.configuration.state === 'NOT_CONFIGURED' && <Notice kind="warn">{cat.name} has no exam configuration yet, so its tests start as custom tests. You can still create the series; choose the configuration under Exam Categories → Settings once it is verified.</Notice>}
            </fieldset>
          )}
          {step === 1 && (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <div className="md:col-span-2"><Field label="Series name" hint="For example: BITSAT 2027 Full Mock Series"><input className={inp} value={f.title} maxLength={200} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field></div>
              <div className="md:col-span-2"><Field label="Short description (shown to students)"><textarea className={`${inp} min-h-[90px]`} value={f.description} maxLength={2000} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field></div>
              <Field label="Target exam year"><input type="number" min={2024} max={2100} className={inp} value={f.targetYear} onChange={(e) => setF({ ...f, targetYear: e.target.value })} /></Field>
              <div><span className="mb-1 block text-[11px] font-bold text-slate-600">Thumbnail (optional)</span><ThumbnailInput value={f.thumbnailUrl} onChange={(u) => setF({ ...f, thumbnailUrl: u })} /></div>
            </div>
          )}
          {step === 2 && (
            <fieldset className="space-y-3">
              <legend className="text-sm font-black text-[#172B4D]">How do students get access?</legend>
              <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                {[['PAID', 'Sold separately', 'Students buy this series on its own.'], ['COURSE', 'Included with a course', 'Students enrolled in the course get it. Not sold separately.'], ['BOTH', 'Both', 'Included with a course and also sold separately.'], ['FREE', 'Free', 'Every signed-in student can take it.']].map(([k, t, h]) => (
                  <label key={k} className={`cursor-pointer rounded-xl border-2 p-3 ${f.access === k ? 'border-[#1455C0] bg-[#1455C0]/5' : 'border-slate-200 hover:border-slate-300'}`}>
                    <input type="radio" name="access" className="sr-only" checked={f.access === k} onChange={() => setF({ ...f, access: k })} />
                    <div className="text-sm font-bold text-slate-900">{t}</div><div className="text-xs text-slate-600">{h}</div>
                  </label>
                ))}
              </div>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {(f.access === 'PAID' || f.access === 'BOTH') && <Field label="Price (₹)"><input type="number" min={1} step="0.01" className={inp} value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} /></Field>}
                {(f.access === 'COURSE' || f.access === 'BOTH') && <Field label="Course"><select className={inp} value={f.courseId} onChange={(e) => setF({ ...f, courseId: e.target.value })}><option value="">Choose a course…</option>{courses.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}</select></Field>}
              </div>
              <p className="text-[11px] text-slate-500">Students only get access after a verified payment, a course enrolment or an administrator grant. Existing purchases are never changed here.</p>
            </fieldset>
          )}
          {step === 3 && cat && (
            <div className="space-y-3">
              <h2 className="text-sm font-black text-[#172B4D]">Check and create</h2>
              <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
                <div><dt className="text-[11px] font-bold uppercase text-slate-500">Exam</dt><dd>{cat.name}</dd></div>
                <div><dt className="text-[11px] font-bold uppercase text-slate-500">Name</dt><dd>{f.title}</dd></div>
                <div><dt className="text-[11px] font-bold uppercase text-slate-500">Access</dt><dd>{accessText}</dd></div>
                <div><dt className="text-[11px] font-bold uppercase text-slate-500">Status</dt><dd>Draft (not visible to students)</dd></div>
                <div className="sm:col-span-2"><dt className="text-[11px] font-bold uppercase text-slate-500">Exam configuration for its tests</dt><dd><ConfigSummary cfg={cat.configuration} /></dd></div>
              </dl>
            </div>
          )}
          <div className="flex justify-between gap-2 border-t border-slate-100 pt-3">
            {step === 0 ? <Link className={btnGhost} href="/admin/test-series/series">Cancel</Link> : <button type="button" className={btnGhost} disabled={busy} onClick={() => setStep(step - 1)}>Back</button>}
            {step < 3 ? <button type="button" className={btnPrimary} disabled={!canNext} onClick={() => setStep(step + 1)}>Next</button>
              : <button type="button" className={btnPrimary} disabled={busy} onClick={create}>{busy ? 'Creating…' : 'Create draft series'}</button>}
          </div>
        </div>
      )}
    </div>
  );
}

export default function NewSeriesPage() {
  return <Suspense fallback={<Loading />}><WizardInner /></Suspense>;
}
