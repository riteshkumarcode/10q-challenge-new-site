'use client';
// Results & Reports: student attempts and descriptive results in one place. Read-only: scores are
// computed on the server at submission and are never edited here.
import { useState } from 'react';
import { TsHeader } from '@/components/admin/ts/kit';
import AttemptsPanel from '@/components/admin/ts/AttemptsPanel';
import AnalyticsPanel from '@/components/admin/ts/AnalyticsPanel';

const TABS = [{ key: 'attempts', label: 'Student attempts' }, { key: 'analytics', label: 'Test results summary' }] as const;

export default function ResultsPage() {
  const [tab, setTab] = useState<(typeof TABS)[number]['key']>('attempts');
  return (
    <div className="space-y-4">
      <TsHeader title="Results & Reports" subtitle="Every submitted attempt with its server-calculated score and PDF report, and per-test statistics. No predicted ranks, percentiles or admission chances are shown." />
      <div role="tablist" aria-label="Results view" className="flex gap-2">
        {TABS.map((t) => (
          <button key={t.key} id={`tab-${t.key}`} type="button" role="tab" aria-selected={tab === t.key} aria-controls={`panel-${t.key}`} onClick={() => setTab(t.key)}
            className={`rounded-lg border px-3 py-2 text-sm font-bold ${tab === t.key ? 'border-[#1455C0] bg-[#1455C0] text-white' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'}`}>{t.label}</button>
        ))}
      </div>
      <div id={`panel-${tab}`} role="tabpanel" aria-labelledby={`tab-${tab}`}>{tab === 'attempts' ? <AttemptsPanel /> : <AnalyticsPanel />}</div>
    </div>
  );
}
