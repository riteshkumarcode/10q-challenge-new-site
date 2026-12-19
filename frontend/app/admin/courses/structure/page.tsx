'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Network } from 'lucide-react';
import { apiClient } from '@/lib/apiClient';

/** Course chooser for the Course Structure editor. */
export default function Page() {
  const [courses, setCourses] = useState<Array<{ id: number; title: string; isActive?: boolean; exam?: string }>>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    (async () => {
      try {
        const res = await apiClient('/api/admin/courses', { cache: 'no-store' });
        const j = await res.json();
        if (!res.ok || !j.success) throw new Error(j.error || `HTTP ${res.status}`);
        setCourses(j.data || []);
      } catch (e: any) {
        setError(e?.message || 'Courses could not be loaded.');
      }
    })();
  }, []);
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-black text-[#172B4D]">Course Structure</h1>
        <p className="mt-1 text-xs text-slate-600">Choose a course to arrange its subjects, chapters, topics, videos and documents.</p>
      </div>
      {error && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-semibold text-red-800">{error}</p>}
      <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {courses.map((c) => (
          <li key={c.id}>
            <Link href={`/admin/courses/${c.id}/structure`} className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-white p-4 hover:border-[#1455C0]">
              <Network className="h-5 w-5 shrink-0 text-[#1455C0]" aria-hidden="true" />
              <span className="min-w-0">
                <span className="block truncate text-sm font-black text-slate-900">{c.title}</span>
                <span className="block text-[11px] text-slate-500">#{c.id}{c.exam ? ` · ${c.exam}` : ''}{c.isActive === false ? ' · inactive' : ''}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
