'use client';
// ==============================================================================
// 10Q CHALLENGE — CBT interface for Test Series engine v2 (sections, section timers and locks,
// bonus questions, multiple-correct and numerical answers, 5-state palette).
// The browser never decides anything authoritative: every save / navigation / unlock / submit goes
// to the server, which returns the new state (timers, locks). Answer keys never reach this page.
// ==============================================================================
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Clock, Lock, Flag, ChevronLeft, ChevronRight, Eraser, Send, Unlock, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { MathText } from '@/components/student/MathText';
import { apiClient } from '@/lib/apiClient';

type Resp = { selectedOption?: string | null; selectedOptions?: string[] | null; numericalValue?: string | null; isMarkedForReview?: boolean };
type Q = { id: number; questionNumber: number; sectionKey: string; isBonus: boolean; questionType: 'objective' | 'multiple' | 'numerical'; subjectName?: string; questionContent: string; optionA?: string; optionB?: string; optionC?: string; optionD?: string };
type Sec = { key: string; name: string; isBonus: boolean; questionIds: number[]; status: string; viewable: boolean; answerable: boolean; remainingSeconds: number | null; durationMinutes: number | null; locked: boolean };
type State = { currentSectionKey: string | null; navigation: any; sections: Sec[]; remainingSeconds: number; serverTime: string; bonus: any; submission: { allowEarlySubmit: boolean; minMinutesBeforeSubmit: number; canSubmitNow: boolean } };

const OPTS = ['A', 'B', 'C', 'D'] as const;
const fmt = (s: number) => { const v = Math.max(0, Math.floor(s)); const h = Math.floor(v / 3600), m = Math.floor((v % 3600) / 60), x = v % 60; return `${h ? `${h}:` : ''}${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}`; };
const answered = (q: Q, r?: Resp | null) => !!r && (q.questionType === 'numerical' ? String(r.numericalValue ?? '').trim() !== '' : q.questionType === 'multiple' ? (r.selectedOptions || []).length > 0 : !!r.selectedOption);
const same = (a?: Resp | null, b?: Resp | null) => JSON.stringify([a?.selectedOption ?? null, [...(a?.selectedOptions || [])].sort(), String(a?.numericalValue ?? '')]) === JSON.stringify([b?.selectedOption ?? null, [...(b?.selectedOptions || [])].sort(), String(b?.numericalValue ?? '')]);

export function CbtV2({ attemptId }: { attemptId: string }) {
  const router = useRouter();
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [state, setState] = useState<State | null>(null);
  const stateAt = useRef(Date.now());
  const [now, setNow] = useState(Date.now());
  const [saved, setSaved] = useState<Record<string, Resp>>({});
  const [draft, setDraft] = useState<Resp>({});
  const [visited, setVisited] = useState<Set<number>>(new Set());
  const [idx, setIdx] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'error' | 'info'; text: string } | null>(null);
  const [block, setBlock] = useState<{ code: string; message: string } | null>(null);
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const submittedRef = useRef(false);

  // One exam session per tab (same mechanism as the previous engine's page).
  const sid = useMemo(() => {
    if (typeof window === 'undefined') return '';
    const key = `10q_exam_session_${attemptId}`;
    let v = window.sessionStorage.getItem(key);
    if (!v) { v = crypto.randomUUID(); window.sessionStorage.setItem(key, v); }
    return v;
  }, [attemptId]);
  const headers = useCallback(() => ({ 'Content-Type': 'application/json', 'x-exam-session': sid }), [sid]);
  const applyState = (s: State | null | undefined) => { if (s) { setState(s); stateAt.current = Date.now(); } };

  const post = useCallback(async (path: string, body: any) => {
    const r = await apiClient(`/api/student/tests/attempts/${encodeURIComponent(attemptId)}/${path}`, { method: 'POST', headers: headers(), body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (j?.state) applyState(j.state);
    if (r.status === 409 && /^SESSION_/.test(j?.code || '')) setBlock({ code: j.code, message: j.error });
    if (r.status === 410 || j?.code === 'EXPIRED') { router.replace(`/student/tests/results/${attemptId}`); }
    return { ok: r.ok && j?.success, status: r.status, body: j };
  }, [attemptId, headers, router]);

  // Load (also the refresh-recovery path: everything comes back from the server).
  useEffect(() => {
    (async () => {
      const r = await fetch(`/api/student/tests/attempts/${encodeURIComponent(attemptId)}/questions`, { cache: 'no-store' });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.success) {
        if (j?.destination) { router.replace(j.destination); return; }
        if (/completed|submitted/i.test(j?.error || '')) { router.replace(`/student/tests/results/${attemptId}`); return; }
        setErr(j?.error || 'This test could not be loaded.'); return;
      }
      setData(j); applyState(j.state);
      const sv: Record<string, Resp> = {};
      for (const [k, v] of Object.entries<any>(j.savedResponses || {})) sv[k] = { selectedOption: v.selectedOption ?? null, selectedOptions: v.selectedOptions ?? null, numericalValue: v.numericalValue ?? null, isMarkedForReview: !!v.isMarkedForReview };
      setSaved(sv);
      setVisited(new Set((j.visitedQuestionIds || []).map(Number)));
      const last = Number(window.localStorage.getItem(`10q_cbt_pos_${attemptId}`));
      const qs: Q[] = j.questions;
      const pos = qs.findIndex((q) => q.id === last);
      const firstOpen = qs.findIndex((q) => j.state.sections.find((s: Sec) => s.key === q.sectionKey)?.viewable);
      setIdx(pos >= 0 && j.state.sections.find((s: Sec) => s.key === qs[pos].sectionKey)?.viewable ? pos : Math.max(0, firstOpen));
    })();
  }, [attemptId, router]);

  // 1-second display clock; the deadline itself is the server's.
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const elapsed = (now - stateAt.current) / 1000;
  const remaining = state ? state.remainingSeconds - elapsed : 0;

  const questions: Q[] = data?.questions || [];
  const q = questions[idx];
  const sec = state?.sections.find((s) => s.key === q?.sectionKey);
  const secRemaining = sec?.remainingSeconds != null ? sec.remainingSeconds - elapsed : null;

  useEffect(() => { if (q) setDraft(saved[String(q.id)] ? { ...saved[String(q.id)] } : {}); }, [q?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Server-side navigation record (visited + time per question).
  useEffect(() => {
    if (!q || !state) return;
    window.localStorage.setItem(`10q_cbt_pos_${attemptId}`, String(q.id));
    setVisited((v) => (v.has(q.id) ? v : new Set(v).add(q.id)));
    post('action', { action: 'navigate', questionId: q.id });
  }, [q?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Heartbeat: single exam session. seq must increase per session, also across page refreshes,
  // so it is derived from the clock (never below the previous value).
  const seqRef = useRef(0);
  const nextSeq = () => (seqRef.current = Math.max(Date.now(), seqRef.current + 1));
  const beat = useCallback(async (takeover = false) => {
    if (submittedRef.current) return;
    try {
      const r = await apiClient(`/api/student/tests/attempts/${encodeURIComponent(attemptId)}/heartbeat`, { method: 'POST', headers: headers(), body: JSON.stringify({ sessionId: sid, seq: nextSeq(), takeover, position: q ? { questionId: q.id } : null }) });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.success) { if (takeover) setBlock(null); return; }
      if (r.status === 409 && /^SESSION_/.test(j.code || '')) setBlock({ code: j.code, message: j.error });
    } catch { /* offline: retried on the next beat */ }
  }, [attemptId, headers, sid, q]);
  useEffect(() => {
    if (!data) return;
    beat();
    const t = setInterval(() => beat(), 15000);
    const vis = () => { if (document.visibilityState === 'visible') beat(); };
    window.addEventListener('online', vis as any); document.addEventListener('visibilitychange', vis);
    return () => { clearInterval(t); window.removeEventListener('online', vis as any); document.removeEventListener('visibilitychange', vis); };
  }, [data, beat]);

  const submit = useCallback(async (reason: 'MANUAL' | 'TIMEOUT') => {
    if (submittedRef.current) return;
    submittedRef.current = true; setSubmitting(true);
    const r = await post('submit', { submissionReason: reason });
    if (r.ok || r.status === 409 || r.status === 410) { router.replace(`/student/tests/results/${attemptId}`); return; }
    submittedRef.current = false; setSubmitting(false); setConfirmSubmit(false);
    setNotice({ kind: 'error', text: r.body?.error || 'Submission failed. Please try again.' });
  }, [post, router, attemptId]);

  // Overall time-out: the server finalises on its own too; this just moves the student on.
  useEffect(() => { if (state && remaining <= 0 && !submittedRef.current) submit('TIMEOUT'); }, [remaining <= 0]); // eslint-disable-line react-hooks/exhaustive-deps
  // Section time-out (sequential): ask the server for the new state (it advances the section).
  useEffect(() => { if (q && secRemaining !== null && secRemaining <= 0 && sec?.status === 'CURRENT') post('action', { action: 'navigate', questionId: q.id }); }, [secRemaining !== null && secRemaining <= 0]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async (marked: boolean, resp: Resp = draft) => {
    if (!q) return false;
    setBusy(true); setNotice(null);
    const body = { questionId: q.id, questionType: q.questionType, selectedOption: q.questionType === 'objective' ? resp.selectedOption ?? null : null, selectedOptions: q.questionType === 'multiple' ? resp.selectedOptions || [] : undefined, numericalValue: q.questionType === 'numerical' ? (String(resp.numericalValue ?? '').trim() || null) : null, isMarkedForReview: marked };
    const r = await post('answers', body);
    setBusy(false);
    if (!r.ok) { if (!/^SESSION_/.test(r.body?.code || '')) setNotice({ kind: 'error', text: r.body?.error || 'Your answer was not saved. Check your connection and try again.' }); return false; }
    setSaved((s) => ({ ...s, [String(q.id)]: { ...body, selectedOptions: body.selectedOptions ?? null } }));
    return true;
  };
  const canView = (s?: Sec) => !!s && s.viewable;
  const go = async (to: number) => {
    const t = questions[to];
    if (!t) return;
    const ts = state?.sections.find((s) => s.key === t.sectionKey);
    if (!canView(ts)) { setNotice({ kind: 'info', text: ts?.isBonus ? 'Bonus questions are locked.' : 'That section is not open.' }); return; }
    // Keep a changed answer instead of silently discarding it.
    if (q && sec?.answerable && !same(draft, saved[String(q.id)]) && (answered(q, draft) || answered(q, saved[String(q.id)]))) {
      const ok = await save(!!saved[String(q.id)]?.isMarkedForReview);
      if (!ok) return;
    }
    setIdx(to);
  };
  const nextIdx = () => { for (let i = idx + 1; i < questions.length; i++) if (canView(state?.sections.find((s) => s.key === questions[i].sectionKey))) return i; return -1; };
  const saveNext = async (marked: boolean) => { if (await save(marked)) { const n = nextIdx(); if (n >= 0) setIdx(n); } };
  const clear = async () => { setDraft({}); if (q && answered(q, saved[String(q.id)])) await save(false, {}); };
  const finishSection = async () => {
    if (!sec) return;
    if (!window.confirm(`Finish "${sec.name}"? You cannot return to it${state?.navigation?.allowReturnToCompletedSections ? ' after its time ends' : ''}.`)) return;
    const r = await post('action', { action: 'finish-section', sectionKey: sec.key });
    if (!r.ok) { setNotice({ kind: 'error', text: r.body?.error || 'Could not finish the section.' }); return; }
    const nk = r.body?.next; const ni = questions.findIndex((x) => x.sectionKey === nk);
    if (ni >= 0) setIdx(ni);
  };
  const unlockBonus = async () => {
    const b = state!.bonus;
    if (!window.confirm(`Unlock the ${state!.sections.find((s) => s.isBonus)?.questionIds.length || ''} bonus questions?${b.locksMainAnswers ? ' Your main answers will be locked and cannot be changed afterwards.' : ''}`)) return;
    const r = await post('action', { action: 'unlock-bonus' });
    if (!r.ok) { setNotice({ kind: 'error', text: r.body?.error || 'Bonus questions could not be unlocked.' }); return; }
    const bi = questions.findIndex((x) => x.isBonus); if (bi >= 0) setIdx(bi);
  };

  if (err) return <div className="mx-auto max-w-lg p-8 text-center"><AlertTriangle className="mx-auto h-8 w-8 text-amber-500" /><p className="mt-3 font-semibold text-slate-800">{err}</p><button className="mt-4 rounded-lg bg-slate-900 px-4 py-2 text-sm font-bold text-white" onClick={() => router.push('/student/tests')}>Back to tests</button></div>;
  if (!data || !state || !q) return <div className="p-10 text-center text-sm text-slate-500" role="status">Loading your test…</div>;

  const status = (x: Q) => {
    const r = saved[String(x.id)]; const a = answered(x, r);
    if (r?.isMarkedForReview) return a ? 'ANSWERED_MARKED' : 'MARKED';
    if (a) return 'ANSWERED';
    return visited.has(x.id) ? 'NOT_ANSWERED' : 'NOT_VISITED';
  };
  const PAL: Record<string, { cls: string; label: string }> = {
    NOT_VISITED: { cls: 'bg-white text-slate-700 border-slate-300', label: 'Not visited' },
    NOT_ANSWERED: { cls: 'bg-red-500 text-white border-red-600', label: 'Not answered' },
    ANSWERED: { cls: 'bg-emerald-600 text-white border-emerald-700', label: 'Answered' },
    MARKED: { cls: 'bg-violet-600 text-white border-violet-700', label: 'Marked for review' },
    ANSWERED_MARKED: { cls: 'bg-violet-600 text-white border-violet-700 ring-2 ring-emerald-400', label: 'Answered & marked (evaluated)' },
  };
  const secQs = questions.filter((x) => x.sectionKey === q.sectionKey);
  const counts = (list: Q[]) => list.reduce((m: Record<string, number>, x) => { const s = status(x); m[s] = (m[s] || 0) + 1; return m; }, {});
  const c = counts(questions.filter((x) => !x.isBonus));
  const ro = !sec?.answerable;
  const seqMode = state.navigation?.mode === 'SEQUENTIAL';
  const low = remaining < 300;

  return (
    <div className="flex min-h-screen flex-col bg-slate-100 text-slate-900">
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-3 py-2">
          <div className="min-w-0"><h1 className="truncate text-sm font-black sm:text-base">{data.paperTitle}</h1><p className="text-[11px] text-slate-500">{data.studentName}</p></div>
          <div className="flex items-center gap-2">
            {secRemaining !== null && sec && !sec.isBonus && <div className="rounded-lg bg-slate-100 px-2.5 py-1.5 text-xs font-bold" aria-label="Section time left">Section {fmt(secRemaining)}</div>}
            {sec?.isBonus && secRemaining !== null && <div className="rounded-lg bg-amber-100 px-2.5 py-1.5 text-xs font-bold text-amber-900">Bonus {fmt(secRemaining)}</div>}
            <div role="timer" aria-live={low ? 'polite' : 'off'} className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-mono text-sm font-black ${low ? 'bg-red-600 text-white' : 'bg-slate-900 text-white'}`}><Clock className="h-4 w-4" aria-hidden="true" />{fmt(remaining)}</div>
          </div>
        </div>
        <nav aria-label="Sections" className="mx-auto flex max-w-7xl gap-1 overflow-x-auto px-3 pb-2">
          {state.sections.map((s) => {
            const first = questions.findIndex((x) => x.sectionKey === s.key);
            return (
              <button key={s.key} type="button" disabled={!s.viewable || first < 0} onClick={() => go(first)} aria-current={s.key === q.sectionKey ? 'true' : undefined}
                className={`flex shrink-0 items-center gap-1 rounded-lg border px-3 py-1.5 text-xs font-bold ${s.key === q.sectionKey ? 'border-[#1455C0] bg-[#1455C0] text-white' : 'border-slate-200 bg-white text-slate-700'} disabled:cursor-not-allowed disabled:opacity-50`}>
                {!s.viewable && <Lock className="h-3 w-3" aria-hidden="true" />}{s.name}{s.status === 'COMPLETED' && <CheckCircle2 className="h-3 w-3" aria-hidden="true" />}
                <span className="sr-only">{s.viewable ? '' : ' (locked)'}</span>
              </button>
            );
          })}
        </nav>
      </header>

      {block && (
        <div role="alertdialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="max-w-md rounded-2xl bg-white p-6 text-center shadow-xl"><AlertTriangle className="mx-auto h-8 w-8 text-amber-500" /><p className="mt-3 text-sm font-semibold">{block.message}</p>
            <div className="mt-4 flex justify-center gap-2"><button className="rounded-lg border px-4 py-2 text-sm font-bold" onClick={() => router.push('/student/tests')}>Leave</button><button className="rounded-lg bg-[#1455C0] px-4 py-2 text-sm font-bold text-white" onClick={() => beat(true)}>Continue here</button></div>
          </div>
        </div>
      )}

      <main className="mx-auto grid w-full max-w-7xl flex-1 grid-cols-1 gap-3 p-3 lg:grid-cols-[1fr_300px]">
        <section className="flex flex-col rounded-2xl border border-slate-200 bg-white" aria-labelledby="qhead">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-2.5">
            <h2 id="qhead" className="text-sm font-black">Question {q.questionNumber}{q.isBonus ? ' · Bonus' : ''} <span className="font-semibold text-slate-500">· {sec?.name}</span></h2>
            <span className="text-[11px] font-bold uppercase text-slate-500">{q.questionType === 'multiple' ? 'One or more correct' : q.questionType === 'numerical' ? 'Numerical answer' : 'Single correct'}</span>
          </div>
          {ro && <div className="mx-4 mt-3 flex items-center gap-2 rounded-lg bg-slate-100 px-3 py-2 text-xs text-slate-700"><Lock className="h-3.5 w-3.5" aria-hidden="true" />{state.bonus.unlocked && state.bonus.locksMainAnswers && !q.isBonus ? 'Main answers are locked after unlocking the bonus questions.' : sec?.status === 'COMPLETED' ? 'This section is finished. Answers can no longer be changed.' : 'Answers in this section cannot be changed now.'}</div>}
          <div className="flex-1 space-y-4 px-4 py-4">
            <div className="prose prose-sm max-w-none text-slate-900"><MathText content={q.questionContent} /></div>
            {q.questionType === 'numerical' ? (
              <label className="block max-w-xs"><span className="text-xs font-bold text-slate-600">Your answer</span>
                <input inputMode="decimal" autoComplete="off" disabled={ro} value={draft.numericalValue ?? ''} onChange={(e) => { const v = e.target.value; if (/^[-+]?\d*\.?\d*$/.test(v) && v.length <= 20) setDraft({ ...draft, numericalValue: v }); }}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2.5 font-mono text-lg focus:border-[#1455C0] focus:outline-none focus:ring-2 focus:ring-[#1455C0]/20 disabled:bg-slate-100" placeholder="Type a number" />
              </label>
            ) : (
              <fieldset className="space-y-2" disabled={ro}>
                <legend className="sr-only">Options</legend>
                {OPTS.map((o) => {
                  const text = (q as any)[`option${o}`];
                  if (!text) return null;
                  const multi = q.questionType === 'multiple';
                  const on = multi ? (draft.selectedOptions || []).includes(o) : draft.selectedOption === o;
                  return (
                    <label key={o} className={`flex cursor-pointer items-start gap-3 rounded-xl border px-3 py-2.5 text-sm ${on ? 'border-[#1455C0] bg-blue-50' : 'border-slate-200 hover:bg-slate-50'} ${ro ? 'cursor-not-allowed opacity-80' : ''}`}>
                      <input type={multi ? 'checkbox' : 'radio'} name={`q${q.id}`} className="mt-1 h-4 w-4 accent-[#1455C0]" checked={on}
                        onChange={() => setDraft(multi ? { ...draft, selectedOptions: on ? (draft.selectedOptions || []).filter((x) => x !== o) : [...(draft.selectedOptions || []), o].sort() } : { ...draft, selectedOption: o })} />
                      <span className="font-black text-slate-500">{o}.</span><span className="min-w-0 flex-1"><MathText content={text} inline /></span>
                    </label>
                  );
                })}
              </fieldset>
            )}
            {notice && <div role={notice.kind === 'error' ? 'alert' : 'status'} className={`rounded-lg px-3 py-2 text-xs ${notice.kind === 'error' ? 'bg-red-50 text-red-800' : 'bg-sky-50 text-sky-900'}`}>{notice.text}</div>}
          </div>
          <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 px-4 py-3">
            <button type="button" className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold disabled:opacity-40" disabled={busy || idx === 0} onClick={() => { for (let i = idx - 1; i >= 0; i--) if (canView(state.sections.find((s) => s.key === questions[i].sectionKey))) { go(i); break; } }}><ChevronLeft className="h-4 w-4" aria-hidden="true" />Previous</button>
            <button type="button" className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold disabled:opacity-40" disabled={busy || ro} onClick={clear}><Eraser className="h-4 w-4" aria-hidden="true" />Clear response</button>
            <button type="button" className="inline-flex items-center gap-1 rounded-lg bg-violet-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-40" disabled={busy || ro} onClick={() => saveNext(true)}><Flag className="h-4 w-4" aria-hidden="true" />Mark for review &amp; next</button>
            <button type="button" className="ml-auto inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-black text-white disabled:opacity-40" disabled={busy || ro} onClick={() => saveNext(false)}>Save &amp; next<ChevronRight className="h-4 w-4" aria-hidden="true" /></button>
          </div>
        </section>

        <aside className="space-y-3" aria-label="Question palette">
          <div className="rounded-2xl border border-slate-200 bg-white p-3">
            <div className="mb-2 flex items-center justify-between"><h2 className="text-xs font-black uppercase tracking-wider text-slate-500">{sec?.name}</h2><span className="text-[11px] text-slate-500">{secQs.length} questions</span></div>
            <div className="grid grid-cols-6 gap-1.5 sm:grid-cols-8 lg:grid-cols-5">
              {secQs.map((x) => {
                const i = questions.indexOf(x); const s = status(x);
                return <button key={x.id} type="button" onClick={() => go(i)} aria-label={`Question ${x.questionNumber}: ${PAL[s].label}`} aria-current={i === idx ? 'true' : undefined}
                  className={`h-9 rounded-lg border text-xs font-black ${PAL[s].cls} ${i === idx ? 'outline outline-2 outline-offset-1 outline-[#1455C0]' : ''}`}>{x.questionNumber}</button>;
              })}
            </div>
            <ul className="mt-3 grid grid-cols-1 gap-1 text-[11px] text-slate-700">
              {Object.entries(PAL).map(([k, v]) => <li key={k} className="flex items-center gap-2"><span className={`inline-block h-4 w-4 rounded border ${v.cls}`} aria-hidden="true" />{v.label}<span className="ml-auto font-bold">{c[k] || 0}</span></li>)}
            </ul>
          </div>
          {state.bonus.enabled && (
            <div className="rounded-2xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">
              <p className="font-black">Bonus questions</p>
              {state.bonus.unlocked ? <p className="mt-1">Unlocked.{state.bonus.locksMainAnswers ? ' Main answers are locked.' : ''}</p> : (
                <>
                  <p className="mt-1">{state.bonus.unlockRule === 'ALL_MAIN_ANSWERED' ? `Available after every main question is answered (${state.bonus.answeredMain}/${state.bonus.totalMain}).` : 'Available now.'}{state.bonus.locksMainAnswers ? ' Unlocking locks your main answers.' : ''}</p>
                  <button type="button" disabled={!state.bonus.canUnlock || busy} onClick={unlockBonus} className="mt-2 inline-flex items-center gap-1 rounded-lg bg-amber-500 px-3 py-1.5 font-black text-slate-950 disabled:opacity-40"><Unlock className="h-3.5 w-3.5" aria-hidden="true" />Unlock bonus</button>
                </>
              )}
            </div>
          )}
          {seqMode && sec?.status === 'CURRENT' && state.navigation.allowEarlySectionSubmit && <button type="button" onClick={finishSection} className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-xs font-black">Finish this section</button>}
          <button type="button" disabled={submitting || !state.submission.canSubmitNow} onClick={() => setConfirmSubmit(true)} className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-3 py-3 text-sm font-black text-white disabled:opacity-40"><Send className="h-4 w-4" aria-hidden="true" />Submit test</button>
          {!state.submission.canSubmitNow && <p className="text-center text-[11px] text-slate-500">{state.submission.allowEarlySubmit ? `Submitting opens after ${state.submission.minMinutesBeforeSubmit} minutes.` : 'This test submits automatically when time ends.'}</p>}
        </aside>
      </main>

      {confirmSubmit && (
        <div role="dialog" aria-modal="true" aria-labelledby="sub-title" className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <h2 id="sub-title" className="text-lg font-black">Submit the test?</h2>
            <ul className="mt-3 space-y-1 text-sm">
              {state.sections.map((s) => { const list = questions.filter((x) => x.sectionKey === s.key); const k = counts(list); return <li key={s.key} className="flex justify-between"><span>{s.name}{!s.viewable ? ' (locked)' : ''}</span><span className="font-semibold">{(k.ANSWERED || 0) + (k.ANSWERED_MARKED || 0)} / {list.length} answered</span></li>; })}
            </ul>
            <p className="mt-3 text-xs text-slate-600">Answered questions marked for review are evaluated. You cannot change answers after submitting.</p>
            <div className="mt-5 flex justify-end gap-2"><button type="button" className="rounded-lg border px-4 py-2 text-sm font-bold" onClick={() => setConfirmSubmit(false)} disabled={submitting}>Keep working</button><button type="button" className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-black text-white" disabled={submitting} onClick={() => submit('MANUAL')}>{submitting ? 'Submitting…' : 'Submit now'}</button></div>
          </div>
        </div>
      )}
    </div>
  );
}
