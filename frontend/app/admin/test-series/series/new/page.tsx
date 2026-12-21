'use client';
// New test series wizard: Exam → Selling → Details → Questions (Excel) → Review, then Save Draft or Publish.
// Uses the existing APIs only: series (POST /api/admin/test-series), selling (PUT …/selling), question import
// (POST /api/admin/ts/imports), test publish (POST /api/admin/ts/tests/{id}) and series publish (PUT).
// Exam rules (sections, marks, timing, navigation, bonus) always come from the built-in exam configuration.
import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Check } from 'lucide-react';
import { TsHeader, useLoad, call, card, inp, btnPrimary, btnGhost, Field, Loading, Notice } from '@/components/admin/ts/kit';
import { ConfigBadge, ConfigSummary, ThumbnailInput } from '@/components/admin/ts/category-kit';
import { QuestionImportPanel, TemplateButtons, type Analysis, type PickedFile } from '@/components/admin/ts/question-import';

const STEPS = ['Exam', 'Selling', 'Details', 'Questions', 'Review'];
const LIFECYCLE: Record<string, string> = { PROVISIONAL: 'provisional', PENDING_VERIFICATION: 'pending official verification', VERIFIED: 'verified', RETIRED: 'retired' };

function WizardInner() {
  const sp = useSearchParams();
  const router = useRouter();
  const cats = useLoad<any>('/api/admin/ts/categories');
  const overview = useLoad<any>('/api/admin/ts/overview');
  const [step, setStep] = useState(0);
  const [f, setF] = useState({ category: sp.get('category') || '', patternId: 0, title: '', description: '', thumbnailUrl: '', targetYear: String(new Date().getFullYear() + 1), access: 'PAID', price: '', courseIds: [] as number[] });
  const [imp, setImp] = useState<{ file: PickedFile | null; analysis: Analysis | null }>({ file: null, analysis: null });
  const [testType, setTestType] = useState('FULL_MOCK');
  const [testTitle, setTestTitle] = useState('');
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ text: string; details?: string[]; seriesId?: number; testId?: number | null } | null>(null);

  const categories: any[] = (cats.data?.categories || []).filter((c: any) => c.status === 'Active');
  const cat = categories.find((c) => c.key === f.category);
  const courses: any[] = overview.data?.courses || [];
  useEffect(() => { if (sp.get('category') && cat && step === 0) setStep(1); }, [cat]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (cat?.configuration?.pattern && !f.patternId) setF((x) => ({ ...x, patternId: cat.configuration.pattern.id })); }, [cat]); // eslint-disable-line react-hooks/exhaustive-deps

  const base = cat?.configuration;
  const streams: any[] = base?.pattern ? [base.pattern, ...(base.pattern.alternatives || [])] : [];
  const stream = streams.find((s) => s.id === f.patternId) || base?.pattern || null;
  const cfg = base && stream && base.pattern && stream.id !== base.pattern.id ? { ...base, pattern: { ...base.pattern, ...stream, bonus: { ...base.pattern.bonus, ...stream.bonus }, alternatives: [] } } : base;
  const lifecycle = cfg?.pattern?.lifecycle || null;
  const verified = lifecycle === 'VERIFIED';

  const priceNum = Number(f.price);
  const sellingOk = (f.access === 'PAID' && priceNum > 0) || (f.access === 'COURSE' && f.courseIds.length > 0) || (f.access === 'BOTH' && f.courseIds.length > 0 && priceNum > 0);
  const detailsOk = f.title.trim().length >= 3;
  const a = imp.analysis;
  const fileOk = !imp.file || (!!a && a.errors.length === 0 && a.validRows > 0 && !a.alreadyImported);
  const canNext = [!!cat, sellingOk, detailsOk, fileOk, true][step];
  const canPublish = !!a && fileOk && (testType !== 'FULL_MOCK' || a.fullMockReady) && (verified || ack);

  const run = async (publish: boolean) => {
    if (!cat) return;
    setBusy(publish ? 'Publishing…' : 'Saving…'); setError(null);
    const paid = f.access === 'PAID' || f.access === 'BOTH';
    // 1. series (always created as a draft first)
    const r = await call<any>('POST', '/api/admin/test-series', {
      title: f.title.trim(), description: f.description.trim(), examTag: cat.examTags[0],
      ...(cfg?.pattern ? { patternId: cfg.pattern.id } : {}),
      ...(cat.examId ? { examId: cat.examId } : {}),
      durationMinutes: cfg?.pattern?.durationMinutes || 180, targetYear: Number(f.targetYear) || undefined,
      price: paid ? priceNum : 0, isFree: false, thumbnailUrl: f.thumbnailUrl || undefined,
      status: 'Draft', showOnPublicSite: true,
    });
    if (!r.ok) { setBusy(null); setError({ text: r.error, details: r.details }); return; }
    const id = Number(r.data.id);
    const stop = (text: string, details?: string[], testId?: number | null) => { setBusy(null); setError({ text, details, seriesId: id, testId }); };
    // 2. selling
    if (f.access !== 'PAID') {
      for (const courseId of f.courseIds) {
        const b = await call('PUT', `/api/admin/ts/series/${id}/selling`, { action: 'add-bundle', courseId });
        if (!b.ok) return stop(`The series was created as a draft, but course #${courseId} could not be linked: ${b.error}`);
      }
      if (f.access === 'COURSE') {
        const s = await call('PUT', `/api/admin/ts/series/${id}/selling`, { action: 'independent', enabled: false, salesActive: true, accessDays: null, accessEndsAt: null, salesEndsAt: null });
        if (!s.ok) return stop(`The series was created and linked, but separate sale could not be switched off: ${s.error}`);
      }
    }
    // 3. questions
    let testId: number | null = null;
    if (imp.file && a) {
      const c = await call<any>('POST', '/api/admin/ts/imports', {
        mode: 'commit', seriesId: id, category: cat.key, batchId: a.batchId, fileName: imp.file.fileName, contentBase64: imp.file.contentBase64,
        target: testType === 'BANK' ? 'bank' : 'new-test', testType: testType === 'BANK' ? undefined : testType, testTitle: testTitle.trim() || undefined, durationMinutes: cfg?.pattern?.durationMinutes || 60,
      });
      if (!c.ok) return stop(`The series was created as a draft, but the questions were not imported: ${c.error}`, ((c as any).details || []).map((d: any) => `${d.sheet ? `${d.sheet} ` : ''}row ${d.row}: ${d.message}`));
      testId = c.data.testId;
      if (c.data.note) return stop(c.data.note, undefined, testId);
    }
    if (!publish) { router.push(`/admin/test-series/series/${id}?created=1`); return; }
    // 4. publish the test, then the series (each step refuses if incomplete; nothing is forced)
    if (!testId) return stop('The series was saved as a draft. Publishing needs a test with questions.');
    const pt = await call('POST', `/api/admin/ts/tests/${testId}`, { action: 'publish' });
    if (!pt.ok) return stop(`The series and its draft test were saved, but the test cannot be published yet: ${pt.error}`, pt.details, testId);
    const ps = await call('PUT', `/api/admin/test-series/${id}`, { status: 'Published' });
    if (!ps.ok) return stop(`The test was published, but the series could not be published: ${ps.error}`, ps.details, testId);
    router.push(`/admin/test-series/series/${id}?created=1`);
  };

  const courseNames = f.courseIds.map((cid) => courses.find((c) => Number(c.id) === cid)?.title || `Course #${cid}`).join(', ');
  const accessText = ({ PAID: `Independent — sold separately at ₹${f.price || '—'}`, COURSE: `Included with ${courseNames || 'a course'} (not sold separately)`, BOTH: `Included with ${courseNames || 'a course'} and sold separately at ₹${f.price || '—'}` } as Record<string, string>)[f.access];

  return (
    <div className="space-y-4">
      <TsHeader title="Create test series" subtitle="Five steps. Exam rules come from the built-in exam configuration; you choose how it is sold, name it, and upload its questions from Excel." />
      <ol className="flex flex-wrap gap-2" aria-label="Steps">
        {STEPS.map((s, i) => (
          <li key={s} aria-current={i === step ? 'step' : undefined} className={`flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-bold ${i === step ? 'bg-[#1455C0] text-white' : i < step ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}>
            <span className="flex h-5 w-5 items-center justify-center rounded-full bg-white/20">{i < step ? <Check className="h-3 w-3" aria-hidden="true" /> : i + 1}</span>{s}
          </li>
        ))}
      </ol>
      {cats.error && <Notice kind="error">{cats.error}</Notice>}
      {error && (
        <Notice kind="error">
          <p className="font-semibold">{error.text}</p>
          {error.details && error.details.length > 0 && <ul className="mt-1 max-h-48 list-disc overflow-auto pl-4">{error.details.slice(0, 60).map((d, i) => <li key={i}>{d}</li>)}</ul>}
          <p className="mt-1 flex flex-wrap gap-3">{error.seriesId && <Link className="font-bold underline" href={`/admin/test-series/series/${error.seriesId}`}>Open the draft series</Link>}{error.testId && <Link className="font-bold underline" href={`/admin/test-series/tests/${error.testId}`}>Open the draft test</Link>}</p>
        </Notice>
      )}
      {!cats.data || !overview.data ? <Loading /> : (
        <div className={`${card} space-y-4`}>
          {step === 0 && (
            <fieldset className="space-y-3">
              <legend className="text-sm font-black text-[#172B4D]">Which exam is this test series for?</legend>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                {categories.map((c) => (
                  <label key={c.key} className={`cursor-pointer rounded-xl border-2 p-4 ${f.category === c.key ? 'border-[#1455C0] bg-[#1455C0]/5' : 'border-slate-200 hover:border-slate-300'}`}>
                    <input type="radio" name="category" className="sr-only" checked={f.category === c.key} onChange={() => { setF({ ...f, category: c.key, patternId: c.configuration?.pattern?.id || 0 }); setImp({ file: null, analysis: null }); }} />
                    <div className="flex items-center justify-between gap-2"><span className="text-lg font-black text-[#172B4D]">{c.name}</span><ConfigBadge cfg={c.configuration} /></div>
                    <div className="mt-2"><ConfigSummary cfg={c.configuration} /></div>
                  </label>
                ))}
              </div>
              {streams.length > 1 && (
                <Field label="Stream" hint="Mathematics and Biology are separate configurations; questions of the other stream are refused.">
                  <div className="flex flex-wrap gap-2">
                    {streams.map((s) => (
                      <button key={s.id} type="button" aria-pressed={f.patternId === s.id} onClick={() => { setF({ ...f, patternId: s.id }); setImp({ file: null, analysis: null }); }}
                        className={`rounded-lg border px-3 py-1.5 text-xs font-bold ${f.patternId === s.id ? 'border-[#1455C0] bg-[#1455C0] text-white' : 'border-slate-300 bg-white text-slate-700'}`}>{s.name}</button>
                    ))}
                  </div>
                </Field>
              )}
              {cfg?.pattern && <div className="rounded-lg bg-slate-50 p-3"><ConfigSummary cfg={cfg} detailed /></div>}
              {cfg?.pattern && !verified && <Notice kind="warn">This configuration is {LIFECYCLE[lifecycle] || 'not verified'}. It is used as the current reference and is labelled that way; it is not claimed as officially verified.</Notice>}
            </fieldset>
          )}
          {step === 1 && (
            <fieldset className="space-y-3">
              <legend className="text-sm font-black text-[#172B4D]">How is this test series sold?</legend>
              <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
                {[['PAID', 'Independent', 'Students buy this series on its own.'], ['COURSE', 'Included with course(s)', 'Students enrolled in the chosen course(s) get it. Not sold separately.'], ['BOTH', 'Both', 'Included with course(s) and also sold separately.']].map(([k, t, h]) => (
                  <label key={k} className={`cursor-pointer rounded-xl border-2 p-3 ${f.access === k ? 'border-[#1455C0] bg-[#1455C0]/5' : 'border-slate-200 hover:border-slate-300'}`}>
                    <input type="radio" name="access" className="sr-only" checked={f.access === k} onChange={() => setF({ ...f, access: k })} />
                    <div className="text-sm font-bold text-slate-900">{t}</div><div className="text-xs text-slate-600">{h}</div>
                  </label>
                ))}
              </div>
              {(f.access === 'PAID' || f.access === 'BOTH') && <div className="max-w-xs"><Field label="Price (₹)" htmlFor="w-price"><input id="w-price" type="number" min={1} step="0.01" className={inp} value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} /></Field></div>}
              {(f.access === 'COURSE' || f.access === 'BOTH') && (
                <fieldset className="space-y-1">
                  <legend className="text-[11px] font-bold text-slate-600">Course(s)</legend>
                  <div className="grid max-h-56 grid-cols-1 gap-1 overflow-auto rounded-lg border border-slate-200 p-2 sm:grid-cols-2">
                    {courses.map((c) => (
                      <label key={c.id} className="flex items-center gap-2 rounded px-1.5 py-1 text-sm hover:bg-slate-50">
                        <input type="checkbox" checked={f.courseIds.includes(Number(c.id))} onChange={(e) => setF({ ...f, courseIds: e.target.checked ? [...f.courseIds, Number(c.id)] : f.courseIds.filter((x) => x !== Number(c.id)) })} />{c.title}
                      </label>
                    ))}
                    {courses.length === 0 && <p className="text-xs text-slate-500">No courses exist yet.</p>}
                  </div>
                </fieldset>
              )}
              <p className="text-[11px] text-slate-500">Students only get access after a server-verified payment, a course enrolment or an administrator grant. Existing purchases are never changed here.</p>
            </fieldset>
          )}
          {step === 2 && (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <div className="md:col-span-2"><Field label="Test series name" hint="For example: BITSAT 2027 Full Mock Series" htmlFor="w-title"><input id="w-title" className={inp} value={f.title} maxLength={200} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field></div>
              <div className="md:col-span-2"><Field label="Short description (shown to students)" htmlFor="w-desc"><textarea id="w-desc" className={`${inp} min-h-[90px]`} value={f.description} maxLength={2000} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field></div>
              <Field label="Target exam year" htmlFor="w-year"><input id="w-year" type="number" min={2024} max={2100} className={inp} value={f.targetYear} onChange={(e) => setF({ ...f, targetYear: e.target.value })} /></Field>
              <div><span className="mb-1 block text-[11px] font-bold text-slate-600">Thumbnail (optional)</span><ThumbnailInput value={f.thumbnailUrl} onChange={(u) => setF({ ...f, thumbnailUrl: u })} /></div>
            </div>
          )}
          {step === 3 && cat && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-black text-[#172B4D]">Upload the questions (optional now — you can import later)</h2>
                <TemplateButtons category={cat.key} patternId={cfg?.pattern?.id ?? null} />
              </div>
              <QuestionImportPanel key={`${cat.key}-${f.patternId}-${f.courseIds.join(',')}`} target={{ category: cat.key, patternId: cfg?.pattern?.id ?? null, courseIds: f.courseIds }} onChange={setImp} />
              {a && fileOk && (
                <div className="grid grid-cols-1 gap-2 border-t border-slate-100 pt-3 sm:grid-cols-2">
                  <Field label="Put these questions into" htmlFor="w-ttype">
                    <select id="w-ttype" className={inp} value={testType} onChange={(e) => setTestType(e.target.value)}>
                      {cfg?.pattern && <option value="FULL_MOCK">A full mock test</option>}
                      <option value="SUBJECT">A subject test</option><option value="CHAPTER">A chapter test</option><option value="CUSTOM">A custom / practice test</option><option value="BANK">The question bank only</option>
                    </select>
                  </Field>
                  {testType !== 'BANK' && <Field label="Test name" htmlFor="w-tname"><input id="w-tname" className={inp} value={testTitle} maxLength={200} placeholder={`${f.title || cat.name} — ${testType === 'FULL_MOCK' ? 'Full mock 1' : 'Practice test 1'}`} onChange={(e) => setTestTitle(e.target.value)} /></Field>}
                  {testType === 'FULL_MOCK' && !a.fullMockReady && <div className="sm:col-span-2"><Notice kind="warn">The file does not complete a full mock, so the series can be saved as a draft but not published yet.</Notice></div>}
                  {testType !== 'FULL_MOCK' && testType !== 'BANK' && a.rows.some((r) => r.sectionKey === 'BONUS') && <div className="sm:col-span-2"><Notice kind="error">Bonus questions can only go into a full mock.</Notice></div>}
                </div>
              )}
            </div>
          )}
          {step === 4 && cat && (
            <div className="space-y-3">
              <h2 className="text-sm font-black text-[#172B4D]">Review</h2>
              <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
                <div><dt className="text-[11px] font-bold uppercase text-slate-500">Exam</dt><dd>{cat.name}{cfg?.pattern ? ` · ${cfg.pattern.name}` : ''}</dd></div>
                <div><dt className="text-[11px] font-bold uppercase text-slate-500">Name</dt><dd>{f.title}</dd></div>
                <div><dt className="text-[11px] font-bold uppercase text-slate-500">Selling</dt><dd>{accessText}</dd></div>
                <div><dt className="text-[11px] font-bold uppercase text-slate-500">Questions</dt><dd>{a ? `${a.validRows} from ${imp.file?.fileName} → ${testType === 'BANK' ? 'question bank' : testType === 'FULL_MOCK' ? `full mock${a.fullMockReady ? ' (complete)' : ' (incomplete)'}` : `${testType.toLowerCase()} test`}` : 'None yet (import later)'}</dd></div>
                <div className="sm:col-span-2"><dt className="text-[11px] font-bold uppercase text-slate-500">Exam configuration</dt><dd><ConfigSummary cfg={cfg} /></dd></div>
              </dl>
              {cfg?.pattern && !verified && (
                <label className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                  <input type="checkbox" className="mt-0.5" checked={ack} onChange={(e) => setAck(e.target.checked)} />
                  <span>I understand that {cfg.pattern.name} is {LIFECYCLE[lifecycle] || 'not verified'}. Publishing uses it as the current reference; it is not presented as officially verified.</span>
                </label>
              )}
              {!canPublish && <p className="text-xs text-slate-600">Publish needs {[!a && 'a valid question file', a && testType === 'FULL_MOCK' && !a.fullMockReady && 'a complete full mock', cfg?.pattern && !verified && !ack && 'the acknowledgement above'].filter(Boolean).join(', ') || 'a test with questions'}. Save Draft works at any time.</p>}
            </div>
          )}
          <div className="flex flex-wrap justify-between gap-2 border-t border-slate-100 pt-3">
            {step === 0 ? <Link className={btnGhost} href="/admin/test-series/series">Cancel</Link> : <button type="button" className={btnGhost} disabled={!!busy} onClick={() => setStep(step - 1)}>Back</button>}
            {step < 4 ? <button type="button" className={btnPrimary} disabled={!canNext} onClick={() => setStep(step + 1)}>Next</button> : (
              <div className="flex flex-wrap gap-2">
                <button type="button" className={btnGhost} disabled={!!busy} onClick={() => run(false)}>{busy === 'Saving…' ? busy : 'Save Draft'}</button>
                <button type="button" className={btnPrimary} disabled={!!busy || !canPublish || testType === 'BANK'} onClick={() => run(true)}>{busy === 'Publishing…' ? busy : 'Publish Test Series'}</button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export default function NewSeriesPage() {
  return <Suspense fallback={<Loading />}><WizardInner /></Suspense>;
}
