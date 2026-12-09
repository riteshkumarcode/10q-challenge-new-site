'use client';

// Phase 3.15 — Learning analytics (genuine students only). Data comes from
// /api/admin/analytics/learning (views: overview, courses, students, student) which enforces
// access: REPORTS:read + TEST_ATTEMPTS:read admins (Finance / Content managers refused) and
// FACULTY limited to Super-Admin-assigned courses. This page never computes figures itself.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { GraduationCap, Download, Search, ArrowLeft, Lock } from 'lucide-react';
import { PageHeader } from '@/components/admin/ui/PageHeader';
import { Pagination } from '@/components/admin/ui/Pagination';
import { EmptyState } from '@/components/admin/ui/EmptyState';
import { LoadingSpinner } from '@/components/admin/ui/LoadingSpinner';
import { apiClient } from '@/lib/apiClient';
import { useAuth } from '@/contexts/AuthContext';

type Tab = 'overview' | 'courses' | 'students';
const PAGE_SIZE = 25;
const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const istDaysAgo = (d: number) => new Date(Date.now() + 330 * 60000 - d * 86400000).toISOString().slice(0, 10);
const dash = (v: unknown, suffix = '') => (v === null || v === undefined || v === '' ? '—' : `${typeof v === 'number' ? v.toLocaleString('en-IN') : String(v)}${suffix}`);
const when = (v?: string | null) => (v ? new Date(v).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : '—');

class ApiError extends Error { constructor(msg: string, public status: number) { super(msg); } }

async function getJson(url: string) {
  const res = await apiClient(url);
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.success) throw new ApiError(j.error || 'Could not load learning analytics.', res.status);
  return j.data;
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="p-4 rounded-2xl bg-white border border-slate-200 min-w-0">
      <div className="text-[11px] font-bold text-slate-500 leading-snug">{label}</div>
      <div className="text-xl font-black text-slate-900 mt-1 break-words">{value}</div>
      {hint && <div className="text-[10px] text-slate-400 mt-0.5">{hint}</div>}
    </div>
  );
}

function Table({ head, rows, empty }: { head: string[]; rows: React.ReactNode[][]; empty: string }) {
  if (!rows.length) return <div className="p-6 text-center text-xs text-slate-500">{empty}</div>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <thead><tr className="bg-slate-50 text-slate-500 text-left">{head.map((h) => <th key={h} className="px-3 py-2 font-bold whitespace-nowrap">{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i} className="border-t border-slate-100">{r.map((c, j) => <td key={j} className="px-3 py-2 text-slate-700 align-top">{c}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

const Card = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
    <h2 className="px-4 py-3 text-sm font-black text-slate-800 border-b border-slate-100">{title}</h2>
    {children}
  </section>
);

function Performance({ data }: { data: any }) {
  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <Card title="Subject-wise performance">
        <Table head={['Subject', 'Attempted', 'Correct', 'Accuracy']} empty="No evaluated answers in this range."
          rows={(data.subjectWise || []).map((s: any) => [s.subject, dash(s.attempted), dash(s.correct), dash(s.accuracy, '%')])} />
      </Card>
      <Card title="Chapter-wise performance">
        <Table head={['Chapter', 'Attempted', 'Correct', 'Accuracy']} empty="No evaluated answers in this range."
          rows={(data.chapterWise || []).map((c: any) => [c.chapter, dash(c.attempted), dash(c.correct), dash(c.accuracy, '%')])} />
      </Card>
    </div>
  );
}

function FacultyScopeManager() {
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<number | null>(null);
  const [draft, setDraft] = useState<Record<number, string>>({});
  const load = useCallback(async () => {
    try { setData(await getJson('/api/admin/analytics/faculty-scope')); setError(null); } catch (e: any) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const save = async (facultyUserId: number) => {
    setSaving(facultyUserId); setError(null);
    try {
      const courseIds = (draft[facultyUserId] || '').split(',').map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0);
      const res = await apiClient('/api/admin/analytics/faculty-scope', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ facultyUserId, courseIds }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.success) throw new Error(j.error || 'Could not save.');
      await load();
    } catch (e: any) { setError(e.message); } finally { setSaving(null); }
  };
  if (!data && !error) return null;
  const faculty: any[] = Array.isArray(data) ? data : [];
  return (
    <Card title="Faculty analytics scope (Super Admin)">
      <p className="px-4 pt-3 text-[11px] text-slate-500">Faculty see learning analytics only for the course IDs listed here. An empty list means no access.</p>
      {error && <div role="alert" className="mx-4 mt-2 p-2 rounded-lg bg-rose-50 text-rose-700 text-xs">{error}</div>}
      <Table head={['Faculty', 'Assigned course IDs', '']} empty="No faculty accounts."
        rows={faculty.map((f) => [
          <span key="n">{f.name || `User #${f.facultyUserId}`}<span className="block text-[10px] text-slate-400">{f.email}</span></span>,
          <input key="i" aria-label={`Course IDs for ${f.name || f.facultyUserId}`} className="px-2 py-1 rounded-lg border border-slate-200 w-48"
            value={draft[f.facultyUserId] ?? (f.courseIds || []).join(', ')} onChange={(e) => setDraft({ ...draft, [f.facultyUserId]: e.target.value })} />,
          <button key="b" type="button" disabled={saving === f.facultyUserId} onClick={() => save(f.facultyUserId)} className="px-3 py-1 rounded-lg bg-indigo-600 text-white font-bold disabled:opacity-50">{saving === f.facultyUserId ? 'Saving…' : 'Save'}</button>,
        ])} />
    </Card>
  );
}

export default function AdminLearningAnalyticsPage() {
  const { user } = useAuth() as any;
  const isSuperAdmin = Array.isArray(user?.permissions?.ROLES); // display only; the API is Super-Admin-only
  const [tab, setTab] = useState<Tab>('overview');
  const [from, setFrom] = useState(istDaysAgo(30));
  const [to, setTo] = useState(istToday());
  const [courseId, setCourseId] = useState('');
  const [subjectId, setSubjectId] = useState('');
  const [exam, setExam] = useState('');
  const [q, setQ] = useState('');
  const [qInput, setQInput] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<any>(null);
  const [student, setStudent] = useState<any>(null);
  const [studentId, setStudentId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [courses, setCourses] = useState<Array<{ id: string; title: string; exam: string }>>([]);
  const [subjects, setSubjects] = useState<Array<{ id: number; name: string }>>([]);

  useEffect(() => {
    (async () => {
      try {
        const res = await apiClient('/api/admin/courses');
        const j = await res.json().catch(() => ({}));
        const list = (j.data || j.courses || []) as any[];
        setCourses(list.map((c) => ({ id: String(c.id), title: String(c.title), exam: String(c.exam || c.examTag || '') })));
      } catch { setCourses([]); }
    })();
  }, []);
  const exams = useMemo(() => [...new Set(courses.map((c) => c.exam).filter(Boolean))].sort(), [courses]);

  const query = useCallback((extra: Record<string, string> = {}) => {
    const qs = new URLSearchParams();
    if (from) qs.set('from', from);
    if (to) qs.set('to', to);
    if (courseId) qs.set('courseId', courseId);
    if (subjectId) qs.set('subjectId', subjectId);
    if (exam) qs.set('exam', exam);
    for (const [k, v] of Object.entries(extra)) qs.set(k, v);
    return qs.toString();
  }, [from, to, courseId, subjectId, exam]);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const extra: Record<string, string> = { view: tab };
      if (tab === 'students') { extra.page = String(page); extra.pageSize = String(PAGE_SIZE); if (q) extra.q = q; }
      const d = await getJson(`/api/admin/analytics/learning?${query(extra)}`);
      setData(d);
      if (tab === 'overview' && !subjectId) setSubjects((d.subjectWise || []).map((s: any) => ({ id: s.subjectId, name: s.subject })));
    } catch (e: any) {
      setData(null);
      if (e instanceof ApiError && e.status === 403) setForbidden(true);
      else setError(e.message);
    } finally { setLoading(false); }
  }, [tab, page, q, query, subjectId]);

  useEffect(() => { if (studentId === null) load(); }, [load, studentId]);

  useEffect(() => {
    if (studentId === null) { setStudent(null); return; }
    (async () => {
      setLoading(true); setError(null);
      try { setStudent(await getJson(`/api/admin/analytics/learning?${query({ view: 'student', studentId: String(studentId) })}`)); }
      catch (e: any) { setStudent(null); setError(e.message); }
      finally { setLoading(false); }
    })();
  }, [studentId, query]);

  const downloadCsv = async () => {
    setDownloading(true); setError(null);
    try {
      const extra: Record<string, string> = { view: tab, format: 'csv' };
      if (tab === 'students' && q) extra.q = q;
      const res = await apiClient(`/api/admin/analytics/learning?${query(extra)}`);
      if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error || 'Export failed.'); }
      const blob = await res.blob();
      const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') || '')?.[1] || `learning-${tab}.csv`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e: any) { setError(e.message || 'Export failed.'); } finally { setDownloading(false); }
  };

  const input = 'px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm min-w-0';
  const header = <PageHeader title="Learning Analytics" description="Genuine students only (test identities and staff accounts excluded). Dates are calendar days in India Standard Time." breadcrumbs={[{ label: 'Dashboard', href: '/admin/dashboard' }, { label: 'Learning Analytics' }]} />;

  if (forbidden) {
    return (
      <div className="space-y-5">{header}
        <div className="bg-white rounded-2xl border border-slate-200"><EmptyState icon={Lock} title="Not available for your role" description="Student learning analytics require both report and test-attempt access. Finance and content roles do not include student learning data." /></div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {header}

      {studentId === null && (
        <div role="tablist" aria-label="Analytics view" className="flex flex-wrap gap-2">
          {(['overview', 'courses', 'students'] as Tab[]).map((t) => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => { setTab(t); setPage(1); setData(null); }}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition capitalize ${tab === t ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'}`}>
              {t === 'overview' ? 'Overview' : t === 'courses' ? 'Courses' : 'Students'}
            </button>
          ))}
        </div>
      )}

      <form className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end" onSubmit={(e) => { e.preventDefault(); setPage(1); setQ(qInput.trim()); }}>
        <label className="text-xs font-bold text-slate-600 flex flex-col gap-1">From
          <input type="date" value={from} max={to || undefined} onChange={(e) => { setFrom(e.target.value); setPage(1); }} className={input} />
        </label>
        <label className="text-xs font-bold text-slate-600 flex flex-col gap-1">To
          <input type="date" value={to} min={from || undefined} onChange={(e) => { setTo(e.target.value); setPage(1); }} className={input} />
        </label>
        <label className="text-xs font-bold text-slate-600 flex flex-col gap-1">Course
          <select value={courseId} onChange={(e) => { setCourseId(e.target.value); setPage(1); }} className={input}>
            <option value="">All courses</option>
            {courses.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
          </select>
        </label>
        <label className="text-xs font-bold text-slate-600 flex flex-col gap-1">Subject
          <select value={subjectId} onChange={(e) => { setSubjectId(e.target.value); setPage(1); }} className={input}>
            <option value="">All subjects</option>
            {subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
        <label className="text-xs font-bold text-slate-600 flex flex-col gap-1">Exam
          <select value={exam} onChange={(e) => { setExam(e.target.value); setPage(1); }} className={input}>
            <option value="">All exams</option>
            {exams.map((x) => <option key={x} value={x}>{x}</option>)}
          </select>
        </label>
        {studentId === null && tab !== 'overview' ? (
          <button type="button" onClick={downloadCsv} disabled={downloading || loading || !data} className="px-3 py-2 rounded-xl bg-indigo-600 text-white text-xs font-bold hover:bg-indigo-700 disabled:opacity-50 inline-flex items-center justify-center gap-1.5">
            <Download className="w-4 h-4" aria-hidden="true" /> {downloading ? 'Preparing…' : 'Export CSV'}
          </button>
        ) : <span />}
        {studentId === null && tab === 'students' && (
          <div className="sm:col-span-2 lg:col-span-6 flex gap-2">
            <input type="search" value={qInput} onChange={(e) => setQInput(e.target.value)} placeholder="Search students by name, email or ID" aria-label="Search students" className={`${input} flex-1`} />
            <button type="submit" className="px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5"><Search className="w-4 h-4" aria-hidden="true" /> Search</button>
          </div>
        )}
      </form>

      {error && <div role="alert" className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold">{error}</div>}

      {loading ? (
        <div className="p-12 text-center"><LoadingSpinner size="lg" /></div>
      ) : studentId !== null ? (
        student && (
          <div className="space-y-4">
            <button type="button" onClick={() => setStudentId(null)} className="text-xs font-bold text-indigo-700 inline-flex items-center gap-1"><ArrowLeft className="w-4 h-4" aria-hidden="true" /> Back to students</button>
            <section className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
              <Stat label="Student" value={student.name} hint={student.email || undefined} />
              <Stat label="Average progress" value={dash(student.averageProgressPercent, '%')} />
              <Stat label="Last learning activity" value={when(student.lastLearningActivity)} />
              <Stat label="Videos completed" value={`${dash(student.videosCompleted)} / ${dash(student.videosStarted)}`} hint="completed / started" />
              <Stat label="Tests taken (range)" value={dash(student.testsTaken)} />
              <Stat label="Unresolved doubts" value={dash(student.unresolvedDoubts)} />
            </section>
            <Card title="Course progress">
              <Table head={['Course', 'Enrolled', 'Progress', 'Chapters', 'Last activity']} empty="No courses."
                rows={(student.courseProgress || []).map((c: any) => [c.title || `Course #${c.courseId}`, when(c.enrolledAt), dash(c.progressPercent, '%'), `${dash(c.completedChapters)} / ${dash(c.totalChapters)}`, when(c.lastActivityAt)])} />
            </Card>
            <Card title="Test history (selected range)">
              <Table head={['Paper', 'Exam', 'Started', 'Status', 'Score', 'Accuracy']} empty="No tests in this range."
                rows={(student.testHistory || []).map((t: any) => [t.paperTitle || `Paper #${t.paperId}`, dash(t.examTag), when(t.startedAt), t.status, t.score === null ? '—' : `${t.score} / ${t.maximumMarks}`, dash(t.accuracy, '%')])} />
            </Card>
            <Performance data={student} />
            <Card title="Unresolved doubts">
              <Table head={['Doubt', 'Status', 'Raised']} empty="No unresolved doubts."
                rows={(student.unresolvedDoubtList || []).map((d: any) => [d.title, d.status, when(d.createdAt)])} />
            </Card>
          </div>
        )
      ) : data && tab === 'overview' ? (
        <div className="space-y-4">
          <section aria-label="Summary" className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
            <Stat label="Genuine enrolled students" value={dash(data.totals.genuineEnrolledStudents)} />
            <Stat label="Active students (range)" value={dash(data.totals.activeStudents)} />
            <Stat label="Course completions" value={dash(data.totals.courseCompletions)} hint={`rate ${dash(data.totals.courseCompletionRate, '%')}`} />
            <Stat label="Videos completed" value={`${dash(data.totals.videosCompleted)} / ${dash(data.totals.videosStarted)}`} hint={`rate ${dash(data.totals.videoCompletionRate, '%')}`} />
            <Stat label="Test participants (range)" value={dash(data.totals.testParticipants)} hint={`rate ${dash(data.totals.testParticipationRate, '%')}`} />
            <Stat label="Average test score" value={dash(data.totals.averageTestScorePercent, '%')} hint={`${dash(data.totals.completedTests)} completed tests`} />
            <Stat label="Unresolved doubts" value={dash(data.totals.unresolvedDoubts)} />
            <Stat label="Excluded test identities" value={dash(data.population.excludedTestIdentities)} />
          </section>
          <p className="text-[11px] text-slate-500">{data.note}{data.attemptStore !== 'OK' ? ` Test data unavailable: ${data.attemptStore}.` : ''}</p>
          <Card title="Course engagement">
            <Table head={['Course', 'Enrolled', 'Active (range)']} empty="No courses in your scope."
              rows={(data.courseEngagement || []).map((c: any) => [c.title, dash(c.enrolled), dash(c.active)])} />
          </Card>
          <Performance data={data} />
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <Card title="Unresolved doubts by status">
              <Table head={['Status', 'Count']} empty="None." rows={(data.unresolvedDoubtsByStatus || []).map((d: any) => [d.status, dash(d.count)])} />
            </Card>
            <div className="lg:col-span-2">
              <Card title="Recent learning activity">
                <Table head={['When', 'Student', 'Event', 'Content']} empty="No activity in this range."
                  rows={(data.recentActivity || []).map((a: any) => [when(a.at), <button key="s" type="button" className="text-indigo-700 font-bold" onClick={() => setStudentId(a.studentId)}>{a.student}</button>, a.event, dash(a.content)])} />
              </Card>
            </div>
          </div>
          {isSuperAdmin && <FacultyScopeManager />}
        </div>
      ) : data && tab === 'courses' ? (
        <Card title="Per-course learning">
          <Table head={['Course', 'Exam', 'Enrolled', 'Active learners', 'Chapters completed', 'Avg progress', 'Videos (done / started)', 'Test participants', 'Score distribution']}
            empty="No courses in your scope."
            rows={data.rows.map((r: any) => [
              <span key="t">{r.title}{r.status === 'archived' && <span className="ml-1 text-[10px] text-slate-400">(archived)</span>}</span>,
              dash(r.exam), dash(r.enrolledStudents), dash(r.activeLearners), dash(r.completedChapters), dash(r.averageProgressPercent, '%'),
              `${dash(r.videosCompleted)} / ${dash(r.videosStarted)}`, dash(r.testParticipants),
              Object.entries(r.performanceDistribution || {}).map(([k, v]) => `${k}: ${v}`).join(' · '),
            ])} />
          <p className="px-4 py-2 text-[11px] text-slate-500">{data.note}</p>
        </Card>
      ) : data && tab === 'students' ? (
        <Card title={`Students (${data.total.toLocaleString('en-IN')})`}>
          {data.rows.length === 0 ? (
            <EmptyState icon={GraduationCap} title="No students found" description="No genuine students match these filters in your scope." />
          ) : (
            <Table head={['Student', 'Courses', 'Avg progress', 'Last activity', 'Videos completed', 'Tests (range)', 'Unresolved doubts']} empty=""
              rows={data.rows.map((r: any) => [
                <button key="n" type="button" className="text-left text-indigo-700 font-bold" onClick={() => setStudentId(r.studentId)}>{r.name}<span className="block text-[10px] font-normal text-slate-400">{r.email}</span></button>,
                r.enrolledCourses.map((c: any) => c.title).join(', ') || '—', dash(r.averageProgressPercent, '%'), when(r.lastLearningActivity), dash(r.videosCompleted), dash(r.testsTaken), dash(r.unresolvedDoubts),
              ])} />
          )}
          {data.pages > 1 && <div className="p-3"><Pagination currentPage={page} totalEntries={data.total} pageSize={PAGE_SIZE} onPageChange={setPage} /></div>}
        </Card>
      ) : null}
    </div>
  );
}
