import { permanentRedirect } from 'next/navigation';

// Obsolete duplicate of /courses — kept so existing links keep working (HTTP 308).
export default function CourseAllRedirect() {
  permanentRedirect('/courses');
}
