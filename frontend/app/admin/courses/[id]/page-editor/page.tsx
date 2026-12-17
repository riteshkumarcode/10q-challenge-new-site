'use client';

import { use } from 'react';
import { CoursePageEditor } from '@/components/admin/course-page/CoursePageEditor';

export default function CoursePageEditorRoute({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const courseId = Number(id);
  if (!Number.isInteger(courseId) || courseId <= 0) return <p className="p-6 text-sm text-red-700">Invalid course id.</p>;
  return <CoursePageEditor courseId={courseId} />;
}
