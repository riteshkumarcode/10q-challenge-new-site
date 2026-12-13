'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { FileQuestion, Clock, ArrowRight } from 'lucide-react';

interface Item {
  id: number;
  title: string;
  totalQuestions: number;
  durationMinutes: number;
  courseId: number | null;
  group: string;
  access: { canStart: boolean };
  attemptsSummary?: { activeAttemptId: string | null; completed: number };
}

/**
 * Test series included with this course. The list comes from GET /api/student/tests, where the
 * server already decided access for the signed-in student; nothing is shown if the student has no
 * enrolment that opens them.
 */
export function CourseTestSeriesPanel({ courseId }: { courseId: number }) {
  const [items, setItems] = useState<Item[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/student/tests', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (cancelled) return;
        const list: Item[] = Array.isArray(j?.data) ? j.data : [];
        setItems(list.filter((t) => Number(t.courseId) === courseId && t.access?.canStart && (t.group === 'COURSE' || t.group === 'PREVIEW')));
      })
      .catch(() => !cancelled && setItems([]));
    return () => {
      cancelled = true;
    };
  }, [courseId]);

  if (!items || items.length === 0) return null;
  return (
    <section aria-label="Test series in this course" className="bg-white rounded-3xl border border-[#E7E3F5] p-5 sm:p-6 shadow-xs space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-extrabold text-base text-[#17152A] flex items-center gap-2">
          <FileQuestion size={18} className="text-[#3F328A]" /> Test series in this course ({items.length})
        </h2>
        <Link href="/student/tests" className="text-xs font-bold text-[#3F328A] hover:underline">All tests</Link>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {items.map((t) => (
          <div key={t.id} className="p-3.5 rounded-2xl border border-[#E7E3F5] flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="font-bold text-sm text-[#17152A] truncate">{t.title}</p>
              <p className="text-[11px] text-[#6E6990] flex items-center gap-1.5">
                <Clock size={12} /> {t.durationMinutes} min · {t.totalQuestions} questions
                {t.attemptsSummary && t.attemptsSummary.completed > 0 ? ` · ${t.attemptsSummary.completed} completed` : ''}
              </p>
            </div>
            <Link
              href={t.attemptsSummary?.activeAttemptId ? `/student/tests/session/${encodeURIComponent(t.attemptsSummary.activeAttemptId)}` : `/student/tests/${t.id}`}
              className="shrink-0 inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-[#3F328A] hover:bg-[#2A2356] text-white text-xs font-bold"
            >
              {t.attemptsSummary?.activeAttemptId ? 'Resume' : 'Open'} <ArrowRight size={12} />
            </Link>
          </div>
        ))}
      </div>
    </section>
  );
}
