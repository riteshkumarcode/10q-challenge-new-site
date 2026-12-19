'use client';
// ==============================================================================
// useAdminDraft — server-side drafts + dirty tracking for one admin editor.
//
//   const draft = useAdminDraft({ entityType: 'chapter', entityKey: editing ? String(editing.id) : 'new',
//     enabled: isModalOpen, value: formData, baseVersion: editing?.updatedAt, onRestore: setFormData });
//
// * dirty: the form differs from what was loaded (or from the last server-confirmed draft);
// * saveDraft(): PUT /api/admin/drafts with the draft version it is based on (409 = saved elsewhere);
//   status becomes 'saved' ONLY after the server confirmed;
// * offline / network failure: status 'offline' / 'error', never claims a server save; a local
//   browser copy is kept as a safety net and offered back on the next open;
// * clearAfterSave(): call after the REAL record save succeeded; deletes the server draft;
// * confirmClose(proceed): the global "unsaved changes" modal for closing the editor.
// Registers with the global UnsavedChangesProvider while enabled.
// ==============================================================================
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { apiClient } from '@/lib/apiClient';
import { useUnsavedGuard } from './UnsavedChangesProvider';

export type DraftStatus = 'clean' | 'dirty' | 'saving' | 'saved' | 'error' | 'offline' | 'conflict';

export interface ServerDraftMeta {
  version: number;
  updatedAt: string;
  baseVersion: string | null;
}

interface Options<T> {
  entityType: string;
  entityKey: string; // record id or 'new'
  enabled: boolean;
  value: T;
  /** The record's updatedAt when editing started (null for a new record). */
  baseVersion?: string | null;
  onRestore: (data: T) => void;
  label?: string;
}

const stable = (v: unknown) => {
  try { return JSON.stringify(v); } catch { return ''; }
};
const localKey = (t: string, k: string) => `tenq-draft-backup:${t}:${k}`;

export function useAdminDraft<T>(o: Options<T>) {
  const guard = useUnsavedGuard();
  const regId = useId();
  const [status, setStatus] = useState<DraftStatus>('clean');
  const [error, setError] = useState<string | null>(null);
  const [serverDraft, setServerDraft] = useState<(ServerDraftMeta & { data: T }) | null>(null);
  const [offered, setOffered] = useState<(ServerDraftMeta & { data: T }) | null>(null);
  const [localBackup, setLocalBackup] = useState<{ data: T; savedAt: string } | null>(null);
  const baseline = useRef<string>('');
  const lastSavedDraft = useRef<string | null>(null);
  const draftVersion = useRef<number | null>(null);
  const valueRef = useRef(o.value);
  valueRef.current = o.value;
  const optsRef = useRef(o);
  optsRef.current = o;
  const sessionKey = `${o.entityType}:${o.entityKey}`;

  // New editing session: capture the baseline and look for a saved draft.
  useEffect(() => {
    if (!o.enabled) {
      setServerDraft(null);
      setOffered(null);
      setLocalBackup(null);
      setStatus('clean');
      setError(null);
      return;
    }
    baseline.current = stable(valueRef.current);
    lastSavedDraft.current = null;
    draftVersion.current = null;
    setStatus('clean');
    setError(null);
    let cancelled = false;
    (async () => {
      try {
        const res = await apiClient(`/api/admin/drafts?entityType=${encodeURIComponent(o.entityType)}&entityKey=${encodeURIComponent(o.entityKey)}`, { cache: 'no-store' });
        const j = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (res.ok && j.draft) {
          const d = { version: j.draft.version, updatedAt: j.draft.updatedAt, baseVersion: j.draft.baseVersion, data: j.draft.data as T };
          setServerDraft(d);
          draftVersion.current = d.version;
          setOffered(d);
        }
      } catch {
        /* offline: no server draft information */
      }
      try {
        const raw = window.localStorage.getItem(localKey(o.entityType, o.entityKey));
        if (raw && !cancelled) setLocalBackup(JSON.parse(raw));
      } catch {}
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [o.enabled, sessionKey]);

  const current = stable(o.value);
  const dirty = o.enabled && current !== baseline.current && current !== lastSavedDraft.current;

  // Status follows the form unless a save is in flight or failed.
  useEffect(() => {
    if (!o.enabled) return;
    setStatus((s) => {
      if (s === 'saving') return s;
      if (lastSavedDraft.current !== null && current === lastSavedDraft.current) return 'saved';
      if (current === baseline.current) return lastSavedDraft.current !== null ? 'dirty' : 'clean';
      if (s === 'error' || s === 'offline' || s === 'conflict') return s;
      return 'dirty';
    });
  }, [current, o.enabled]);

  const isDirtyNow = useCallback(() => {
    if (!optsRef.current.enabled) return false;
    const c = stable(valueRef.current);
    return c !== baseline.current && c !== lastSavedDraft.current;
  }, []);

  const keepLocal = useCallback(() => {
    try {
      window.localStorage.setItem(localKey(optsRef.current.entityType, optsRef.current.entityKey), JSON.stringify({ data: valueRef.current, savedAt: new Date().toISOString() }));
    } catch {}
  }, []);

  const saveDraft = useCallback(async (): Promise<boolean> => {
    const opts = optsRef.current;
    if (!opts.enabled) return true;
    const snapshot = valueRef.current;
    setStatus('saving');
    setError(null);
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      keepLocal();
      setStatus('offline');
      setError('You are offline. The draft was NOT saved to the server (a copy is kept in this browser only).');
      return false;
    }
    try {
      const res = await apiClient('/api/admin/drafts', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entityType: opts.entityType, entityKey: opts.entityKey, data: snapshot,
          baseVersion: opts.baseVersion ?? null, expectedVersion: draftVersion.current, label: opts.label,
        }),
      });
      const j = await res.json().catch(() => ({}));
      if (res.status === 409) {
        setStatus('conflict');
        setError(j.error || 'This draft was changed elsewhere. Reload it before saving again.');
        keepLocal();
        return false;
      }
      if (!res.ok || !j.success) {
        setStatus('error');
        setError(j.error || `The draft could not be saved (HTTP ${res.status}).`);
        keepLocal();
        return false;
      }
      draftVersion.current = j.draft.version;
      lastSavedDraft.current = stable(snapshot);
      setServerDraft({ version: j.draft.version, updatedAt: j.draft.updatedAt, baseVersion: j.draft.baseVersion, data: snapshot });
      setStatus(stable(valueRef.current) === lastSavedDraft.current ? 'saved' : 'dirty');
      try { window.localStorage.removeItem(localKey(opts.entityType, opts.entityKey)); } catch {}
      setLocalBackup(null);
      return true;
    } catch {
      keepLocal();
      const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
      setStatus(offline ? 'offline' : 'error');
      setError(offline
        ? 'You are offline. The draft was NOT saved to the server (a copy is kept in this browser only).'
        : 'Network error: the draft was NOT saved to the server. Your changes are still on this page.');
      return false;
    }
  }, [keepLocal]);

  /** Load the newest server draft (after a 409) without saving anything. */
  const reloadDraft = useCallback(async () => {
    const opts = optsRef.current;
    try {
      const res = await apiClient(`/api/admin/drafts?entityType=${encodeURIComponent(opts.entityType)}&entityKey=${encodeURIComponent(opts.entityKey)}`, { cache: 'no-store' });
      const j = await res.json().catch(() => ({}));
      if (res.ok && j.draft) {
        draftVersion.current = j.draft.version;
        setServerDraft({ version: j.draft.version, updatedAt: j.draft.updatedAt, baseVersion: j.draft.baseVersion, data: j.draft.data });
        setOffered({ version: j.draft.version, updatedAt: j.draft.updatedAt, baseVersion: j.draft.baseVersion, data: j.draft.data });
      } else if (res.ok) {
        draftVersion.current = null;
        setServerDraft(null);
      }
      setStatus('dirty');
      setError(null);
    } catch {
      setError('Could not reach the server to reload the draft.');
    }
  }, []);

  const restore = useCallback((which: 'server' | 'local') => {
    if (which === 'server' && offered) {
      optsRef.current.onRestore(offered.data);
      lastSavedDraft.current = stable(offered.data);
      setOffered(null);
      setStatus('saved');
    } else if (which === 'local' && localBackup) {
      optsRef.current.onRestore(localBackup.data);
      setLocalBackup(null);
      setStatus('dirty');
    }
  }, [offered, localBackup]);

  const dismissOffer = useCallback(() => setOffered(null), []);
  const dismissLocal = useCallback(() => {
    try { window.localStorage.removeItem(localKey(optsRef.current.entityType, optsRef.current.entityKey)); } catch {}
    setLocalBackup(null);
  }, []);

  /** Explicitly delete the saved server draft (never touches the record). */
  const deleteServerDraft = useCallback(async (): Promise<boolean> => {
    const opts = optsRef.current;
    try {
      const v = draftVersion.current;
      const res = await apiClient(`/api/admin/drafts?entityType=${encodeURIComponent(opts.entityType)}&entityKey=${encodeURIComponent(opts.entityKey)}${v ? `&version=${v}` : ''}`, { method: 'DELETE' });
      if (!res.ok) return false;
      draftVersion.current = null;
      lastSavedDraft.current = null;
      setServerDraft(null);
      setOffered(null);
      return true;
    } catch {
      return false;
    }
  }, []);

  /** After the REAL record save succeeded: the form is the new baseline; the draft is obsolete. */
  const clearAfterSave = useCallback(async (savedKey?: string) => {
    const opts = optsRef.current;
    baseline.current = stable(valueRef.current);
    lastSavedDraft.current = null;
    setStatus('clean');
    setError(null);
    try { window.localStorage.removeItem(localKey(opts.entityType, opts.entityKey)); } catch {}
    const keys = [...new Set([opts.entityKey, ...(savedKey ? [savedKey] : [])])];
    for (const k of keys) {
      try { await apiClient(`/api/admin/drafts?entityType=${encodeURIComponent(opts.entityType)}&entityKey=${encodeURIComponent(k)}`, { method: 'DELETE' }); } catch {}
    }
    draftVersion.current = null;
    setServerDraft(null);
    setOffered(null);
  }, []);

  /** The form was (re)loaded asynchronously after opening: treat its current value as unchanged. */
  const resetBaseline = useCallback(() => {
    baseline.current = stable(valueRef.current);
    setStatus(lastSavedDraft.current !== null ? 'dirty' : 'clean');
  }, []);

  /** Closing this editor without navigating (e.g. a modal): asks only about this editor. */
  const confirmClose = useCallback((proceed: () => void) => {
    guard.confirmLeave(proceed, [regId]);
  }, [guard, regId]);

  /** Leaving the page programmatically (Cancel / redirect after save): full navigation guard. */
  const confirmNavigate = useCallback((proceed: () => void) => {
    guard.confirmLeave(proceed);
  }, [guard]);

  useEffect(() => {
    if (!o.enabled) return;
    return guard.register(regId, { isDirty: isDirtyNow, saveDraft, label: o.label });
  }, [o.enabled, guard, regId, isDirtyNow, saveDraft, o.label]);

  const recordChangedSinceDraft = Boolean(offered && o.baseVersion && offered.baseVersion && offered.baseVersion !== o.baseVersion);

  return useMemo(() => ({
    status, error, dirty, serverDraft, offered, localBackup, recordChangedSinceDraft,
    isNew: o.entityKey === 'new',
    saveDraft, reloadDraft, restore, dismissOffer, dismissLocal, deleteServerDraft, clearAfterSave, confirmClose, confirmNavigate, resetBaseline,
  }), [status, error, dirty, serverDraft, offered, localBackup, recordChangedSinceDraft, o.entityKey, saveDraft, reloadDraft, restore, dismissOffer, dismissLocal, deleteServerDraft, clearAfterSave, confirmClose, confirmNavigate, resetBaseline]);
}

export type AdminDraftApi = ReturnType<typeof useAdminDraft>;
