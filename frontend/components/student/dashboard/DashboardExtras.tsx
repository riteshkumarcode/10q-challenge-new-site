'use client';

// Dashboard sections fed by their own student APIs: My Test Series / Explore More Test Series
// and My Mentorship. Each renders nothing (or a calm empty state) when there is no real data.
import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, CalendarDays, ClipboardList, ExternalLink, Users, Video } from 'lucide-react';
import { apiClient } from '@/lib/apiClient';

type Series = { id: number; title: string; examTag: string | null; group: string; access: { canStart: boolean; purchasable: boolean }; price: number | null; testCount: number | null; completedTests: number; progressPct: number | null; thumbnailUrl: string | null; courseTitle: string | null };

export function TestSeriesSections() {
  const [series, setSeries] = useState<Series[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    (async () => {
      try {
        const res = await apiClient('/api/student/test-series');
        const j = await res.json();
        if (!res.ok || !j.success) throw new Error();
        setSeries(j.data.series || []);
      } catch {
        setFailed(true);
      }
    })();
  }, []);
  if (failed) return null;
  if (!series) return <div className="h-40 animate-pulse rounded-3xl bg-white" aria-hidden />;
  const mine = series.filter((s) => s.access.canStart && s.group !== 'PREVIEW');
  const mineIds = new Set(mine.map((s) => s.id));
  const explore = series.filter((s) => !mineIds.has(s.id) && s.group === 'AVAILABLE').slice(0, 3);
  return (
    <>
      <section aria-labelledby="my-ts" className="rounded-3xl border border-[#E7E3F5] bg-white p-5 shadow-xs sm:p-6">
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 id="my-ts" className="flex items-center gap-2 text-lg font-extrabold text-[#17152A]"><ClipboardList className="h-5 w-5 text-[#5034EB]" />My Test Series</h2>
          <Link href="/student/test-series" className="text-xs font-bold text-[#5034EB] hover:underline">Open all</Link>
        </div>
        {mine.length === 0 ? (
          <p className="text-sm text-[#6E6990]">No test series yet. Series included with your courses, free series and series you buy appear here.</p>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {mine.map((s) => (
              <li key={s.id} className="flex flex-col rounded-2xl border border-[#E7E3F5] p-4">
                <p className="text-[11px] font-black uppercase tracking-wide text-[#5034EB]">{s.examTag || 'Test Series'}</p>
                <p className="mt-1 line-clamp-2 text-sm font-extrabold text-[#17152A]">{s.title}</p>
                {s.testCount ? (
                  <>
                    <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-[#F0EDFA]" role="progressbar" aria-valuenow={s.progressPct || 0} aria-valuemin={0} aria-valuemax={100} aria-label={`${s.title} progress`}><div className="h-full rounded-full bg-[#5034EB]" style={{ width: `${s.progressPct || 0}%` }} /></div>
                    <p className="mt-1 text-xs text-[#6E6990]">{s.completedTests} of {s.testCount} tests completed</p>
                  </>
                ) : null}
                <Link href="/student/test-series" className="mt-auto pt-3 text-xs font-bold text-[#5034EB] hover:underline">Open series <ArrowRight className="inline h-3.5 w-3.5" /></Link>
              </li>
            ))}
          </ul>
        )}
      </section>
      {explore.length > 0 && (
        <section aria-labelledby="explore-ts" className="rounded-3xl border border-[#E7E3F5] bg-white p-5 shadow-xs sm:p-6">
          <div className="mb-4 flex items-center justify-between gap-3">
            <h2 id="explore-ts" className="text-lg font-extrabold text-[#17152A]">Explore More Test Series</h2>
            <Link href="/test-series" className="text-xs font-bold text-[#5034EB] hover:underline">Browse catalogue</Link>
          </div>
          <ul className="grid gap-3 sm:grid-cols-3">
            {explore.map((s) => (
              <li key={s.id} className="rounded-2xl bg-[#F8F6FF] p-4">
                <p className="text-[11px] font-black uppercase tracking-wide text-[#5034EB]">{s.examTag || 'Test Series'}</p>
                <p className="mt-1 line-clamp-2 text-sm font-extrabold text-[#17152A]">{s.title}</p>
                <p className="mt-2 text-xs text-[#6E6990]">{s.courseTitle ? `Included with ${s.courseTitle}` : s.access.purchasable && s.price ? `₹${Number(s.price).toLocaleString('en-IN')}` : 'Details on the series page'}</p>
                <Link href="/test-series" className="mt-2 inline-block text-xs font-bold text-[#5034EB] hover:underline">View</Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

type Program = { id: number; slug: string; name: string; thumbnail: string; mentor: { name: string; title: string; photo: string }; format: string; duration: string; scheduleText: string; status: string; nextSession: { id: string; title: string; startsAt: string; durationMinutes: number | null; meetingUrl: string | null } | null; resources: Array<{ id: string; title: string; url: string }>; progress: { completed: number; total: number } };

export function MentorshipSection() {
  const [programs, setPrograms] = useState<Program[] | null>(null);
  useEffect(() => {
    (async () => {
      try {
        const res = await apiClient('/api/student/mentorship');
        const j = await res.json();
        setPrograms(res.ok && j.success ? j.programs : []);
      } catch {
        setPrograms([]);
      }
    })();
  }, []);
  if (!programs || programs.length === 0) return null;
  return (
    <section id="mentorship" aria-labelledby="my-mentorship" className="scroll-mt-24 rounded-3xl border border-[#E7E3F5] bg-white p-5 shadow-xs sm:p-6">
      <h2 id="my-mentorship" className="mb-4 flex items-center gap-2 text-lg font-extrabold text-[#17152A]"><Users className="h-5 w-5 text-[#5034EB]" />My Mentorship</h2>
      <div className="space-y-4">
        {programs.map((p) => {
          const pct = p.progress.total ? Math.round((p.progress.completed / p.progress.total) * 100) : 0;
          return (
            <article key={p.id} className="grid gap-4 rounded-2xl border border-[#E7E3F5] p-4 md:grid-cols-[1fr_280px]">
              <div className="min-w-0 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`rounded-full px-2 py-0.5 text-[10px] font-black ${p.status === 'ACTIVE' ? 'bg-emerald-100 text-emerald-800' : p.status === 'COMPLETED' ? 'bg-slate-200 text-slate-700' : 'bg-amber-100 text-amber-800'}`}>{p.status === 'ACTIVE' ? 'Active' : p.status === 'COMPLETED' ? 'Completed' : 'Starting soon'}</span>
                  <span className="text-xs text-[#6E6990]">{p.format}{p.duration ? ` · ${p.duration}` : ''}</span>
                </div>
                <p className="text-base font-extrabold text-[#17152A]">{p.name}</p>
                {p.mentor.name && <p className="text-sm text-[#6E6990]">Mentor: <span className="font-bold text-[#17152A]">{p.mentor.name}</span>{p.mentor.title ? `, ${p.mentor.title}` : ''}</p>}
                {p.scheduleText && <p className="text-xs text-[#6E6990]"><CalendarDays className="mr-1 inline h-3.5 w-3.5" />{p.scheduleText}</p>}
                {p.progress.total > 0 && (
                  <div>
                    <div className="h-1.5 overflow-hidden rounded-full bg-[#F0EDFA]" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={`${p.name} sessions completed`}><div className="h-full rounded-full bg-[#5034EB]" style={{ width: `${pct}%` }} /></div>
                    <p className="mt-1 text-xs text-[#6E6990]">{p.progress.completed} of {p.progress.total} sessions completed</p>
                  </div>
                )}
                {p.resources.length > 0 && (
                  <ul className="flex flex-wrap gap-2 pt-1">
                    {p.resources.map((r) => <li key={r.id}><a href={r.url} target={r.url.startsWith('http') ? '_blank' : undefined} rel="noopener noreferrer" className="inline-flex items-center gap-1 rounded-lg bg-[#F8F6FF] px-2.5 py-1 text-xs font-bold text-[#5034EB] hover:underline">{r.title}<ExternalLink className="h-3 w-3" /></a></li>)}
                  </ul>
                )}
              </div>
              <div className="rounded-xl bg-[#F8F6FF] p-4">
                <p className="text-[11px] font-black uppercase tracking-wide text-[#6E6990]">Next session</p>
                {p.nextSession ? (
                  <>
                    <p className="mt-1 text-sm font-extrabold text-[#17152A]">{p.nextSession.title}</p>
                    <p className="text-xs text-[#6E6990]">{new Date(p.nextSession.startsAt).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}{p.nextSession.durationMinutes ? ` · ${p.nextSession.durationMinutes} min` : ''}</p>
                    {p.nextSession.meetingUrl ? (
                      <a href={p.nextSession.meetingUrl} target="_blank" rel="noopener noreferrer" className="mt-3 inline-flex items-center gap-1.5 rounded-xl bg-[#5034EB] px-4 py-2 text-xs font-bold text-white hover:bg-[#432bc4]"><Video className="h-4 w-4" />Join session</a>
                    ) : <p className="mt-2 text-[11px] text-[#6E6990]">The join link appears here 30 minutes before the session.</p>}
                  </>
                ) : <p className="mt-1 text-sm text-[#6E6990]">No upcoming session scheduled.</p>}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------
// Achievements: derived deterministically from the student's persisted dashboard data. Nothing is
// stored or awarded here, so an achievement can never be granted twice or invented; it is simply
// shown as earned once the underlying real activity exists.
// ---------------------------------------------------------------------------------------------
export interface AchievementInput {
  lessonsCompleted: number;
  completedTests: number;
  longestStreakDays: number;
  bestTestPercentage: number | null;
  resolvedDoubts: number;
  completedCourses: number;
}

export interface Achievement { id: string; title: string; detail: string; earned: boolean; progress: string }

export function deriveAchievements(i: AchievementInput): Achievement[] {
  const step = (have: number, need: number) => `${Math.min(have, need)}/${need}`;
  return [
    { id: 'first-lesson', title: 'First lesson', detail: 'Complete your first lesson', earned: i.lessonsCompleted >= 1, progress: step(i.lessonsCompleted, 1) },
    { id: 'ten-lessons', title: '10 lessons', detail: 'Complete 10 lessons', earned: i.lessonsCompleted >= 10, progress: step(i.lessonsCompleted, 10) },
    { id: 'first-test', title: 'First test', detail: 'Submit your first test', earned: i.completedTests >= 1, progress: step(i.completedTests, 1) },
    { id: 'five-tests', title: '5 tests', detail: 'Submit 5 tests', earned: i.completedTests >= 5, progress: step(i.completedTests, 5) },
    { id: 'streak-3', title: '3-day streak', detail: 'Study 3 days in a row', earned: i.longestStreakDays >= 3, progress: step(i.longestStreakDays, 3) },
    { id: 'streak-7', title: '7-day streak', detail: 'Study 7 days in a row', earned: i.longestStreakDays >= 7, progress: step(i.longestStreakDays, 7) },
    { id: 'score-80', title: '80% in a test', detail: 'Score 80% or more in a test', earned: (i.bestTestPercentage ?? 0) >= 80, progress: i.bestTestPercentage == null ? 'No test yet' : `Best ${Math.round(i.bestTestPercentage)}%` },
    { id: 'doubt-resolved', title: 'Doubt answered', detail: 'Get a doubt answered by faculty', earned: i.resolvedDoubts >= 1, progress: step(i.resolvedDoubts, 1) },
    { id: 'course-complete', title: 'Course completed', detail: 'Finish every lesson in a course', earned: i.completedCourses >= 1, progress: step(i.completedCourses, 1) },
  ];
}

export function AchievementsSection({ input }: { input: AchievementInput }) {
  const list = deriveAchievements(input);
  const earned = list.filter((a) => a.earned).length;
  return (
    <section aria-labelledby="achievements-h" className="bg-white p-6 rounded-3xl border border-[#E7E3F5] shadow-xs space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h3 id="achievements-h" className="font-extrabold text-lg text-[#17152A]">Achievements</h3>
        <span className="text-xs font-bold text-[#6E6990]">{earned} of {list.length} earned</span>
      </div>
      <ul className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {list.map((a) => (
          <li key={a.id} className={`flex items-start gap-3 p-3 rounded-2xl border ${a.earned ? 'bg-[#FFF8DB] border-[#F5D96B]' : 'bg-[#FAFAFD] border-[#F1EFFB]'}`}>
            <span aria-hidden className={`w-8 h-8 rounded-xl flex items-center justify-center text-sm font-black shrink-0 ${a.earned ? 'bg-[#FFD21F] text-[#17152A]' : 'bg-[#EEEAFB] text-[#9C97B8]'}`}>{a.earned ? '★' : '☆'}</span>
            <div className="min-w-0">
              <p className="font-bold text-xs text-[#17152A]">{a.title}{a.earned && <span className="sr-only"> (earned)</span>}</p>
              <p className="text-[11px] text-[#6E6990]">{a.detail}</p>
              {!a.earned && <p className="text-[10px] font-bold text-[#5034EB] mt-0.5">{a.progress}</p>}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
