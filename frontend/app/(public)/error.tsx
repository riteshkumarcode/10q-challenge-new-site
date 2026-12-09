'use client';

import Link from 'next/link';
import { useEffect } from 'react';
import { AlertTriangle } from 'lucide-react';

// Error boundary for public pages: a friendly message in the original card style, never internal details.
export default function PublicError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error('[public page error]', error?.digest || '');
  }, [error]);

  return (
    <main className="min-h-screen bg-slate-50 text-slate-900 pt-28 pb-20 flex items-center justify-center px-4">
      <div role="alert" className="bg-white rounded-3xl border border-slate-200 p-10 max-w-md w-full text-center shadow-sm space-y-4">
        <AlertTriangle className="w-12 h-12 text-amber-500 mx-auto" aria-hidden="true" />
        <h1 className="text-2xl font-black text-slate-900">This Page Could Not Be Loaded</h1>
        <p className="text-xs text-slate-500 leading-relaxed">Please try again. If the problem continues, let us know through the contact page.</p>
        <div className="flex flex-wrap justify-center gap-2 pt-2">
          <button type="button" onClick={reset} className="px-6 py-3 bg-amber-400 hover:bg-amber-500 text-slate-950 font-black text-xs rounded-xl shadow-md transition-all">Try Again</button>
          <Link href="/" className="px-5 py-3 bg-slate-100 hover:bg-slate-200 text-slate-900 font-bold text-xs rounded-xl border border-slate-200">Go to Homepage</Link>
        </div>
      </div>
    </main>
  );
}
