'use client';

import React, { useEffect, useState } from 'react';
import { Download, FileSpreadsheet, Upload } from 'lucide-react';
import { PageHeader } from '@/components/admin/ui/PageHeader';
import { apiClient } from '@/lib/apiClient';
import { useAuth } from '@/contexts/AuthContext';
import { canAdmin } from '@/lib/auth/adminAccess';
import { StudentImportPanel } from '@/components/admin/StudentImportPanel';

interface ImportResult {
  success: boolean;
  mode: 'preview' | 'commit';
  totalRows: number;
  validRows: number;
  invalidRows: number;
  errors: Array<{ row: number; line: number; error: string }>;
  written: boolean;
  createdCount: number;
  message: string;
  error?: string;
  columnErrors?: { unknownColumns: string[]; duplicateColumns: string[]; missingRequiredColumns: string[] };
}

async function downloadFrom(url: string, fallbackName: string) {
  const res = await apiClient(url);
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    throw new Error(j.error || 'Download failed.');
  }
  const blob = await res.blob();
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') || '')?.[1] || fallbackName;
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

export default function AdminDataTransferPage() {
  const { user } = useAuth();
  const canImportQuestions = canAdmin(user?.permissions, 'QUESTIONS', 'create');
  const [datasets, setDatasets] = useState<Array<{ key: string; title: string }>>([]);
  const [fileName, setFileName] = useState('');
  const [csv, setCsv] = useState('');
  const [previewedCsv, setPreviewedCsv] = useState<string | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const res = await apiClient('/api/admin/data-transfer/export');
        const j = await res.json().catch(() => ({}));
        if (res.ok && j.success) setDatasets(j.datasets || []);
      } catch {
        setDatasets([]);
      }
    })();
  }, []);

  const onFile = async (f: File | undefined) => {
    setResult(null);
    setPreviewedCsv(null);
    setError(null);
    if (!f) { setCsv(''); setFileName(''); return; }
    if (!/\.csv$/i.test(f.name)) { setError('Choose a .csv file. In Excel use File → Save As → CSV UTF-8.'); setCsv(''); setFileName(''); return; }
    if (f.size > 2 * 1024 * 1024) { setError('The file is larger than 2 MB. Split it into smaller files.'); return; }
    setFileName(f.name);
    setCsv(await f.text());
  };

  const run = async (mode: 'preview' | 'commit') => {
    setBusy(mode);
    setError(null);
    try {
      const res = await apiClient('/api/admin/questions/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ csv, mode }) });
      const j = (await res.json().catch(() => ({}))) as ImportResult;
      if (res.status === 403 || res.status === 401) throw new Error(j.error || 'Not permitted.');
      setResult(j);
      if (mode === 'preview') setPreviewedCsv(j.success ? csv : null);
      if (mode === 'commit' && j.written) setPreviewedCsv(null);
    } catch (e: any) {
      setError(e.message || 'Import failed.');
    } finally {
      setBusy(null);
    }
  };

  const download = async (url: string, name: string, key: string) => {
    setBusy(key);
    setError(null);
    try { await downloadFrom(url, name); } catch (e: any) { setError(e.message); } finally { setBusy(null); }
  };

  const btn = 'px-3 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50';

  return (
    <div className="space-y-5">
      <PageHeader title="Import & Export" description="Bulk-import questions from CSV and export records you are allowed to view. Files are CSV (UTF-8) and open in Excel." breadcrumbs={[{ label: 'Dashboard', href: '/admin/dashboard' }, { label: 'Import & Export' }]} />

      {error && <div role="alert" className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold">{error}</div>}

      {canImportQuestions && (
        <section aria-labelledby="qi-title" className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
          <div>
            <h2 id="qi-title" className="text-sm font-bold text-slate-900">Question Bank import</h2>
            <p className="text-xs text-slate-600 mt-1">
              Import is all-or-nothing: if any row has an error, nothing is imported and every problem row is listed.
              Use IDs from the hierarchy reference for courseId, subjectId, chapterId and topicId.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={`${btn} border border-slate-200 bg-white text-slate-700 hover:bg-slate-50`} disabled={busy !== null} onClick={() => download('/api/admin/questions/import', '10q-question-import-template.csv', 'tpl')}>
              <Download className="w-4 h-4" aria-hidden="true" /> Template
            </button>
            <button type="button" className={`${btn} border border-slate-200 bg-white text-slate-700 hover:bg-slate-50`} disabled={busy !== null} onClick={() => download('/api/admin/data-transfer/export?dataset=hierarchy', '10q-hierarchy.csv', 'hier')}>
              <Download className="w-4 h-4" aria-hidden="true" /> Hierarchy reference (IDs)
            </button>
          </div>

          <div className="flex flex-col sm:flex-row gap-3 sm:items-center">
            <label className="text-xs font-bold text-slate-700 flex-1 min-w-0">
              <span className="block mb-1">CSV file</span>
              <input type="file" accept=".csv,text/csv" onChange={(e) => onFile(e.target.files?.[0])} className="block w-full text-xs text-slate-700 file:mr-3 file:px-3 file:py-2 file:rounded-xl file:border-0 file:bg-slate-100 file:font-bold" />
            </label>
            <div className="flex gap-2">
              <button type="button" className={`${btn} border border-indigo-200 bg-indigo-50 text-indigo-800 hover:bg-indigo-100`} disabled={!csv || busy !== null} onClick={() => run('preview')}>
                <FileSpreadsheet className="w-4 h-4" aria-hidden="true" /> {busy === 'preview' ? 'Checking…' : 'Preview'}
              </button>
              <button type="button" className={`${btn} bg-indigo-600 text-white hover:bg-indigo-700`} disabled={!csv || previewedCsv !== csv || busy !== null} onClick={() => run('commit')} title={previewedCsv !== csv ? 'Preview the file without errors first' : undefined}>
                <Upload className="w-4 h-4" aria-hidden="true" /> {busy === 'commit' ? 'Importing…' : 'Import'}
              </button>
            </div>
          </div>
          {fileName && <p className="text-[11px] text-slate-500">Selected: {fileName}</p>}

          {result && (
            <div className="space-y-3" aria-live="polite">
              {result.columnErrors ? (
                <div role="alert" className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs space-y-1">
                  <p className="font-bold">{result.error}</p>
                  {result.columnErrors.missingRequiredColumns.length > 0 && <p>Missing required: {result.columnErrors.missingRequiredColumns.join(', ')}</p>}
                  {result.columnErrors.unknownColumns.length > 0 && <p>Not recognised: {result.columnErrors.unknownColumns.join(', ')}</p>}
                  {result.columnErrors.duplicateColumns.length > 0 && <p>Repeated: {result.columnErrors.duplicateColumns.join(', ')}</p>}
                </div>
              ) : result.error && result.totalRows === undefined ? (
                <div role="alert" className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-bold">{result.error}</div>
              ) : (
                <>
                  <div className={`p-3 rounded-xl border text-xs font-semibold ${result.success ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-amber-50 border-amber-200 text-amber-900'}`} role="status">
                    {result.message}
                  </div>
                  <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    {[['Rows in file', result.totalRows], ['Valid rows', result.validRows], ['Rows with errors', result.invalidRows], ['Imported', result.createdCount]].map(([k, v]) => (
                      <div key={String(k)} className="p-3 rounded-xl border border-slate-200 bg-slate-50"><dt className="text-slate-500 font-bold">{k}</dt><dd className="text-lg font-black text-slate-900">{v}</dd></div>
                    ))}
                  </dl>
                  {result.errors.length > 0 && (
                    <div className="relative overflow-x-auto border border-slate-200 rounded-xl max-h-80 overflow-y-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-slate-50 text-[11px] font-bold text-slate-600 uppercase tracking-wider sticky top-0">
                          <tr><th scope="col" className="py-2 px-3">Spreadsheet line</th><th scope="col" className="py-2 px-3">Problem</th></tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {result.errors.map((e, i) => <tr key={i}><td className="py-2 px-3 font-mono whitespace-nowrap">{e.line || '—'}</td><td className="py-2 px-3 text-slate-800">{e.error}</td></tr>)}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </section>
      )}

      {canAdmin(user?.permissions, 'STUDENTS', 'read') && (
        <StudentImportPanel
          canImport={canAdmin(user?.permissions, 'STUDENTS', 'create')}
          canResend={canAdmin(user?.permissions, 'STUDENTS', 'create')}
          canTestEmail={canAdmin(user?.permissions, 'SETTINGS', 'update')}
        />
      )}

      <section aria-labelledby="ex-title" className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
        <h2 id="ex-title" className="text-sm font-bold text-slate-900">Export</h2>
        <p className="text-xs text-slate-600">Only datasets your role can view are listed. Exports of student data are recorded in the audit log.</p>
        {datasets.length === 0 ? (
          <p className="text-xs text-slate-500">No datasets are available for your role.</p>
        ) : (
          <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {datasets.map((d) => (
              <li key={d.key} className="flex items-center justify-between gap-3 p-3 rounded-xl border border-slate-200 min-w-0">
                <span className="text-xs font-bold text-slate-800 truncate" title={d.title}>{d.title}</span>
                <button type="button" className={`${btn} border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 shrink-0`} disabled={busy !== null} onClick={() => download(`/api/admin/data-transfer/export?dataset=${d.key}`, `10q-${d.key}.csv`, `ex-${d.key}`)}>
                  <Download className="w-4 h-4" aria-hidden="true" /> {busy === `ex-${d.key}` ? '…' : 'CSV'}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
