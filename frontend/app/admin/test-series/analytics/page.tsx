'use client';
import { TsHeader } from '@/components/admin/ts/kit';
import AnalyticsPanel from '@/components/admin/ts/AnalyticsPanel';

export default function Page() {
  return (
    <div className="space-y-4">
      <TsHeader title="Results & Analytics" subtitle="Descriptive statistics from submitted attempts on this platform. No predicted ranks, percentiles or admission chances are shown." />
      <AnalyticsPanel />
    </div>
  );
}
