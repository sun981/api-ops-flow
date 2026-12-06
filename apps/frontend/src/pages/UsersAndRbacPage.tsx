import { useCallback, useEffect, useState } from 'react';
import { Lock, Plus, Shield, ShieldAlert, Trash2, Unlock, UserCheck, Users } from 'lucide-react';
import type { UserAccount, UserRole } from '@api-ops/shared';
import { api } from '../api/client';

interface UsersAndRbacPageProps {
  authEnabled: boolean;
  currentUser: UserAccount | null;
  onAuthChanged: (enabled: boolean) => void;
}

const ROLE_BADGES: Record<UserRole, string> = {
  admin: 'border-rose-500/40 bg-rose-500/15 text-rose-300',
  builder: 'border-indigo-500/40 bg-indigo-500/15 text-indigo-300',
  operator: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
};

export function UsersAndRbacPage({
  authEnabled,
  currentUser,
  onAuthChanged,
}: UsersAndRbacPageProps) {
  const [users, setUsers] = useState<UserAccount[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [newUsername, setNewUsername] = useState('');
  const [newDisplayName, setNewDisplayName] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<UserRole>('operator');
  const [creating, setCreating] = useState(false);
  const [confirmEnableAuth, setConfirmEnableAuth] = useState(false);
  const [confirmDeleteUserId, setConfirmDeleteUserId] = useState<string | null>(null);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await api.listUsers();
      setUsers(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  const handleToggleAuth = async () => {
    const next = !authEnabled;
    if (next && !confirmEnableAuth) {
      setConfirmEnableAuth(true);
      return;
    }
    setConfirmEnableAuth(false);
    setError(null);
    try {
      await api.setAuthEnabled(next);
      onAuthChanged(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCreate = async () => {
    if (!newUsername.trim() || !newPassword.trim()) return;
    setCreating(true);
    setError(null);
    try {
      await api.createUser({
        username: newUsername.trim(),
        displayName: newDisplayName.trim() || newUsername.trim(),
        password: newPassword,
        role: newRole,
      });
      setNewUsername('');
      setNewDisplayName('');
      setNewPassword('');
      setNewRole('operator');
      await loadUsers();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  };

  const handleChangeRole = async (u: UserAccount, role: UserRole) => {
    setError(null);
    try {
      await api.updateUser(u.id, { role });
      await loadUsers();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleToggleActive = async (u: UserAccount) => {
    setError(null);
    try {
      await api.updateUser(u.id, { isActive: !u.isActive });
      await loadUsers();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDelete = async (u: UserAccount) => {
    setConfirmDeleteUserId(null);
    setError(null);
    try {
      await api.deleteUser(u.id);
      await loadUsers();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-slate-950 p-6 text-xs">
      <div className="mx-auto max-w-5xl space-y-5">
        {/* Header + Global Auth Toggle */}
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-800 bg-slate-900 p-5">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-indigo-500/40 bg-indigo-500/15 text-indigo-300">
              <Users className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-base font-bold text-slate-50">Team & Role-Based Access Control (RBAC)</h1>
              <p className="text-xs text-slate-400">
                Manage operator, builder, and admin accounts. All executions record <code>triggeredBy</code> in permanent Audit Logs.
              </p>
            </div>
          </div>

          {confirmEnableAuth ? (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void handleToggleAuth()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-500"
              >
                <Lock className="h-3.5 w-3.5" /> Confirm Enforce Login
              </button>
              <button
                type="button"
                onClick={() => setConfirmEnableAuth(false)}
                className="rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs text-slate-300 hover:bg-slate-700"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => void handleToggleAuth()}
              className={`inline-flex items-center gap-2 rounded-xl border px-4 py-2 text-xs font-bold transition ${
                authEnabled
                  ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                  : 'border-amber-500/50 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
              }`}
            >
              {authEnabled ? <Lock className="h-4 w-4" /> : <Unlock className="h-4 w-4" />}
              {authEnabled ? 'Authentication: ENFORCED' : 'Authentication: OFF (Local Single-User Mode)'}
            </button>
          )}
        </div>

        {!authEnabled && (
          <div className="flex items-center gap-2.5 rounded-xl border border-amber-500/30 bg-amber-950/30 px-4 py-2.5 text-amber-200">
            <ShieldAlert className="h-4 w-4 shrink-0 text-amber-400" />
            <span>
              Auth is currently OFF for convenient local testing. Default seeded Admin credentials:{' '}
              <code className="rounded bg-slate-900 px-1.5 py-0.5 text-amber-300">admin</code> /{' '}
              <code className="rounded bg-slate-900 px-1.5 py-0.5 text-amber-300">admin1234</code> — create your team accounts below, then click <strong>Authentication</strong> to enforce login!
            </span>
          </div>
        )}

        {error && (
          <div className="rounded-xl border border-rose-500/40 bg-rose-950/60 px-4 py-2.5 text-rose-200">
            {error}
          </div>
        )}

        {/* Role Capability Matrix */}
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <div className="rounded-xl border border-rose-500/30 bg-slate-900 p-3.5">
            <div className="flex items-center gap-1.5 font-bold text-rose-300">
              <Shield className="h-3.5 w-3.5" /> Admin
            </div>
            <p className="mt-1 text-[11px] text-slate-400">
              Full control: manage users & RBAC, approve AI drafts for PROD, delete connections, configure MCP settings.
            </p>
          </div>
          <div className="rounded-xl border border-indigo-500/30 bg-slate-900 p-3.5">
            <div className="flex items-center gap-1.5 font-bold text-indigo-300">
              <UserCheck className="h-3.5 w-3.5" /> Builder
            </div>
            <p className="mt-1 text-[11px] text-slate-400">
              Create & edit workflows, connections, field mappings, custom nodes, schedules, and run pipelines.
            </p>
          </div>
          <div className="rounded-xl border border-emerald-500/30 bg-slate-900 p-3.5">
            <div className="flex items-center gap-1.5 font-bold text-emerald-300">
              <Users className="h-3.5 w-3.5" /> Operator
            </div>
            <p className="mt-1 text-[11px] text-slate-400">
              Safe Run-Only operations: view workflows, upload Excel files, run/stop/retry executions, and export reports.
            </p>
          </div>
        </div>

        {/* Create User Form */}
        <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
          <div className="mb-3 text-xs font-bold uppercase tracking-wider text-slate-300">
            Add Team Member
          </div>
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-5">
            <input
              value={newUsername}
              onChange={(e) => setNewUsername(e.target.value)}
              placeholder="Username (e.g. ops_somchai)"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-slate-100 outline-none focus:border-indigo-500"
            />
            <input
              value={newDisplayName}
              onChange={(e) => setNewDisplayName(e.target.value)}
              placeholder="Display Name"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-slate-100 outline-none focus:border-indigo-500"
            />
            <input
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="Password (min 4 chars)"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-slate-100 outline-none focus:border-indigo-500"
            />
            <select
              value={newRole}
              onChange={(e) => setNewRole(e.target.value as UserRole)}
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-slate-100"
            >
              <option value="operator">Operator (Run-Only)</option>
              <option value="builder">Builder</option>
              <option value="admin">Admin</option>
            </select>
            <button
              type="button"
              disabled={creating || !newUsername.trim() || newPassword.length < 4}
              onClick={() => void handleCreate()}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 font-bold text-white hover:bg-indigo-500 disabled:opacity-45"
            >
              <Plus className="h-3.5 w-3.5" /> Add User
            </button>
          </div>
        </div>

        {/* Users Table */}
        <div className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-950 text-[10px] uppercase tracking-wider text-slate-400">
              <tr>
                <th className="px-4 py-2.5">Username</th>
                <th className="px-4 py-2.5">Display Name</th>
                <th className="px-4 py-2.5">Role</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {loading ? (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-center text-slate-500">
                    Loading team members...
                  </td>
                </tr>
              ) : (
                users.map((u) => (
                  <tr key={u.id} className="hover:bg-slate-800/40">
                    <td className="px-4 py-2.5 font-mono font-semibold text-slate-50">
                      {u.username}
                      {currentUser?.id === u.id && (
                        <span className="ml-1.5 rounded bg-indigo-500/20 px-1.5 py-0.5 text-[9px] text-indigo-300">
                          YOU
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-slate-300">{u.displayName}</td>
                    <td className="px-4 py-2.5">
                      <select
                        value={u.role}
                        onChange={(e) => void handleChangeRole(u, e.target.value as UserRole)}
                        className={`rounded-lg border px-2 py-1 text-[11px] font-semibold ${ROLE_BADGES[u.role]}`}
                      >
                        <option value="admin" className="bg-slate-900 text-slate-100">
                          admin
                        </option>
                        <option value="builder" className="bg-slate-900 text-slate-100">
                          builder
                        </option>
                        <option value="operator" className="bg-slate-900 text-slate-100">
                          operator
                        </option>
                      </select>
                    </td>
                    <td className="px-4 py-2.5">
                      <button
                        type="button"
                        onClick={() => void handleToggleActive(u)}
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                          u.isActive
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'bg-slate-800 text-slate-500'
                        }`}
                      >
                        {u.isActive ? 'Active' : 'Disabled'}
                      </button>
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      {confirmDeleteUserId === u.id ? (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => void handleDelete(u)}
                            className="rounded bg-rose-600 px-2 py-0.5 text-[10px] font-bold text-white hover:bg-rose-500"
                          >
                            Delete?
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteUserId(null)}
                            className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300 hover:bg-slate-700"
                          >
                            ✕
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={currentUser?.id === u.id}
                          onClick={() => setConfirmDeleteUserId(u.id)}
                          className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-rose-400 disabled:opacity-30"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
