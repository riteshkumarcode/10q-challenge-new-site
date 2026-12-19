'use client';
// ==============================================================================
// ReorderList — server-authoritative ordering for any scope of /api/admin/ordering.
// Move up / down, drag and drop (mouse) or type a position, then Save. Nothing is stored in the
// browser: the list is always loaded from the server, saved with the version it was based on, and
// replaced by the server's persisted order (409 = someone else changed it; the newest order is
// shown and nothing is overwritten). Unsaved reordering counts as unsaved changes for the guard.
// ==============================================================================
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, GripVertical, Loader2, RotateCcw, Save } from 'lucide-react';
import { apiClient } from '@/lib/apiClient';
import { useUnsavedGuard } from '@/components/admin/drafts/UnsavedChangesProvider';

export interface OrderItem {
  key: string;
  label: string;
  detail?: string;
  displayOrder: number;
}

interface Props {
  scope: string;
  context?: Record<string, string | number | undefined | null>;
  title?: string;
  emptyText?: string;
  /** Called with the persisted order after a successful save. */
  onSaved?: (items: OrderItem[]) => void;
  /** Bump to force a reload (e.g. after an item was added elsewhere on the page). */
  reloadToken?: number;
  className?: string;
}

const qs = (o: Record<string, unknown>) =>
  Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join('&');

export function ReorderList({ scope, context = {}, title, emptyText = 'Nothing to order here yet.', onSaved, reloadToken = 0, className = '' }: Props) {
  const guard = useUnsavedGuard();
  const regId = useId();
  const [items, setItems] = useState<OrderItem[]>([]);
  const [saved, setSaved] = useState<OrderItem[]>([]);
  const [version, setVersion] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err' | 'warn'; text: string } | null>(null);
  const dragFrom = useRef<number | null>(null);
  const ctxKey = qs(context as Record<string, unknown>);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const savedRef = useRef(saved);
  savedRef.current = saved;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiClient(`/api/admin/ordering?${qs({ scope, ...(context as any) })}`, { cache: 'no-store' });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.success) throw new Error(j.error || `HTTP ${res.status}`);
      setItems(j.items);
      setSaved(j.items);
      setVersion(j.version);
    } catch (e: any) {
      setMsg({ kind: 'err', text: `The order could not be loaded: ${e?.message || 'network error'}` });
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, ctxKey]);

  useEffect(() => { void load(); }, [load, reloadToken]);

  const dirty = items.map((i) => i.key).join('|') !== saved.map((i) => i.key).join('|');

  const save = useCallback(async (): Promise<boolean> => {
    setSaving(true);
    setMsg(null);
    try {
      const res = await apiClient('/api/admin/ordering', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope, context, orderedKeys: itemsRef.current.map((i) => i.key), version }),
      });
      const j = await res.json().catch(() => ({}));
      if (res.status === 409 && Array.isArray(j.items)) {
        setItems(j.items);
        setSaved(j.items);
        setVersion(j.version);
        setMsg({ kind: 'warn', text: j.error || 'Someone else changed this order. The newest order is shown; nothing was overwritten.' });
        return false;
      }
      if (!res.ok || !j.success) {
        setMsg({ kind: 'err', text: j.error || `The order was not saved (HTTP ${res.status}).` });
        return false;
      }
      setItems(j.items);
      setSaved(j.items);
      setVersion(j.version);
      setMsg({ kind: 'ok', text: 'Order saved.' });
      onSaved?.(j.items);
      return true;
    } catch {
      setMsg({ kind: 'err', text: typeof navigator !== 'undefined' && navigator.onLine === false ? 'You are offline: the order was NOT saved.' : 'Network error: the order was NOT saved.' });
      return false;
    } finally {
      setSaving(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, ctxKey, version, onSaved]);

  // Unsaved order changes are unsaved changes (Save Draft & Leave saves the order itself).
  useEffect(() => guard.register(regId, {
    isDirty: () => itemsRef.current.map((i) => i.key).join('|') !== savedRef.current.map((i) => i.key).join('|'),
    saveDraft: save,
    label: title || scope,
  }), [guard, regId, save, title, scope]);

  const move = (from: number, to: number) => {
    if (to < 0 || to >= items.length || from === to) return;
    const next = [...items];
    const [it] = next.splice(from, 1);
    next.splice(to, 0, it);
    setItems(next);
    setMsg(null);
  };

  const onPosition = (from: number, raw: string) => {
    const p = Number(raw);
    if (!Number.isInteger(p) || p < 1 || p > items.length) {
      setMsg({ kind: 'err', text: `Position must be a whole number from 1 to ${items.length}.` });
      return;
    }
    move(from, p - 1);
  };

  return (
    <section className={`rounded-2xl border border-slate-200 bg-white ${className}`} aria-label={title || 'Order'} data-reorder-scope={scope}>
      <header className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-slate-100">
        <div className="min-w-0">
          {title && <h3 className="text-sm font-black text-slate-900">{title}</h3>}
          <p className="text-[11px] text-slate-500">Use the arrows, drag the handle, or type a position. Changes apply after Save.</p>
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={() => { setItems(saved); setMsg(null); }} disabled={!dirty || saving} className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-bold text-slate-700 disabled:opacity-40">
            <RotateCcw size={13} aria-hidden="true" /> Reset
          </button>
          <button type="button" onClick={() => void save()} disabled={!dirty || saving} className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-indigo-700 text-white text-xs font-bold disabled:opacity-40" data-testid="reorder-save">
            {saving ? <Loader2 size={13} className="animate-spin" aria-hidden="true" /> : <Save size={13} aria-hidden="true" />} Save order
          </button>
        </div>
      </header>
      {msg && (
        <p role={msg.kind === 'ok' ? 'status' : 'alert'} className={`mx-4 mt-3 rounded-lg px-3 py-2 text-xs font-semibold ${msg.kind === 'ok' ? 'bg-emerald-50 text-emerald-800' : msg.kind === 'warn' ? 'bg-amber-50 text-amber-900' : 'bg-rose-50 text-rose-800'}`}>{msg.text}</p>
      )}
      {loading ? (
        <p className="p-4 text-xs text-slate-500 flex items-center gap-2"><Loader2 size={14} className="animate-spin" aria-hidden="true" /> Loading order…</p>
      ) : items.length === 0 ? (
        <p className="p-4 text-xs text-slate-500">{emptyText}</p>
      ) : (
        <ol className="p-2 space-y-1">
          {items.map((it, i) => (
            <li
              key={it.key}
              draggable
              onDragStart={(e) => { dragFrom.current = i; e.dataTransfer.effectAllowed = 'move'; }}
              onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; }}
              onDrop={(e) => { e.preventDefault(); if (dragFrom.current !== null) move(dragFrom.current, i); dragFrom.current = null; }}
              className="flex items-center gap-2 rounded-xl border border-slate-100 bg-slate-50/60 px-2 py-1.5"
              data-order-key={it.key}
            >
              <GripVertical size={16} className="text-slate-400 cursor-grab shrink-0 hidden sm:block" aria-hidden="true" />
              <input
                key={`${it.key}-${i}`}
                aria-label={`Position of ${it.label}`}
                defaultValue={i + 1}
                inputMode="numeric"
                onBlur={(e) => { if (e.target.value !== String(i + 1)) onPosition(i, e.target.value); }}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); (e.target as HTMLInputElement).blur(); } }}
                className="w-11 shrink-0 rounded-lg border border-slate-300 bg-white px-1.5 py-1 text-center text-xs font-bold"
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-slate-900">{it.label}</span>
                {it.detail && <span className="block truncate text-[11px] text-slate-500">{it.detail}</span>}
              </span>
              <button type="button" onClick={() => move(i, i - 1)} disabled={i === 0} aria-label={`Move ${it.label} up`} className="p-1.5 rounded-lg border border-slate-200 bg-white disabled:opacity-30"><ArrowUp size={14} aria-hidden="true" /></button>
              <button type="button" onClick={() => move(i, i + 1)} disabled={i === items.length - 1} aria-label={`Move ${it.label} down`} className="p-1.5 rounded-lg border border-slate-200 bg-white disabled:opacity-30"><ArrowDown size={14} aria-hidden="true" /></button>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
