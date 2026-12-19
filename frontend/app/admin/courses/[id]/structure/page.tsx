import { CourseStructureEditor } from '@/components/admin/academic/CourseStructureEditor';

export const metadata = { title: 'Course Structure | Admin' };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <CourseStructureEditor courseId={Number(id)} />;
}
