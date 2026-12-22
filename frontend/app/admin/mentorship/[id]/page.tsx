'use client';
import { use } from 'react';
import ProgramEditor from '@/components/admin/mentorship/ProgramEditor';

export default function MentorshipProgramRoute({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  if (id === 'new') return <ProgramEditor programId={null} />;
  const programId = Number(id);
  if (!Number.isInteger(programId) || programId <= 0) return <p className="p-6 text-sm text-red-700">Invalid program id.</p>;
  return <ProgramEditor programId={programId} />;
}
