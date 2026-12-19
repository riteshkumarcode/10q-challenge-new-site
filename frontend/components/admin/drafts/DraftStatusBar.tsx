'use client';
// Draft status strip for an admin editor: what state the form is in, where it is saved, and the
// draft actions. Never says "saved" unless the server confirmed the draft save.
import React from 'react';
import { CheckCircle2, CloudOff, FileClock, Loader2, RotateCcw, Save, ShieldAlert, Trash2 } from 'lucide-react';
import type { AdminDraftApi } from './useAdminDraft';

interface Props {
  draft: AdminDraftApi;
  /** The record exists and is live (published / active) — editing it does not change it until saved. */
  isPublished?: boolean;
  className?: string;
}

const fmt = (iso?: string | null) => {
  if (!iso) return '';
  try { return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }); } catch { return iso; }
};

export function DraftStatusBar({ draft, isPublished, className = '' }: Props) {
  const { status, error, serverDraft, offered, localBackup, recordChangedSinceDraft, isNew } = draft;

  let tone = 'bg-slate-50 border-slate-200 text-slate-700';
  let icon = <FileClock size={15} aria-hidden="true" />;
  let text: string;
  switch (status) {
    case 'saving':
      icon = <Loader2 size={15} className="animate-spin" aria-hidden="true" />;
      text = 'Saving draft to the server…';
      break;
    case 'saved':
      tone = 'bg-emerald-50 border-emerald-200 text-emerald-800';
      icon = <CheckCircle2 size={15} aria-hidden="true" />;
      text = `Draft saved on the server${serverDraft ? ` (${fmt(serverDraft.updatedAt)})` : ''}.${isNew ? ' The record itself has not been created yet.' : ' The live record is unchanged until you save it.'}`;
      break;
    case 'offline':
      tone = 'bg-rose-50 border-rose-200 text-rose-800';
      icon = <CloudOff size={15} aria-hidden="true" />;
      text = 'Offline — your changes are NOT saved to the server.';
      break;
    case 'error':
    case 'conflict':
      tone = 'bg-rose-50 border-rose-200 text-rose-800';
      icon = <ShieldAlert size={15} aria-hidden="true" />;
      text = status === 'conflict' ? 'Draft conflict — saved from another tab or device.' : 'Draft not saved.';
      break;
    case 'dirty':
      tone = 'bg-amber-50 border-amber-200 text-amber-900';
      icon = <FileClock size={15} aria-hidden="true" />;
      text = serverDraft
        ? `Saved draft (${fmt(serverDraft.updatedAt)}) with unsaved changes.`
        : isNew
          ? 'New record — not saved yet.'
          : isPublished
            ? 'Published record with unsaved changes. The live record is unchanged until you save.'
            : 'Unsaved changes.';
      break;
    default:
      text = serverDraft ? `Draft on the server (${fmt(serverDraft.updatedAt)}).` : isNew ? 'New record.' : 'No unsaved changes.';
  }

  return (
    <div className={`space-y-2 ${className}`} data-draft-status={status}>
      {offered && (
        <div role="status" className="rounded-xl border border-indigo-200 bg-indigo-50 p-3 text-xs text-indigo-900 flex flex-col sm:flex-row sm:items-center gap-2 justify-between">
          <span>
            You have a saved draft from <strong>{fmt(offered.updatedAt)}</strong>.
            {recordChangedSinceDraft && <strong className="block text-rose-700">The record was changed after this draft was saved — review before publishing.</strong>}
          </span>
          <span className="flex gap-2 shrink-0">
            <button type="button" onClick={() => draft.restore('server')} className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-indigo-700 text-white font-bold"><RotateCcw size={13} aria-hidden="true" /> Restore draft</button>
            <button type="button" onClick={draft.dismissOffer} className="px-3 py-1.5 rounded-lg border border-indigo-300 font-bold">Not now</button>
          </span>
        </div>
      )}
      {localBackup && !offered && (
        <div role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 flex flex-col sm:flex-row sm:items-center gap-2 justify-between">
          <span>This browser kept unsaved changes from <strong>{fmt(localBackup.savedAt)}</strong> that never reached the server.</span>
          <span className="flex gap-2 shrink-0">
            <button type="button" onClick={() => draft.restore('local')} className="px-3 py-1.5 rounded-lg bg-amber-600 text-white font-bold">Restore</button>
            <button type="button" onClick={draft.dismissLocal} className="px-3 py-1.5 rounded-lg border border-amber-300 font-bold">Discard copy</button>
          </span>
        </div>
      )}
      <div className={`rounded-xl border px-3 py-2 text-xs font-semibold flex flex-wrap items-center gap-2 justify-between ${tone}`}>
        <span className="flex items-center gap-1.5 min-w-0" aria-live="polite">{icon}<span>{text}</span></span>
        <span className="flex gap-2">
          {status === 'conflict' && (
            <button type="button" onClick={draft.reloadDraft} className="px-2.5 py-1 rounded-lg border border-current font-bold">Load newest draft</button>
          )}
          {serverDraft && status !== 'saving' && (
            <button type="button" onClick={() => { if (window.confirm('Delete the saved draft? The record itself is not affected.')) void draft.deleteServerDraft(); }} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-current font-bold">
              <Trash2 size={12} aria-hidden="true" /> Delete draft
            </button>
          )}
          <button type="button" onClick={() => void draft.saveDraft()} disabled={status === 'saving' || (!draft.dirty && status !== 'error' && status !== 'offline')} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 text-white font-bold disabled:opacity-40">
            <Save size={12} aria-hidden="true" /> Save draft
          </button>
        </span>
      </div>
      {error && <p role="alert" className="text-xs font-semibold text-rose-700">{error}</p>}
    </div>
  );
}
