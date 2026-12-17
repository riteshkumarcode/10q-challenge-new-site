import { LibraryManager } from '@/components/admin/library/LibraryManager';

export const metadata = { title: 'Document Library | Admin' };

export default function Page() {
  return (
    <div>
      <LibraryManager kind="documents" />
    </div>
  );
}
