'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { Shield, UserCheck, UserX, Plus, CheckCircle2, XCircle, X } from 'lucide-react';
import { LoadingSpinner } from '@/components/admin/ui/LoadingSpinner';
import { apiClient } from '@/lib/apiClient';

type Perms = Record<string, string[]>;

interface AdminUser {
  id: number;
  fullName: string;
  email: string;
  mobileNumber?: string | null;
  adminRole: string | null;
  adminRoleLabel: string;
  isActive: boolean;
  activeSessionsCount: number;
  lastSessionAt: string | null;
  createdAt: string;
  permissions: Perms;
}

interface RoleOption {
  value: string;
  label: string;
  description: string;
  permissions: Perms;
}

const EMPTY_FORM = { fullName: '', email: '', password: '', mobileNumber: '', adminRole: '' };

export default function AdminRolesPage() {
  const [admins, setAdmins] = useState<AdminUser[]>([]);
  const [roles, setRoles] = useState<RoleOption[]>([]);
  const [currentUserId, setCurrentUserId] = useState<number | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [formData, setFormData] = useState(EMPTY_FORM);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const fetchAdmins = useCallback(async () => {
    setIsLoading(true);
    setLoadError(null);
    try {
      const res = await apiClient('/api/admin/roles');
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.success) throw new Error(j.error || 'Could not load administrators.');
      setAdmins(j.data || []);
      setRoles(j.roles || []);
      setCurrentUserId(j.currentUserId ?? null);
    } catch (err: any) {
      setLoadError(err.message || 'Could not load administrators.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchAdmins();
  }, [fetchAdmins]);

  const update = async (a: AdminUser, patch: Record<string, unknown>, successText: string) => {
    setBusyId(a.id);
    setNotice(null);
    try {
      const res = await apiClient('/api/admin/roles', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: a.id, ...patch }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) throw new Error(json.error || 'Failed to update the administrator.');
      setNotice({ kind: 'success', text: successText + (json.sessionsRevoked ? ` ${json.sessionsRevoked} active session(s) were signed out.` : '') });
      await fetchAdmins();
    } catch (err: any) {
      setNotice({ kind: 'error', text: err.message || 'Failed to update the administrator.' });
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleStatus = (a: AdminUser) => {
    const verb = a.isActive ? 'deactivate' : 'reactivate';
    if (!window.confirm(`Are you sure you want to ${verb} ${a.fullName}?${a.isActive ? ' They will be signed out immediately.' : ''}`)) return;
    update(a, { isActive: !a.isActive }, `${a.fullName} was ${a.isActive ? 'deactivated' : 'reactivated'}.`);
  };

  const handleRoleChange = (a: AdminUser, adminRole: string) => {
    if (adminRole === a.adminRole) return;
    const label = roles.find((r) => r.value === adminRole)?.label || adminRole;
    if (!window.confirm(`Change ${a.fullName}'s role to ${label}? They will be signed out so the new permissions apply.`)) return;
    update(a, { adminRole }, `${a.fullName} is now ${label}.`);
  };

  const handleCreateAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!formData.adminRole) {
      setFormError('Choose a role for the new administrator.');
      return;
    }
    setIsSubmitting(true);
    try {
      const res = await apiClient('/api/admin/roles', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(formData),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) throw new Error(json.error || 'Failed to create administrator.');
      setIsModalOpen(false);
      setFormData(EMPTY_FORM);
      setNotice({ kind: 'success', text: `Administrator ${json.data?.email || ''} created.` });
      await fetchAdmins();
    } catch (err: any) {
      setFormError(err.message || 'Failed to create administrator.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const input = 'w-full px-3.5 py-2 border border-slate-200 rounded-xl font-medium focus:ring-2 focus:ring-indigo-500 focus:outline-none';

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-black uppercase tracking-wider text-indigo-600">Access Control & Staff</span>
            <span className="text-slate-300">•</span>
            <span className="text-xs text-slate-500 font-semibold">{admins.length} Administrators</span>
          </div>
          <h1 className="text-2xl font-black text-slate-900 tracking-tight flex items-center gap-2.5">
            <Shield className="w-6 h-6 text-indigo-600" />
            <span>Admin Roles & Permissions</span>
          </h1>
        </div>
        <button
          onClick={() => { setFormError(null); setFormData(EMPTY_FORM); setIsModalOpen(true); }}
          className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs shadow-xs transition-all flex items-center gap-2 cursor-pointer self-start sm:self-auto"
        >
          <Plus className="w-4 h-4" />
          <span>Add Administrator</span>
        </button>
      </div>

      {notice && (
        <div role={notice.kind === 'error' ? 'alert' : 'status'} className={`p-3 rounded-xl border text-xs font-semibold ${notice.kind === 'error' ? 'bg-rose-50 border-rose-200 text-rose-700' : 'bg-emerald-50 border-emerald-200 text-emerald-800'}`}>
          {notice.text}
        </div>
      )}

      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        {isLoading ? (
          <div className="p-12 text-center">
            <LoadingSpinner size="lg" />
            <p className="text-xs font-semibold text-slate-500 mt-2">Loading administrators...</p>
          </div>
        ) : loadError ? (
          <div role="alert" className="p-8 text-center text-sm text-rose-700">{loadError}</div>
        ) : admins.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">No administrator accounts found.</div>
        ) : (
          <div className="relative overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-600 uppercase tracking-wider">
                <tr>
                  <th scope="col" className="py-3 px-4">Administrator</th>
                  <th scope="col" className="py-3 px-4">Contact</th>
                  <th scope="col" className="py-3 px-4">Role</th>
                  <th scope="col" className="py-3 px-4">Active Sessions</th>
                  <th scope="col" className="py-3 px-4">Status</th>
                  <th scope="col" className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-medium text-slate-700">
                {admins.map((a) => {
                  const isSelf = a.id === currentUserId;
                  return (
                    <tr key={a.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-3">
                          <div className="w-8 h-8 rounded-xl bg-indigo-600 text-white font-black text-xs flex items-center justify-center" aria-hidden="true">
                            {a.fullName.slice(0, 2).toUpperCase()}
                          </div>
                          <div>
                            <div className="font-bold text-slate-900">{a.fullName}{isSelf && <span className="ml-1.5 text-[10px] text-indigo-600">(you)</span>}</div>
                            <div className="text-[10px] text-slate-400 font-mono">ID: #{a.id}</div>
                          </div>
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-slate-600">
                        <div>{a.email}</div>
                        {a.mobileNumber && <div className="text-[10px] text-slate-400 mt-0.5">{a.mobileNumber}</div>}
                      </td>
                      <td className="py-3.5 px-4">
                        <label className="sr-only" htmlFor={`role-${a.id}`}>Role for {a.fullName}</label>
                        <select
                          id={`role-${a.id}`}
                          value={a.adminRole || ''}
                          disabled={isSelf || busyId === a.id}
                          title={isSelf ? 'You cannot change your own role' : undefined}
                          onChange={(e) => handleRoleChange(a, e.target.value)}
                          className="px-2 py-1 rounded-lg border border-indigo-100 bg-indigo-50 text-indigo-800 text-[11px] font-bold disabled:opacity-70"
                        >
                          {!a.adminRole && <option value="">Unassigned</option>}
                          {roles.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
                        </select>
                      </td>
                      <td className="py-3.5 px-4 font-mono">
                        {a.activeSessionsCount > 0 ? <span className="text-emerald-600 font-bold">{a.activeSessionsCount} active</span> : <span className="text-slate-400">None</span>}
                      </td>
                      <td className="py-3.5 px-4">
                        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border ${a.isActive ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-rose-50 text-rose-700 border-rose-200'}`}>
                          {a.isActive ? <CheckCircle2 className="w-3 h-3 text-emerald-600" /> : <XCircle className="w-3 h-3 text-rose-600" />}
                          <span>{a.isActive ? 'Active' : 'Deactivated'}</span>
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-right">
                        <button
                          onClick={() => handleToggleStatus(a)}
                          disabled={isSelf || busyId === a.id}
                          className={`p-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${a.isActive ? 'text-slate-400 hover:text-rose-600 hover:bg-rose-50' : 'text-slate-400 hover:text-emerald-600 hover:bg-emerald-50'}`}
                          title={isSelf ? 'You cannot deactivate your own account' : a.isActive ? 'Deactivate account' : 'Reactivate account'}
                          aria-label={`${a.isActive ? 'Deactivate' : 'Reactivate'} ${a.fullName}`}
                        >
                          {a.isActive ? <UserX className="w-3.5 h-3.5" /> : <UserCheck className="w-3.5 h-3.5" />}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {roles.length > 0 && (
        <section aria-labelledby="role-reference" className="bg-white rounded-2xl border border-slate-200 shadow-xs p-5 space-y-4">
          <h2 id="role-reference" className="text-sm font-black text-slate-900">What each role can do</h2>
          <p className="text-xs text-slate-500">Enforced on the server for every admin API. Navigation only shows modules a role can read.</p>
          <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
            {roles.map((r) => (
              <div key={r.value} className="rounded-xl border border-slate-200 p-4 space-y-2">
                <div className="font-bold text-slate-900 text-sm">{r.label}</div>
                <p className="text-xs text-slate-600">{r.description}</p>
                <ul className="flex flex-wrap gap-1">
                  {Object.entries(r.permissions).map(([m, acts]) => (
                    <li key={m} className="px-1.5 py-0.5 rounded bg-slate-100 text-[10px] font-semibold text-slate-600" title={acts.join(', ')}>
                      {m.replace(/_/g, ' ').toLowerCase()} · {acts.length === 4 ? 'full' : acts.join('/')}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </section>
      )}

      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-xs" role="dialog" aria-modal="true" aria-labelledby="create-admin-title">
          <div className="bg-white w-full max-w-md rounded-3xl border border-slate-200 shadow-2xl p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 id="create-admin-title" className="text-base font-black text-slate-900">Add Administrator</h3>
              <button onClick={() => setIsModalOpen(false)} className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100" aria-label="Close">
                <X className="w-5 h-5" />
              </button>
            </div>

            {formError && <div role="alert" className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold">{formError}</div>}

            <form onSubmit={handleCreateAdmin} className="space-y-3.5 text-xs">
              <div>
                <label htmlFor="adm-name" className="block font-bold text-slate-700 mb-1">Full Name *</label>
                <input id="adm-name" type="text" required maxLength={100} value={formData.fullName} onChange={(e) => setFormData({ ...formData, fullName: e.target.value })} className={input} />
              </div>
              <div>
                <label htmlFor="adm-email" className="block font-bold text-slate-700 mb-1">Email Address *</label>
                <input id="adm-email" type="email" required maxLength={254} value={formData.email} onChange={(e) => setFormData({ ...formData, email: e.target.value })} className={`${input} font-mono`} />
              </div>
              <div>
                <label htmlFor="adm-role" className="block font-bold text-slate-700 mb-1">Role *</label>
                <select id="adm-role" required value={formData.adminRole} onChange={(e) => setFormData({ ...formData, adminRole: e.target.value })} className={input}>
                  <option value="">Choose a role…</option>
                  {roles.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
                </select>
                {formData.adminRole && <p className="mt-1 text-[11px] text-slate-500">{roles.find((r) => r.value === formData.adminRole)?.description}</p>}
              </div>
              <div>
                <label htmlFor="adm-pass" className="block font-bold text-slate-700 mb-1">Temporary Password * (8+ characters, a letter and a number)</label>
                <input id="adm-pass" type="password" required minLength={8} maxLength={128} autoComplete="new-password" value={formData.password} onChange={(e) => setFormData({ ...formData, password: e.target.value })} className={`${input} font-mono`} />
              </div>
              <div>
                <label htmlFor="adm-mobile" className="block font-bold text-slate-700 mb-1">Mobile Number (optional)</label>
                <input id="adm-mobile" type="tel" maxLength={20} value={formData.mobileNumber} onChange={(e) => setFormData({ ...formData, mobileNumber: e.target.value })} className={input} />
              </div>
              <div className="pt-3 border-t border-slate-100 flex items-center justify-end gap-2.5">
                <button type="button" onClick={() => setIsModalOpen(false)} className="px-4 py-2 rounded-xl border border-slate-200 text-slate-600 font-bold">Cancel</button>
                <button type="submit" disabled={isSubmitting} className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold flex items-center gap-1.5 shadow-xs disabled:opacity-50">
                  {isSubmitting && <LoadingSpinner size="sm" />}
                  <span>Create Administrator</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
