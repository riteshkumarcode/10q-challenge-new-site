import { serializeJsonLd } from '@/lib/content/json-ld';

/** Structured data script (escaped against </script> injection by serializeJsonLd). */
export function JsonLd({ data }: { data: unknown }) {
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(data as any) }} />;
}
