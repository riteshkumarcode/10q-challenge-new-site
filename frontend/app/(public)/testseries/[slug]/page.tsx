import { permanentRedirect } from 'next/navigation';

// Obsolete URL — the old page showed courses keyed by course slug, so there is no reliable
// mapping to a specific test series; send visitors to the real test-series catalogue.
export default function LegacyTestSeriesDetailRedirect() {
  permanentRedirect('/test-series');
}
