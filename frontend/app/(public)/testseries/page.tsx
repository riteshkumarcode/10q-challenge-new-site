import { permanentRedirect } from 'next/navigation';

// Obsolete URL (previously listed courses, not test series) — redirects to /test-series.
export default function LegacyTestSeriesRedirect() {
  permanentRedirect('/test-series');
}
