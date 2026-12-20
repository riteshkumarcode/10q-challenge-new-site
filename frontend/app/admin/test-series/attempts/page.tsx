'use client';
import { TsHeader } from '@/components/admin/ts/kit';
import AttemptsPanel from '@/components/admin/ts/AttemptsPanel';

export default function Page() {
  return (
    <div className="space-y-4">
      <TsHeader title="Student Attempts" subtitle="Read-only list of attempts. Scores are computed on the server at submission and never edited here." />
      <AttemptsPanel />
    </div>
  );
}
