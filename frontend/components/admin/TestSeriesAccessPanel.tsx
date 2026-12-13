'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { X } from 'lucide-react';
import { apiClient } from '@/lib/apiClient';

/** Read-only panel: who can use a test series and why, purchase status, and attempts. */
export default function TestSeriesAccessPanel({ seriesId, title, onClose }: { seriesId: number; title: string; onClose: () => void }) {
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiClient(`/api/admin/test-series/${seriesId}/access`, { cache: 'no-store' })
      .then(async (r) => {
        const j = await r.json().catch(() => ({}));
        if (cancelled) return;
        if (!r.ok || !j.success) setError(j.error || 'Failed to load access information.');
        else setData(j.data);
      })
      .catch(() => !cancelled && setError('Failed to load access information.'));
    return () => {
      cancelled = true;
    };
  }, [seriesId]);

  const s = data?.series;
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label={`Access for ${title}`}>
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-4xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between p-5 border-b border-gray-100">
          <div>
            <h2 className="text-lg font-bold text-gray-900">Student access — {title}</h2>
            {s && (
              <p className="text-xs text-gray-500 mt-0.5">
                {s.saleModel === 'COURSE' ? `Included with course: ${s.courseTitle || `#${s.courseId}`}` : s.saleModel === 'FREE' ? 'Independent, free for every signed-in student' : `Independent, sold separately at ₹${s.price}`}
                {' · '}
                {s.status}
                {' · '}
                {s.showOnPublicSite ? 'Public' : 'Hidden publicly'}
                {s.saleModel === 'STANDALONE' && (s.purchasable ? ' · on sale' : ' · not on sale')}
              </p>
            )}
          </div>
          <button onClick={onClose} className="p-2 rounded-lg hover:bg-gray-100" aria-label="Close"><X className="h-5 w-5" /></button>
        </div>
        <div className="p-5 space-y-4">
          {error && <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg p-3">{error}</p>}
          {!data && !error && <p className="text-sm text-gray-500">Loading…</p>}
          {data && (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
                {[
                  ['Students with access', data.summary.studentsWithAccess],
                  ['Enrolment records', data.summary.enrolmentRows],
                  ['Attempts', data.summary.attempts],
                  ['Completed attempts', data.summary.completedAttempts],
                ].map(([k, v]) => (
                  <div key={String(k)} className="p-3 rounded-xl bg-gray-50 border border-gray-100">
                    <div className="text-xl font-bold text-gray-900">{v as any}</div>
                    <div className="text-[11px] text-gray-500">{k}</div>
                  </div>
                ))}
              </div>
              {data.access.length === 0 ? (
                <p className="text-sm text-gray-500">No student has an enrolment for this test series{s?.courseId ? ' or its course' : ''} yet.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-gray-50 text-gray-600 uppercase">
                      <tr>
                        <th className="py-2 px-3">Student</th>
                        <th className="py-2 px-3">Access through</th>
                        <th className="py-2 px-3">Source</th>
                        <th className="py-2 px-3">Payment / state</th>
                        <th className="py-2 px-3">Access</th>
                        <th className="py-2 px-3">Attempts</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {data.access.map((a: any) => (
                        <tr key={a.enrollmentId}>
                          <td className="py-2 px-3">
                            <div className="font-medium text-gray-900">{a.student.fullName || `User #${a.student.id}`}</div>
                            <div className="text-gray-500">{a.student.email}</div>
                          </td>
                          <td className="py-2 px-3">{a.via === 'COURSE_ENROLMENT' ? 'Course enrolment' : 'Test series purchase / grant'}</td>
                          <td className="py-2 px-3">{a.source}</td>
                          <td className="py-2 px-3">{a.settlementStatus} / {a.accessState}</td>
                          <td className="py-2 px-3">{a.grantsAccess ? <span className="text-emerald-700 font-semibold">Yes</span> : <span className="text-gray-500">No</span>}</td>
                          <td className="py-2 px-3">{a.attempts.total} ({a.attempts.completed} completed{a.attempts.best !== null ? `, best ${a.attempts.best}` : ''})</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <div className="flex flex-wrap gap-3 text-xs">
                <Link href="/admin/attempted-tests" className="text-indigo-700 hover:underline">All attempts and results</Link>
                <Link href="/admin/enrollments" className="text-indigo-700 hover:underline">Grant access manually (Enrolments)</Link>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
