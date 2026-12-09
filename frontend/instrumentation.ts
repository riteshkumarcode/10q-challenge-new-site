// ==============================================================================
// 10Q CHALLENGE — server startup storage check (Phase 3.1E)
//
// Runs once when a Next.js server instance starts (next start, the standalone server.js and the
// repository's custom server.js all initialise through it). The Node.js-only check lives in
// instrumentation-node.ts (imported only for the nodejs runtime, as the Next.js docs require).
// ==============================================================================
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    await import('./instrumentation-node');
  }
}
