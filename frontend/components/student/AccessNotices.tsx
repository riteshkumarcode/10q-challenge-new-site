'use client';

import React, { useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { apiClient } from '@/lib/apiClient';

interface Notice { id: number; courseTitle: string; type: 'SUSPENDED' | 'REVOKED' | 'REINSTATED'; reason: string; effectiveAt: string; supportRoute: string; readAt: string | null }

// Shows the signed-in student's course access notices (suspension / revocation) with the
// reason, effective date and how to contact support. Renders nothing when there are none.
export function AccessNotices() {
  const [items, setItems] = useState<Notice[]>([]);

  useEffect(() => {
    (async () => {
      try {
        const res = await apiClient('/api/student/access-notices');
        const j = await res.json().catch(() => ({}));
        if (res.ok && j.success) setItems(j.data || []);
      } catch {
        setItems([]);
      }
    })();
  }, []);

  const dismiss = async (id: number) => {
    await apiClient('/api/student/access-notices', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) }).catch(() => null);
    setItems((list) => list.map((n) => (n.id === id ? { ...n, readAt: new Date().toISOString() } : n)));
  };

  const unread = items.filter((n) => !n.readAt);
  if (unread.length === 0) return null;
  return (
    <section aria-label="Course access notices" className="space-y-3">
      {unread.map((n) => (
        <div key={n.id} role="alert" className="p-4 rounded-2xl border border-amber-200 bg-amber-50 text-amber-950 flex gap-3">
          <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="text-sm space-y-1 min-w-0">
            <p className="font-bold">Your access to {n.courseTitle} has been {n.type === 'REVOKED' ? 'revoked' : n.type === 'REINSTATED' ? 'reinstated' : 'suspended'}.</p>
            <p><span className="font-semibold">Reason:</span> {n.reason}</p>
            <p><span className="font-semibold">Effective:</span> {new Date(n.effectiveAt).toLocaleString('en-IN')}</p>
            <p><span className="font-semibold">Need help?</span> {n.supportRoute}</p>
            <button type="button" onClick={() => dismiss(n.id)} className="text-xs font-bold underline">Dismiss</button>
          </div>
        </div>
      ))}
    </section>
  );
}
