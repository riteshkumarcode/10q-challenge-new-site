'use client';
import { use } from 'react';
import ExamWebsiteEditor from '@/components/admin/exam-page/ExamWebsiteEditor';

export default function ExamWebsiteRoute({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const examId = Number(id);
  if (!Number.isInteger(examId) || examId <= 0) return <p className="p-6 text-sm text-red-700">Invalid exam id.</p>;
  return <ExamWebsiteEditor examId={examId} />;
}
