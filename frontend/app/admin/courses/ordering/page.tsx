'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { ReorderList } from '@/components/admin/ordering/ReorderList';

const TABS = [
  { scope: 'courses', label: 'Courses', note: 'Order of courses on the website and in admin lists.' },
  { scope: 'subjects', label: 'Subject Library', note: 'Default order of subjects in the Subject Library. Order inside a course is set in Course Structure.' },
  { scope: 'exams', label: 'Exams', note: 'Order of exams in the exam menu and lists.' },
  { scope: 'test-series', label: 'Test Series', note: 'Order of Test Series in admin, public and student lists (unordered series follow, newest first).' },
] as const;

/**
 * Global ordering for modules with one list. Context-dependent order (subjects / chapters / topics /
 * videos / documents inside a course) is set in Course Structure; questions inside a Test Series on
 * the Test Series questions page.
 */
export default function Page() {
  const [tab, setTab] = useState<(typeof TABS)[number]['scope']>('courses');
  const t = TABS.find((x) => x.scope === tab)!;
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-black text-[#172B4D]">Ordering</h1>
        <p className="mt-1 max-w-2xl text-xs text-slate-600">
          Saved on the server and identical for every administrator and browser. Order inside a course is managed in{' '}
          <Link href="/admin/courses/structure" className="font-bold text-[#1455C0] underline">Course Structure</Link>.
        </p>
      </div>
      <div className="flex flex-wrap gap-1 rounded-xl border border-slate-200 bg-white p-1" role="tablist">
        {TABS.map((x) => (
          <button key={x.scope} role="tab" aria-selected={tab === x.scope} type="button" onClick={() => setTab(x.scope)} className={`rounded-lg px-3 py-2 text-xs font-bold ${tab === x.scope ? 'bg-[#1455C0] text-white' : 'text-slate-700 hover:bg-slate-50'}`}>{x.label}</button>
        ))}
      </div>
      <p className="text-xs text-slate-600">{t.note}</p>
      <ReorderList key={t.scope} scope={t.scope} title={t.label} />
    </div>
  );
}
