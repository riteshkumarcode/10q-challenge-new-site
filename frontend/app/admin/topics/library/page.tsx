import { AcademicLibrary } from '@/components/admin/academic/AcademicLibrary';

export const metadata = { title: 'Topic Library | Admin' };

export default function Page() {
  return <AcademicLibrary kind="topics" />;
}
