'use client';
// ==============================================================================
// Global unsaved-changes guard for the admin panel.
//
// Editors register themselves (useAdminDraft does it) with `isDirty()` and `saveDraft()`. While any
// registered editor is dirty, every way of leaving is intercepted:
//   * tab close / refresh / typed URL  -> the browser's native confirmation (beforeunload);
//   * sidebar links and every other in-app <a> click (capture phase, before Next's Link handler);
//   * browser Back / Forward            -> a sentinel history entry; popstate re-pushes it and asks;
//   * programmatic leaves inside forms  -> guard.confirmLeave(proceed) (e.g. closing an editor).
// The modal offers: Save Draft & Leave (navigates ONLY after the server confirmed every draft save;
// on failure it stays and keeps the input), Discard Changes (leaves without saving; never deletes a
// published record or a saved draft), Stay on This Page.
// ==============================================================================
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AlertTriangle, Loader2, Save, Trash2, X } from 'lucide-react';

export interface GuardEntry {
  isDirty: () => boolean;
  /** Save to the server; resolve true only on a server-confirmed save. */
  saveDraft: () => Promise<boolean>;
  label?: string;
}

interface GuardApi {
  register: (id: string, entry: GuardEntry) => () => void;
  /** Ask before running `proceed` when anything is dirty; runs it immediately otherwise. */
  confirmLeave: (proceed: () => void, onlyIds?: string[]) => void;
  anyDirty: () => boolean;
}

const Ctx = createContext<GuardApi | null>(null);

export function useUnsavedGuard(): GuardApi {
  const c = useContext(Ctx);
  // Outside the provider (e.g. tests rendering a form alone): no guard, leave immediately.
  return c || { register: () => () => {}, confirmLeave: (p) => p(), anyDirty: () => false };
}

type Pending = { proceed: () => void; ids: string[] | null };

export function UnsavedChangesProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const entries = useRef(new Map<string, GuardEntry>());
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState<'save' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sentinel = useRef(false);
  const bypass = useRef(false);
  /** Resolves when an in-flight removal of the sentinel entry (history.back) has finished. */
  const removing = useRef<Promise<void> | null>(null);
  const leaveRef = useRef<(p: Pending) => void>(() => {});

  const dirtyIds = useCallback((only?: string[] | null) => {
    const out: string[] = [];
    entries.current.forEach((e, id) => {
      if ((!only || only.includes(id)) && e.isDirty()) out.push(id);
    });
    return out;
  }, []);
  const anyDirty = useCallback(() => dirtyIds().length > 0, [dirtyIds]);

  // Keep one sentinel history entry while dirty, so Back / Forward can be intercepted.
  const syncSentinel = useCallback(() => {
    if (typeof window === 'undefined') return;
    if (bypass.current) return;
    const dirty = dirtyIds().length > 0;
    if (dirty && !sentinel.current) {
      window.history.pushState({ ...(window.history.state || {}), __tenqGuard: true }, '', window.location.href);
      sentinel.current = true;
    } else if (!dirty && sentinel.current && window.history.state?.__tenqGuard) {
      // Saved or closed: remove the extra entry so Back behaves normally again.
      bypass.current = true;
      sentinel.current = false;
      removing.current = new Promise<void>((resolve) => {
        let finished = false;
        const done = () => {
          if (finished) return;
          finished = true;
          window.removeEventListener('popstate', done);
          bypass.current = false;
          removing.current = null;
          resolve();
        };
        window.addEventListener('popstate', done);
        window.history.back();
        window.setTimeout(done, 1000);
      });
    } else if (!dirty && sentinel.current) {
      // We already navigated away from the sentinel (e.g. a redirect after saving): forget it, so
      // the next dirty editor gets a fresh sentinel and Back stays protected.
      sentinel.current = false;
    }
  }, [dirtyIds]);

  const register = useCallback((id: string, entry: GuardEntry) => {
    entries.current.set(id, entry);
    return () => {
      entries.current.delete(id);
    };
  }, []);

  const confirmLeave = useCallback((proceed: () => void, onlyIds?: string[]) => {
    if (removing.current) {
      // Never navigate while our own history.back() is still in flight.
      const again = () => confirmLeave(proceed, onlyIds);
      removing.current.then(again, again);
      return;
    }
    if (bypass.current) {
      proceed();
      return;
    }
    if (dirtyIds(onlyIds || null).length === 0) {
      if (!onlyIds && sentinel.current && window.history.state?.__tenqGuard) {
        // Clean now (just saved) but our extra entry is still on top: drop it before navigating.
        leaveRef.current({ proceed, ids: null });
      } else {
        proceed();
      }
      return;
    }
    setError(null);
    setPending({ proceed, ids: onlyIds || null });
  }, [dirtyIds]);

  // Poll cheaply for dirtiness so the sentinel exists before the user presses Back.
  useEffect(() => {
    const t = window.setInterval(syncSentinel, 400);
    return () => window.clearInterval(t);
  }, [syncSentinel]);

  // Tab close / refresh / external navigation: native confirmation only (browsers ignore custom text).
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (bypass.current || !anyDirty()) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [anyDirty]);

  // In-app links (sidebar, breadcrumbs, any <a>): intercept in the capture phase.
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (bypass.current || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as HTMLElement | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a || a.target === '_blank' || a.hasAttribute('download') || a.dataset.noGuard !== undefined) return;
      const url = new URL(a.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search) return; // same page (#hash etc.)
      if (!anyDirty()) return;
      e.preventDefault();
      e.stopPropagation();
      confirmLeave(() => router.push(url.pathname + url.search + url.hash));
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, [anyDirty, confirmLeave, router]);

  // Back / Forward: the sentinel entry absorbs the first pop; re-push it and ask.
  useEffect(() => {
    const onPop = () => {
      if (bypass.current) return;
      if (!sentinel.current) return;
      if (!anyDirty()) {
        sentinel.current = false;
        return;
      }
      sentinel.current = false;
      // Stay where we are (re-create the sentinel) and ask; leaving goes back past it.
      window.history.pushState({ ...(window.history.state || {}), __tenqGuard: true }, '', window.location.href);
      sentinel.current = true;
      confirmLeave(() => {
        bypass.current = true;
        sentinel.current = false;
        window.history.go(-2);
        window.setTimeout(() => { bypass.current = false; }, 1500);
      });
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [anyDirty, confirmLeave]);

  const leave = useCallback((p: Pending) => {
    setPending(null);
    setError(null);
    // The edits are either saved or deliberately discarded: drop the sentinel before leaving.
    bypass.current = true;
    const hadSentinel = sentinel.current;
    sentinel.current = false;
    const go = () => {
      p.proceed();
      window.setTimeout(() => { bypass.current = false; }, 1500);
    };
    if (hadSentinel && !p.ids && window.history.state?.__tenqGuard) {
      // Remove our extra history entry first so the next Back goes where the user expects.
      const once = () => { window.removeEventListener('popstate', once); go(); };
      window.addEventListener('popstate', once);
      window.history.back();
      window.setTimeout(() => { window.removeEventListener('popstate', once); }, 1000);
    } else {
      go();
    }
  }, []);
  leaveRef.current = leave;

  const onSaveAndLeave = async () => {
    if (!pending) return;
    setBusy('save');
    setError(null);
    const ids = dirtyIds(pending.ids);
    let allOk = true;
    for (const id of ids) {
      const e = entries.current.get(id);
      let ok = false;
      try { ok = e ? await e.saveDraft() : true; } catch { ok = false; }
      if (!ok) allOk = false;
    }
    setBusy(null);
    if (!allOk) {
      setError(typeof navigator !== 'undefined' && navigator.onLine === false
        ? 'You are offline. Your draft was NOT saved to the server. Stay on this page and try again when you are back online.'
        : 'The draft could not be saved to the server. Your changes are still on this page; nothing was lost.');
      return; // stay; input kept
    }
    leave(pending);
  };

  const api = useMemo<GuardApi>(() => ({ register, confirmLeave, anyDirty }), [register, confirmLeave, anyDirty]);

  return (
    <Ctx.Provider value={api}>
      {children}
      {pending && (
        <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-slate-950/60 p-4" role="presentation">
          <div role="alertdialog" aria-modal="true" aria-labelledby="unsaved-title" aria-describedby="unsaved-body" className="w-full max-w-md rounded-2xl bg-white shadow-2xl border border-slate-200">
            <div className="p-5 flex gap-3">
              <div className="w-10 h-10 shrink-0 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center"><AlertTriangle size={20} aria-hidden="true" /></div>
              <div className="min-w-0">
                <h2 id="unsaved-title" className="text-base font-black text-slate-900">You have unsaved changes.</h2>
                <p id="unsaved-body" className="mt-1 text-sm text-slate-600">Your changes have not been saved. Would you like to save them as a draft before leaving?</p>
                {error && <p role="alert" className="mt-3 text-sm font-semibold text-rose-700 bg-rose-50 border border-rose-200 rounded-lg p-2.5">{error}</p>}
              </div>
            </div>
            <div className="px-5 pb-5 flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
              <button type="button" autoFocus onClick={() => { setPending(null); setError(null); }} disabled={busy !== null} className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl text-sm font-bold border border-slate-300 text-slate-700 hover:bg-slate-50 disabled:opacity-50">
                <X size={15} aria-hidden="true" /> Stay on This Page
              </button>
              <button type="button" onClick={() => pending && leave(pending)} disabled={busy !== null} className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl text-sm font-bold border border-rose-200 text-rose-700 hover:bg-rose-50 disabled:opacity-50">
                <Trash2 size={15} aria-hidden="true" /> Discard Changes
              </button>
              <button type="button" onClick={onSaveAndLeave} disabled={busy !== null} className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl text-sm font-bold bg-indigo-700 text-white hover:bg-indigo-800 disabled:opacity-60">
                {busy === 'save' ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : <Save size={15} aria-hidden="true" />}
                {busy === 'save' ? 'Saving draft…' : 'Save Draft & Leave'}
              </button>
            </div>
          </div>
        </div>
      )}
    </Ctx.Provider>
  );
}
