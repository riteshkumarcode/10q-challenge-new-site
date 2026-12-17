import { LibraryManager } from '@/components/admin/library/LibraryManager';

export const metadata = { title: 'Video Library | Admin' };

export default function Page() {
  return (
    <div>
      <LibraryManager kind="videos" />
    </div>
  );
}
