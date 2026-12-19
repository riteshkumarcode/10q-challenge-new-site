import { AcademicLibrary } from '@/components/admin/academic/AcademicLibrary';

export const metadata = { title: 'Subject Library | Admin' };

export default function Page() {
  return <AcademicLibrary kind="subjects" />;
}
