'use client';

import React from 'react';
import { Plus, Trash2 } from 'lucide-react';

export interface HierarchyOptions {
  courses: Array<{ id: number; title: string; isActive: boolean }>;
  subjects: Array<{ id: number; name: string; archived?: boolean }>;
  /** Subjects assigned to each course (course-level structure). */
  courseSubjects?: Array<{ courseId: number; subjectId: number; displayOrder: number }>;
  /** One entry per chapter PLACEMENT: a reused chapter is listed under every course it is placed in. */
  chapters: Array<{ id: number; name: string; courseId: number; subjectId: number; displayOrder: number; archived?: boolean }>;
  topics: Array<{ id: number; name: string; chapterId: number; courseId: number; displayOrder: number; archived?: boolean }>;
}

export interface DestinationRow {
  courseId: number | '';
  subjectId: number | '';
  chapterId: number | '';
  topicId: number | '';
  displayOrder: number | '';
  note: string;
}

export const emptyDestination = (): DestinationRow => ({ courseId: '', subjectId: '', chapterId: '', topicId: '', displayOrder: '', note: '' });

const sel = 'w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs font-semibold text-slate-800 focus:border-[#1455C0] focus:outline-none focus:ring-2 focus:ring-[#1455C0]/20 disabled:bg-slate-100 disabled:text-slate-400';

/**
 * One destination = course -> subject (optional) -> chapter (optional) -> topic (optional) + order.
 * Leaving subject empty places the resource at COURSE level; subject without chapter at SUBJECT
 * level; chapter without topic at CHAPTER level. Only subjects / chapters / topics that are part of
 * the selected course structure are offered (archived ones are not); the server validates again.
 */
export function DestinationFields({ row, options, onChange, index }: { row: DestinationRow; options: HierarchyOptions; onChange: (r: DestinationRow) => void; index: number }) {
  const chaptersInCourse = options.chapters.filter((c) => c.courseId === Number(row.courseId) && !c.archived);
  const subjectIds = new Set([
    ...chaptersInCourse.map((c) => c.subjectId),
    ...(options.courseSubjects || []).filter((j) => j.courseId === Number(row.courseId)).map((j) => j.subjectId),
  ]);
  const subjects = options.subjects.filter((s) => subjectIds.has(s.id) && !s.archived);
  // Option lists arrive in context order from the server (order, name, id).
  const chapters = chaptersInCourse.filter((c) => c.subjectId === Number(row.subjectId));
  const topics = options.topics.filter((t) => t.chapterId === Number(row.chapterId) && t.courseId === Number(row.courseId) && !t.archived);
  const num = (v: string) => (v === '' ? '' : Number(v));
  const id = (f: string) => `dest-${index}-${f}`;
  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-[1.4fr_1fr_1.2fr_1.2fr_80px]">
      <label className="space-y-1" htmlFor={id('course')}>
        <span className="text-[11px] font-bold text-slate-600">Course</span>
        <select id={id('course')} className={sel} value={row.courseId} onChange={(e) => onChange({ ...row, courseId: num(e.target.value), subjectId: '', chapterId: '', topicId: '' })}>
          <option value="">Select course…</option>
          {options.courses.map((c) => (
            <option key={c.id} value={c.id}>{c.title}{c.isActive ? '' : ' (inactive)'}</option>
          ))}
        </select>
      </label>
      <label className="space-y-1" htmlFor={id('subject')}>
        <span className="text-[11px] font-bold text-slate-600">Subject</span>
        <select id={id('subject')} className={sel} value={row.subjectId} disabled={!row.courseId} onChange={(e) => onChange({ ...row, subjectId: num(e.target.value), chapterId: '', topicId: '' })}>
          <option value="">{row.courseId ? 'Course level (no subject)' : 'Select subject…'}</option>
          {subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </label>
      <label className="space-y-1" htmlFor={id('chapter')}>
        <span className="text-[11px] font-bold text-slate-600">Chapter</span>
        <select id={id('chapter')} className={sel} value={row.chapterId} disabled={!row.subjectId} onChange={(e) => onChange({ ...row, chapterId: num(e.target.value), topicId: '' })}>
          <option value="">{row.subjectId ? 'Subject level (no chapter)' : 'Select chapter…'}</option>
          {chapters.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </label>
      <label className="space-y-1" htmlFor={id('topic')}>
        <span className="text-[11px] font-bold text-slate-600">Topic</span>
        <select id={id('topic')} className={sel} value={row.topicId} disabled={!row.chapterId} onChange={(e) => onChange({ ...row, topicId: num(e.target.value) })}>
          <option value="">Chapter level (no topic)</option>
          {topics.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      </label>
      <label className="space-y-1" htmlFor={id('order')}>
        <span className="text-[11px] font-bold text-slate-600">Order</span>
        <input id={id('order')} type="number" min={1} placeholder="End" className={sel} value={row.displayOrder} onChange={(e) => onChange({ ...row, displayOrder: num(e.target.value) })} />
      </label>
    </div>
  );
}

export function DestinationList({ rows, options, onChange }: { rows: DestinationRow[]; options: HierarchyOptions; onChange: (rows: DestinationRow[]) => void }) {
  return (
    <div className="space-y-3">
      {rows.map((row, i) => (
        <div key={i} className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[11px] font-black uppercase tracking-wider text-slate-500">Destination {i + 1}</span>
            {rows.length > 1 && (
              <button type="button" onClick={() => onChange(rows.filter((_, j) => j !== i))} className="inline-flex items-center gap-1 text-[11px] font-bold text-red-600 hover:text-red-700">
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" /> Remove
              </button>
            )}
          </div>
          <DestinationFields row={row} options={options} index={i} onChange={(r) => onChange(rows.map((x, j) => (j === i ? r : x)))} />
          <label className="mt-2 block space-y-1">
            <span className="text-[11px] font-bold text-slate-600">Topic-specific note (optional, shown only here)</span>
            <input className={sel} maxLength={500} value={row.note} onChange={(e) => onChange(rows.map((x, j) => (j === i ? { ...row, note: e.target.value } : x)))} />
          </label>
        </div>
      ))}
      <button type="button" onClick={() => onChange([...rows, emptyDestination()])} className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-[#1455C0] px-3 py-2 text-xs font-bold text-[#1455C0] hover:bg-blue-50">
        <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Add another destination
      </button>
    </div>
  );
}

export function toPayload(r: DestinationRow) {
  return {
    courseId: Number(r.courseId) || null,
    subjectId: Number(r.subjectId) || null,
    chapterId: Number(r.chapterId) || null,
    topicId: r.topicId === '' ? null : Number(r.topicId),
    // Empty order: the server appends the placement at the end of its context.
    displayOrder: r.displayOrder === '' ? undefined : Number(r.displayOrder),
    note: r.note.trim() || undefined,
  };
}
