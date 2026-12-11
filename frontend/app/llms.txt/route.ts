// /llms.txt (see lib/site/llms.ts).
import { buildLlmsTxt } from '@/lib/site/llms';

export const dynamic = 'force-dynamic';

export function GET() {
  return new Response(buildLlmsTxt(), {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    },
  });
}
