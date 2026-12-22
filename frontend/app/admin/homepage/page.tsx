'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Megaphone, Pencil, Plus, Trash2, Video, Eye, EyeOff, Copy, X, BadgeCheck, GraduationCap } from 'lucide-react';
import { PageHeader } from '@/components/admin/ui/PageHeader';
import { apiClient } from '@/lib/apiClient';
import { useAuth } from '@/contexts/AuthContext';
import { canAdmin } from '@/lib/auth/adminAccess';

// Homepage content: announcement ticker + student video testimonials (stored in homepage-content.json).
// Only approved AND active testimonials ever appear on the public homepage. Hero courses reference
// existing course records (no copies); course data always comes from Course Master.

type Icon = 'none' | 'sparkles' | 'book' | 'timer' | 'chart' | 'graduation' | 'megaphone';
interface Announcement { id: number; kind: 'announcement'; text: string; href: string | null; icon: Icon; active: boolean; order: number; updatedAt: string; updatedBy: string }
interface VideoItem {
  id: number; kind: 'video'; studentName: string; exam: string; title: string; description: string; videoUrl: string;
  thumbnailUrl: string | null; approval: 'PENDING' | 'APPROVED' | 'REJECTED'; verifiedStudent: boolean; active: boolean;
  order: number; examSlugs?: string[]; allExams?: boolean; approvedBy: string | null; approvedAt: string | null; updatedAt: string; updatedBy: string; previewThumbnailUrl?: string | null;
}
interface HeroItem { id: number; kind: 'heroCourse'; courseId: number; headline: string | null; description: string | null; active: boolean; order: number; updatedAt: string; updatedBy: string }
interface CourseOption { id: number; title: string; exam: string | null; public: boolean }
interface Data {
  announcements: Announcement[]; videos: VideoItem[]; heroCourses: HeroItem[]; courses: CourseOption[];
  heroPreview: Array<{ id: number; heading: string }>; exams?: Array<{ slug: string; name: string; active: boolean }>; defaults: Array<{ text: string; href: string | null; icon: Icon }>; icons: Icon[];
}

const ICON_LABEL: Record<Icon, string> = { none: 'No icon', sparkles: 'Sparkles', book: 'Book', timer: 'Timer', chart: 'Chart', graduation: 'Graduation cap', megaphone: 'Megaphone' };
const EXAMS = ['BITSAT', 'JEE Main', 'VITEEE'];

const input = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-[#302064] focus:outline-none focus:ring-2 focus:ring-[#302064]/15';
const btn = 'inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-semibold transition-colors disabled:opacity-50';
const btnPrimary = `${btn} bg-[#21164D] text-white hover:bg-[#302064]`;
const btnGhost = `${btn} border border-slate-300 bg-white text-slate-700 hover:border-[#302064] hover:text-[#302064]`;
const iconBtn = 'inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:border-[#302064] hover:text-[#302064] disabled:opacity-30';

async function call(method: string, body?: unknown, query = '') {
  const res = await apiClient(`/api/admin/homepage${query}`, { method, body: body ? JSON.stringify(body) : undefined });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.success) throw new Error(j.error || `Request failed (${res.status}).`);
  return j.data;
}

export default function HomepageContentPage() {
  const { user } = useAuth();
  const canCreate = canAdmin(user?.permissions, 'SEO', 'create');
  const canUpdate = canAdmin(user?.permissions, 'SEO', 'update');
  const canDelete = canAdmin(user?.permissions, 'SEO', 'delete');
  const [tab, setTab] = useState<'ticker' | 'hero' | 'videos'>('ticker');
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editA, setEditA] = useState<Partial<Announcement> | null>(null);
  const [editV, setEditV] = useState<Partial<VideoItem> | null>(null);
  const [editH, setEditH] = useState<Partial<HeroItem> | null>(null);

  const load = useCallback(async () => {
    try { setData(await call('GET')); setError(null); } catch (e: any) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true); setError(null); setNotice(null);
    try { await fn(); setNotice(ok); await load(); return true; } catch (e: any) { setError(e.message); return false; } finally { setBusy(false); }
  };

  const move = (kind: 'announcement' | 'video' | 'heroCourse', list: Array<{ id: number }>, i: number, dir: -1 | 1) => {
    const ids = list.map((x) => x.id);
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    run(() => call('PATCH', { kind, ids }), 'Order saved.');
  };

  const announcements = data?.announcements || [];
  const videos = data?.videos || [];
  const heroItems = data?.heroCourses || [];
  const courseById = new Map((data?.courses || []).map((c) => [c.id, c]));
  const usingDefaults = data !== null && announcements.length === 0;

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-4 sm:p-6">
      <PageHeader
        title="Homepage Content"
        description="Manage the announcement ticker, the courses featured in the homepage hero, and the student video testimonials shown before Latest Blogs."
        breadcrumbs={[{ label: 'Website' }, { label: 'Homepage Content' }]}
      />

      <div className="flex gap-2 border-b border-slate-200" role="tablist">
        {([['ticker', 'Announcement ticker', Megaphone], ['hero', 'Hero courses', GraduationCap], ['videos', 'Video testimonials', Video]] as const).map(([k, label, I]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
            className={`-mb-px inline-flex items-center gap-2 border-b-2 px-4 py-2.5 text-sm font-semibold ${tab === k ? 'border-[#FFC000] text-[#21164D]' : 'border-transparent text-slate-500 hover:text-slate-800'}`}>
            <I className="h-4 w-4" /> {label}
          </button>
        ))}
      </div>

      {error && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}
      {notice && <div role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{notice}</div>}
      {!data && !error && <p className="text-sm text-slate-500">Loading…</p>}

      {data && tab === 'ticker' && (
        <section className="space-y-4">
          {usingDefaults && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
              <p className="font-semibold">The homepage currently shows the default announcements.</p>
              <p className="mt-1">Copy them into the list to edit, reorder or switch them off. Adding a new announcement replaces the defaults.</p>
              <ul className="mt-3 list-disc space-y-1 pl-5">
                {data.defaults.map((d) => <li key={d.text}>{d.text} {d.href && <span className="text-amber-700/80">→ {d.href}</span>}</li>)}
              </ul>
              {canCreate && (
                <button className={`${btnGhost} mt-4`} disabled={busy} onClick={() => run(() => call('POST', { action: 'adopt-defaults' }), 'Default announcements copied — you can now edit them.')}>
                  <Copy className="h-4 w-4" /> Copy defaults into the list
                </button>
              )}
            </div>
          )}

          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-slate-900">Announcements ({announcements.length})</h2>
            {canCreate && <button className={btnPrimary} onClick={() => setEditA({ text: '', href: '', icon: 'none', active: true })}><Plus className="h-4 w-4" /> Add announcement</button>}
          </div>

          {editA && (
            <form
              className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
              onSubmit={async (e) => {
                e.preventDefault();
                const body = { text: editA.text, href: editA.href || '', icon: editA.icon, active: editA.active };
                const ok = await run(() => (editA.id ? call('PUT', { id: editA.id, ...body }) : call('POST', { kind: 'announcement', ...body })), 'Announcement saved.');
                if (ok) setEditA(null);
              }}
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-900">{editA.id ? 'Edit announcement' : 'New announcement'}</h3>
                <button type="button" className={iconBtn} onClick={() => setEditA(null)} aria-label="Cancel"><X className="h-4 w-4" /></button>
              </div>
              <label className="block text-xs font-semibold text-slate-600">Text (3–140 characters)
                <input className={`${input} mt-1`} required minLength={3} maxLength={140} value={editA.text || ''} onChange={(e) => setEditA({ ...editA, text: e.target.value })} />
              </label>
              <div className="grid gap-3 sm:grid-cols-[1fr_200px]">
                <label className="block text-xs font-semibold text-slate-600">Destination link (optional — a site path such as /test-series or an https:// address)
                  <input className={`${input} mt-1`} value={editA.href || ''} onChange={(e) => setEditA({ ...editA, href: e.target.value })} placeholder="/test-series" />
                </label>
                <label className="block text-xs font-semibold text-slate-600">Icon
                  <select className={`${input} mt-1`} value={editA.icon || 'none'} onChange={(e) => setEditA({ ...editA, icon: e.target.value as Icon })}>
                    {data.icons.map((i) => <option key={i} value={i}>{ICON_LABEL[i] || i}</option>)}
                  </select>
                </label>
              </div>
              <label className="inline-flex items-center gap-2 text-sm text-slate-700">
                <input type="checkbox" checked={!!editA.active} onChange={(e) => setEditA({ ...editA, active: e.target.checked })} /> Active (shown on the homepage)
              </label>
              <div className="flex justify-end gap-2">
                <button type="button" className={btnGhost} onClick={() => setEditA(null)}>Cancel</button>
                <button type="submit" className={btnPrimary} disabled={busy}>Save</button>
              </div>
            </form>
          )}

          <ul className="divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200 bg-white">
            {announcements.length === 0 && <li className="p-4 text-sm text-slate-500">No saved announcements.</li>}
            {announcements.map((a, i) => (
              <li key={a.id} className="flex flex-wrap items-center gap-3 p-3.5">
                {canUpdate && (
                  <div className="flex flex-col gap-1">
                    <button className={iconBtn} disabled={busy || i === 0} onClick={() => move('announcement', announcements, i, -1)} aria-label="Move up"><ArrowUp className="h-3.5 w-3.5" /></button>
                    <button className={iconBtn} disabled={busy || i === announcements.length - 1} onClick={() => move('announcement', announcements, i, 1)} aria-label="Move down"><ArrowDown className="h-3.5 w-3.5" /></button>
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <p className={`text-sm font-semibold ${a.active ? 'text-slate-900' : 'text-slate-400 line-through'}`}>{a.text}</p>
                  <p className="mt-0.5 text-xs text-slate-500">{a.href ? `Links to ${a.href}` : 'No link'} · {ICON_LABEL[a.icon]}</p>
                </div>
                <span className={`rounded-md px-2 py-0.5 text-xs font-semibold ${a.active ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}>{a.active ? 'Active' : 'Inactive'}</span>
                {canUpdate && (
                  <>
                    <button className={iconBtn} disabled={busy} onClick={() => run(() => call('PUT', { id: a.id, active: !a.active }), a.active ? 'Announcement deactivated.' : 'Announcement activated.')} aria-label={a.active ? 'Deactivate' : 'Activate'}>
                      {a.active ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                    <button className={iconBtn} onClick={() => setEditA({ ...a, href: a.href || '' })} aria-label="Edit"><Pencil className="h-3.5 w-3.5" /></button>
                  </>
                )}
                {canDelete && (
                  <button className={iconBtn} disabled={busy} onClick={() => { if (confirm('Delete this announcement?')) run(() => call('DELETE', undefined, `?id=${a.id}`), 'Announcement deleted.'); }} aria-label="Delete"><Trash2 className="h-3.5 w-3.5" /></button>
                )}
              </li>
            ))}
          </ul>
          {announcements.length > 0 && !announcements.some((a) => a.active) && (
            <p className="text-sm text-slate-500">All announcements are inactive, so the ticker is hidden on the homepage.</p>
          )}
        </section>
      )}


      {data && tab === 'hero' && (
        <section className="space-y-4">
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
            The hero carousel shows <strong>real course records</strong> (image, title, short description, exam and price come from Course Master).
            Feature courses here to choose which ones appear and in what order; a course that is unpublished or deactivated disappears automatically.
            {heroItems.filter((h) => h.active && courseById.get(h.courseId)?.public).length === 0 && (
              <span className="mt-2 block font-semibold text-amber-800">No active featured course is public, so the hero currently shows the homepage course list automatically.</span>
            )}
            {data.heroPreview.length > 0 && (
              <span className="mt-2 block text-slate-600">Showing now: {data.heroPreview.map((c) => c.heading).join(' · ')}</span>
            )}
          </div>

          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-slate-900">Featured courses ({heroItems.length})</h2>
            {canCreate && <button className={btnPrimary} onClick={() => setEditH({ courseId: undefined, headline: '', description: '', active: true })}><Plus className="h-4 w-4" /> Feature a course</button>}
          </div>

          {editH && (
            <form
              className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
              onSubmit={async (e) => {
                e.preventDefault();
                const body = { courseId: editH.courseId, headline: editH.headline || '', description: editH.description || '', active: !!editH.active };
                const ok = await run(() => (editH.id ? call('PUT', { id: editH.id, ...body }) : call('POST', { kind: 'heroCourse', ...body })), 'Hero course saved.');
                if (ok) setEditH(null);
              }}
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-900">{editH.id ? 'Edit featured course' : 'Feature a course'}</h3>
                <button type="button" className={iconBtn} onClick={() => setEditH(null)} aria-label="Cancel"><X className="h-4 w-4" /></button>
              </div>
              <label className="block text-xs font-semibold text-slate-600">Course
                <select className={`${input} mt-1`} required value={editH.courseId ?? ''} onChange={(e) => setEditH({ ...editH, courseId: Number(e.target.value) })}>
                  <option value="" disabled>Choose a course…</option>
                  {data.courses.map((c) => (
                    <option key={c.id} value={c.id} disabled={!editH.id && heroItems.some((h) => h.courseId === c.id)}>
                      {c.title}{c.exam ? ` (${c.exam})` : ''}{c.public ? '' : ' — not public'}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-xs font-semibold text-slate-600">Promotional headline (optional — replaces the course title on the card, 90 characters)
                <input className={`${input} mt-1`} maxLength={90} value={editH.headline || ''} onChange={(e) => setEditH({ ...editH, headline: e.target.value })} />
              </label>
              <label className="block text-xs font-semibold text-slate-600">Short description (optional — replaces the course&apos;s short description, 200 characters)
                <textarea className={`${input} mt-1`} rows={2} maxLength={200} value={editH.description || ''} onChange={(e) => setEditH({ ...editH, description: e.target.value })} />
              </label>
              <label className="inline-flex items-center gap-2 text-sm text-slate-700">
                <input type="checkbox" checked={!!editH.active} onChange={(e) => setEditH({ ...editH, active: e.target.checked })} /> Active (shown in the hero)
              </label>
              <div className="flex justify-end gap-2">
                <button type="button" className={btnGhost} onClick={() => setEditH(null)}>Cancel</button>
                <button type="submit" className={btnPrimary} disabled={busy}>Save</button>
              </div>
            </form>
          )}

          <ul className="divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200 bg-white">
            {heroItems.length === 0 && <li className="p-4 text-sm text-slate-500">No featured courses yet.</li>}
            {heroItems.map((h, i) => {
              const c = courseById.get(h.courseId);
              const shown = h.active && !!c?.public;
              return (
                <li key={h.id} className="flex flex-wrap items-center gap-3 p-3.5">
                  {canUpdate && (
                    <div className="flex flex-col gap-1">
                      <button className={iconBtn} disabled={busy || i === 0} onClick={() => move('heroCourse', heroItems, i, -1)} aria-label="Move up"><ArrowUp className="h-3.5 w-3.5" /></button>
                      <button className={iconBtn} disabled={busy || i === heroItems.length - 1} onClick={() => move('heroCourse', heroItems, i, 1)} aria-label="Move down"><ArrowDown className="h-3.5 w-3.5" /></button>
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-slate-900">{h.headline || c?.title || `Course #${h.courseId}`}</p>
                    <p className="mt-0.5 truncate text-xs text-slate-500">
                      Course: {c ? c.title : `#${h.courseId} (not found)`}{c?.exam ? ` · ${c.exam}` : ''}{h.description ? ' · custom description' : ''}
                    </p>
                  </div>
                  <span className={`rounded-md px-2 py-0.5 text-xs font-semibold ${shown ? 'bg-[#21164D] text-white' : 'bg-slate-100 text-slate-500'}`}>
                    {shown ? 'In hero' : !h.active ? 'Inactive' : 'Course not public'}
                  </span>
                  {canUpdate && (
                    <>
                      <button className={iconBtn} disabled={busy} onClick={() => run(() => call('PUT', { id: h.id, active: !h.active }), h.active ? 'Removed from the hero.' : 'Shown in the hero.')} aria-label={h.active ? 'Deactivate' : 'Activate'}>
                        {h.active ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                      </button>
                      <button className={iconBtn} onClick={() => setEditH({ ...h, headline: h.headline || '', description: h.description || '' })} aria-label="Edit"><Pencil className="h-3.5 w-3.5" /></button>
                    </>
                  )}
                  {canDelete && (
                    <button className={iconBtn} disabled={busy} onClick={() => { if (confirm('Remove this course from the hero list? The course itself is not changed.')) run(() => call('DELETE', undefined, `?id=${h.id}`), 'Removed from the hero list.'); }} aria-label="Remove from hero"><Trash2 className="h-3.5 w-3.5" /></button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {data && tab === 'videos' && (
        <section className="space-y-4">
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
            Only <strong>approved</strong> and <strong>active</strong> testimonials appear on the homepage. Use real students&apos; videos and details only, with their consent.
            Tick &ldquo;Verified student&rdquo; only after confirming the student is or was enrolled with 10Q Challenge. Supported videos: Vimeo, YouTube, or an https / site-hosted .mp4 file.
          </div>
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-slate-900">Video testimonials ({videos.length}) · public: {videos.filter((v) => v.active && v.approval === 'APPROVED').length}</h2>
            {canCreate && <button className={btnPrimary} onClick={() => setEditV({ studentName: '', exam: 'BITSAT', title: '', description: '', videoUrl: '', thumbnailUrl: '', approval: 'PENDING', verifiedStudent: false, active: false, examSlugs: [], allExams: false })}><Plus className="h-4 w-4" /> Add testimonial</button>}
          </div>

          {editV && (
            <form
              className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
              onSubmit={async (e) => {
                e.preventDefault();
                const body = {
                  studentName: editV.studentName, exam: editV.exam, title: editV.title, description: editV.description || '',
                  videoUrl: editV.videoUrl, thumbnailUrl: editV.thumbnailUrl || '', approval: editV.approval,
                  verifiedStudent: !!editV.verifiedStudent, active: !!editV.active,
                  examSlugs: editV.examSlugs || [], allExams: !!editV.allExams,
                };
                const ok = await run(() => (editV.id ? call('PUT', { id: editV.id, ...body }) : call('POST', { kind: 'video', ...body })), 'Testimonial saved.');
                if (ok) setEditV(null);
              }}
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-900">{editV.id ? 'Edit testimonial' : 'New testimonial'}</h3>
                <button type="button" className={iconBtn} onClick={() => setEditV(null)} aria-label="Cancel"><X className="h-4 w-4" /></button>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block text-xs font-semibold text-slate-600">Student name
                  <input className={`${input} mt-1`} required maxLength={80} value={editV.studentName || ''} onChange={(e) => setEditV({ ...editV, studentName: e.target.value })} />
                </label>
                <label className="block text-xs font-semibold text-slate-600">Exam
                  <input className={`${input} mt-1`} required maxLength={40} list="hp-exams" value={editV.exam || ''} onChange={(e) => setEditV({ ...editV, exam: e.target.value })} />
                  <datalist id="hp-exams">{EXAMS.map((x) => <option key={x} value={x} />)}</datalist>
                </label>
              </div>
              <fieldset className="rounded-lg border border-slate-200 p-3">
                <legend className="px-1 text-xs font-semibold text-slate-600">Show on exam pages</legend>
                <label className="mb-2 flex items-center gap-2 text-sm text-slate-700">
                  <input type="checkbox" checked={!!editV.allExams} onChange={(e) => setEditV({ ...editV, allExams: e.target.checked })} />
                  All exam pages (only when this testimonial is relevant to every exam)
                </label>
                {!editV.allExams && (
                  <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                    {(data?.exams || []).map((x) => {
                      const on = (editV.examSlugs || []).includes(x.slug);
                      return (
                        <label key={x.slug} className="inline-flex items-center gap-1.5 text-sm text-slate-700">
                          <input type="checkbox" checked={on} onChange={() => setEditV({ ...editV, examSlugs: on ? (editV.examSlugs || []).filter((s) => s !== x.slug) : [...(editV.examSlugs || []), x.slug] })} />
                          {x.name}{x.active ? '' : ' (inactive)'}
                        </label>
                      );
                    })}
                  </div>
                )}
                <p className="mt-2 text-[11px] text-slate-500">With no exam ticked, the testimonial still appears on the exam page whose name matches the Exam field. Only approved, active testimonials are ever shown.</p>
              </fieldset>
              <label className="block text-xs font-semibold text-slate-600">Testimonial title
                <input className={`${input} mt-1`} required maxLength={120} value={editV.title || ''} onChange={(e) => setEditV({ ...editV, title: e.target.value })} placeholder="My BITSAT preparation journey" />
              </label>
              <label className="block text-xs font-semibold text-slate-600">Short description (optional)
                <textarea className={`${input} mt-1`} rows={2} maxLength={280} value={editV.description || ''} onChange={(e) => setEditV({ ...editV, description: e.target.value })} />
              </label>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block text-xs font-semibold text-slate-600">Video URL
                  <input className={`${input} mt-1`} required maxLength={500} value={editV.videoUrl || ''} onChange={(e) => setEditV({ ...editV, videoUrl: e.target.value })} placeholder="https://vimeo.com/… or https://youtu.be/…" />
                </label>
                <label className="block text-xs font-semibold text-slate-600">Thumbnail URL (optional for YouTube)
                  <input className={`${input} mt-1`} maxLength={500} value={editV.thumbnailUrl || ''} onChange={(e) => setEditV({ ...editV, thumbnailUrl: e.target.value })} placeholder="https://… or /uploads/…" />
                </label>
              </div>
              <div className="flex flex-wrap items-center gap-5">
                <label className="inline-flex items-center gap-2 text-sm text-slate-700">Approval
                  <select className={`${input} w-auto`} value={editV.approval} onChange={(e) => setEditV({ ...editV, approval: e.target.value as VideoItem['approval'] })}>
                    <option value="PENDING">Pending review</option>
                    <option value="APPROVED">Approved</option>
                    <option value="REJECTED">Rejected</option>
                  </select>
                </label>
                <label className="inline-flex items-center gap-2 text-sm text-slate-700">
                  <input type="checkbox" checked={!!editV.active} onChange={(e) => setEditV({ ...editV, active: e.target.checked })} /> Active
                </label>
                <label className="inline-flex items-center gap-2 text-sm text-slate-700">
                  <input type="checkbox" checked={!!editV.verifiedStudent} onChange={(e) => setEditV({ ...editV, verifiedStudent: e.target.checked })} /> Verified student
                </label>
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" className={btnGhost} onClick={() => setEditV(null)}>Cancel</button>
                <button type="submit" className={btnPrimary} disabled={busy}>Save</button>
              </div>
            </form>
          )}

          <ul className="divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200 bg-white">
            {videos.length === 0 && <li className="p-4 text-sm text-slate-500">No video testimonials yet. The homepage section stays hidden until at least one is approved and active.</li>}
            {videos.map((v, i) => {
              const isPublic = v.active && v.approval === 'APPROVED';
              return (
                <li key={v.id} className="flex flex-wrap items-center gap-3 p-3.5">
                  {canUpdate && (
                    <div className="flex flex-col gap-1">
                      <button className={iconBtn} disabled={busy || i === 0} onClick={() => move('video', videos, i, -1)} aria-label="Move up"><ArrowUp className="h-3.5 w-3.5" /></button>
                      <button className={iconBtn} disabled={busy || i === videos.length - 1} onClick={() => move('video', videos, i, 1)} aria-label="Move down"><ArrowDown className="h-3.5 w-3.5" /></button>
                    </div>
                  )}
                  <div className="h-14 w-24 shrink-0 overflow-hidden rounded-lg bg-[#21164D]">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {v.previewThumbnailUrl && <img src={v.previewThumbnailUrl} alt="" className="h-full w-full object-cover" />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-slate-900">{v.title}</p>
                    <p className="mt-0.5 truncate text-xs text-slate-500">
                      {v.studentName} · {v.exam}{v.allExams ? ' · all exam pages' : v.examSlugs?.length ? ` · pages: ${v.examSlugs.join(', ')}` : ''} {v.verifiedStudent && <BadgeCheck className="inline h-3.5 w-3.5 text-emerald-600" aria-label="Verified student" />}
                    </p>
                    <p className="mt-0.5 truncate text-xs text-slate-400">{v.videoUrl}</p>
                  </div>
                  <span className={`rounded-md px-2 py-0.5 text-xs font-semibold ${v.approval === 'APPROVED' ? 'bg-emerald-50 text-emerald-700' : v.approval === 'REJECTED' ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-800'}`}>{v.approval === 'PENDING' ? 'Pending review' : v.approval === 'APPROVED' ? 'Approved' : 'Rejected'}</span>
                  <span className={`rounded-md px-2 py-0.5 text-xs font-semibold ${isPublic ? 'bg-[#21164D] text-white' : 'bg-slate-100 text-slate-500'}`}>{isPublic ? 'On homepage' : v.active ? 'Active · not approved' : 'Inactive'}</span>
                  {canUpdate && <button className={iconBtn} onClick={() => setEditV({ ...v, thumbnailUrl: v.thumbnailUrl || '' })} aria-label="Edit"><Pencil className="h-3.5 w-3.5" /></button>}
                  {canDelete && (
                    <button className={iconBtn} disabled={busy} onClick={() => { if (confirm('Delete this testimonial?')) run(() => call('DELETE', undefined, `?id=${v.id}`), 'Testimonial deleted.'); }} aria-label="Delete"><Trash2 className="h-3.5 w-3.5" /></button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
