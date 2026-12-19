import { AcademicLibrary } from '@/components/admin/academic/AcademicLibrary';

export const metadata = { title: 'Chapter Library | Admin' };

export default function Page() {
  return <AcademicLibrary kind="chapters" />;
}
