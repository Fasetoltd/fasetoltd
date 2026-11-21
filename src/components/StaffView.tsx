import React, { useEffect, useState } from 'react';
import { Check, KeyRound, Plus, ShieldCheck, Trash2, UserCheck, UserX, X } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import {
  ALL_PAGE_PERMISSIONS,
  MANAGER_DEFAULT_PERMISSIONS,
  PAGE_PERMISSION_CATALOG,
  SALESPERSON_DEFAULT_PERMISSIONS,
} from '../types/pos.ts';
import type { AuthUser, PagePermission, UserRole } from '../types/pos.ts';

interface StaffViewProps {
  currentUser: AuthUser;
  onCurrentUserUpdated?: (user: AuthUser) => void;
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
}

type RolePreset = 'salesperson' | 'manager' | 'admin';

const PERM_LABEL_MAP = new Map<PagePermission, string>(
  PAGE_PERMISSION_CATALOG.map((item) => [item.key, item.label])
);

function detectPreset(user: AuthUser): RolePreset {
  if (user.role === 'admin') return 'admin';
  if (user.roleLabel.toLowerCase().includes('manager')) return 'manager';
  return 'salesperson';
}

function defaultPermsForPreset(preset: RolePreset): PagePermission[] {
  if (preset === 'admin') return [...ALL_PAGE_PERMISSIONS];
  if (preset === 'manager') return [...MANAGER_DEFAULT_PERMISSIONS];
  return [...SALESPERSON_DEFAULT_PERMISSIONS];
}

function defaultLabelForPreset(preset: RolePreset): string {
  if (preset === 'admin') return 'Admin';
  if (preset === 'manager') return 'Manager';
  return 'Salesperson';
}

export function StaffView({ currentUser, onCurrentUserUpdated, onNotify }: StaffViewProps) {
  const actorIsFullAdmin = currentUser.role === 'admin';
  const [users, setUsers] = useState<AuthUser[]>([]);
  const [loading, setLoading] = useState(true);

  // Create Staff modal state
  const [createOpen, setCreateOpen] = useState(false);
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [createPreset, setCreatePreset] = useState<RolePreset>('salesperson');
  const [createPerms, setCreatePerms] = useState<PagePermission[]>([...SALESPERSON_DEFAULT_PERMISSIONS]);
  const [saving, setSaving] = useState(false);

  // Edit Role & Permissions modal state
  const [editingUser, setEditingUser] = useState<AuthUser | null>(null);
  const [editDisplayName, setEditDisplayName] = useState('');
  const [editPreset, setEditPreset] = useState<RolePreset>('salesperson');
  const [editRoleLabel, setEditRoleLabel] = useState('Salesperson');
  const [editPerms, setEditPerms] = useState<PagePermission[]>([]);

  // Reset Password modal state
  const [resetUser, setResetUser] = useState<AuthUser | null>(null);
  const [newPassword, setNewPassword] = useState('');

  async function loadUsers() {
    setLoading(true);
    try {
      const res = await apiRequest<{ users: AuthUser[] }>('/api/users');
      setUsers(res.users);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load staff accounts.', 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadUsers();
  }, []);

  function applyPresetToList(
    preset: RolePreset,
    setPreset: (p: RolePreset) => void,
    setPerms: (list: PagePermission[]) => void,
    setLabel?: (l: string) => void
  ) {
    setPreset(preset);
    if (setLabel) setLabel(defaultLabelForPreset(preset));
    const defaults = defaultPermsForPreset(preset);
    setPerms(
      actorIsFullAdmin
        ? defaults
        : defaults.filter((p) => p !== 'staff' && currentUser.permissions.includes(p))
    );
  }

  function togglePermissionInList(
    perm: PagePermission,
    current: PagePermission[],
    setList: (next: PagePermission[]) => void
  ) {
    const exists = current.includes(perm);
    if (exists) {
      let next = current.filter((p) => p !== perm);
      // If products view is removed, also remove manage-products
      if (perm === 'products') {
        next = next.filter((p) => p !== 'manage-products');
      }
      setList(next);
    } else {
      const next = new Set<PagePermission>(current);
      next.add(perm);
      // If manage-products is enabled, automatically ensure products view is enabled
      if (perm === 'manage-products') {
        next.add('products');
      }
      setList(Array.from(next));
    }
  }

  function openCreateModal() {
    setUsername('');
    setDisplayName('');
    setPassword('');
    applyPresetToList('salesperson', setCreatePreset, setCreatePerms);
    setCreateOpen(true);
  }

  function openEditPermissionsModal(user: AuthUser) {
    setEditingUser(user);
    setEditDisplayName(user.displayName);
    setEditPreset(detectPreset(user));
    setEditRoleLabel(user.roleLabel || (user.role === 'admin' ? 'Admin' : 'Salesperson'));
    setEditPerms(user.role === 'admin' ? [...ALL_PAGE_PERMISSIONS] : [...user.permissions]);
  }

  async function handleCreateStaff(e: React.FormEvent) {
    e.preventDefault();
    const role: UserRole = createPreset === 'admin' ? 'admin' : 'salesperson';
    if (role !== 'admin' && createPerms.length === 0) {
      onNotify('Select at least one page permission for this staff account.', 'error');
      return;
    }

    setSaving(true);
    try {
      await apiRequest('/api/users', {
        method: 'POST',
        body: {
          username,
          displayName,
          password,
          role,
          roleLabel: defaultLabelForPreset(createPreset),
          permissions: role === 'admin' ? ALL_PAGE_PERMISSIONS : createPerms,
        },
      });
      setCreateOpen(false);
      onNotify(`Created ${defaultLabelForPreset(createPreset)} account "${username}".`, 'success');
      await loadUsers();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not create user.', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleSavePermissions(e: React.FormEvent) {
    e.preventDefault();
    if (!editingUser) return;
    const role: UserRole = editPreset === 'admin' ? 'admin' : 'salesperson';
    if (role !== 'admin' && editPerms.length === 0) {
      onNotify('Select at least one page permission for this staff account.', 'error');
      return;
    }

    setSaving(true);
    try {
      const res = await apiRequest<{ user: AuthUser }>(`/api/users/${editingUser.id}`, {
        method: 'PATCH',
        body: {
          displayName: editDisplayName.trim() || editingUser.displayName,
          role,
          roleLabel: role === 'admin' ? 'Admin' : editRoleLabel.trim() || defaultLabelForPreset(editPreset),
          permissions: role === 'admin' ? ALL_PAGE_PERMISSIONS : editPerms,
        },
      });
      if (editingUser.id === currentUser.id && onCurrentUserUpdated) {
        onCurrentUserUpdated(res.user);
      }
      setEditingUser(null);
      onNotify(`Updated role & page permissions for ${res.user.displayName}.`, 'success');
      await loadUsers();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not update permissions.', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleActive(user: AuthUser) {
    try {
      await apiRequest(`/api/users/${user.id}`, {
        method: 'PATCH',
        body: { active: !user.active },
      });
      onNotify(`${user.displayName} is now ${user.active ? 'disabled' : 'active'}.`, 'success');
      await loadUsers();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not update status.', 'error');
    }
  }

  async function handleResetPassword(e: React.FormEvent) {
    e.preventDefault();
    if (!resetUser) return;
    setSaving(true);
    try {
      await apiRequest(`/api/users/${resetUser.id}`, {
        method: 'PATCH',
        body: { password: newPassword },
      });
      setResetUser(null);
      setNewPassword('');
      onNotify(`Updated password for ${resetUser.displayName}.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not reset password.', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteUser(user: AuthUser) {
    try {
      await apiRequest(`/api/users/${user.id}`, { method: 'DELETE' });
      onNotify(`Deleted user ${user.username}.`, 'success');
      await loadUsers();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not delete user.', 'error');
    }
  }

  function renderPermissionChecklist(
    preset: RolePreset,
    selected: PagePermission[],
    setSelected: (list: PagePermission[]) => void
  ) {
    const isAdminPreset = preset === 'admin';
    const posItems = PAGE_PERMISSION_CATALOG.filter((p) => p.group === 'pos');
    const mgmtItems = PAGE_PERMISSION_CATALOG.filter((p) => p.group === 'management');

    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-[#2B1D1B]">Page & Feature Access</span>
          <span className="text-[11px] font-mono tabular-nums text-[#6E5A56]">
            {isAdminPreset ? `${ALL_PAGE_PERMISSIONS.length}/${ALL_PAGE_PERMISSIONS.length}` : `${selected.length}/${ALL_PAGE_PERMISSIONS.length}`} enabled
          </span>
        </div>

        {isAdminPreset ? (
          <div className="rounded-lg border border-[#E9DFD9] bg-[#FAF7F4] p-3 text-xs text-[#6E5A56]">
            Full Admin accounts automatically have access to every page, Profit & Loss report, inventory control, and staff permission setting.
          </div>
        ) : (
          <div className="space-y-3">
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wide text-[#6E5A56] mb-1.5">
                POS & Floor Pages
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {posItems.map((item) => {
                  const checked = selected.includes(item.key);
                  const disabled = !actorIsFullAdmin && !currentUser.permissions.includes(item.key);
                  return (
                    <label
                      key={item.key}
                      className={`flex items-start gap-2.5 p-2.5 rounded-lg border transition-colors ${
                        disabled
                          ? 'opacity-50 cursor-not-allowed border-[#E9DFD9] bg-[#FAF7F4]'
                          : checked
                            ? 'border-[#6B1E33] bg-[#F8EFF1]/70 cursor-pointer'
                            : 'border-[#E9DFD9] bg-white hover:bg-[#FAF7F4] cursor-pointer'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={disabled}
                        onChange={() => togglePermissionInList(item.key, selected, setSelected)}
                        className="sr-only"
                      />
                      <span
                        aria-hidden="true"
                        className={`mt-0.5 w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                          checked
                            ? 'bg-[#6B1E33] border-[#6B1E33] text-white'
                            : 'bg-white border-[#C8B9B2]'
                        }`}
                      >
                        {checked && <Check className="w-3 h-3 stroke-[3]" />}
                      </span>
                      <span className="min-w-0">
                        <span className="block text-xs font-semibold text-[#2B1D1B] leading-snug">
                          {item.label}
                        </span>
                        <span className="block text-[11px] text-[#6E5A56] leading-snug mt-0.5">
                          {item.description}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wide text-[#6E5A56] mb-1.5">
                Manager & Admin Controls
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {mgmtItems.map((item) => {
                  const checked = selected.includes(item.key);
                  const disabled =
                    !actorIsFullAdmin && (item.key === 'staff' || !currentUser.permissions.includes(item.key));
                  return (
                    <label
                      key={item.key}
                      className={`flex items-start gap-2.5 p-2.5 rounded-lg border transition-colors ${
                        disabled
                          ? 'opacity-50 cursor-not-allowed border-[#E9DFD9] bg-[#FAF7F4]'
                          : checked
                            ? 'border-[#6B1E33] bg-[#F8EFF1]/70 cursor-pointer'
                            : 'border-[#E9DFD9] bg-white hover:bg-[#FAF7F4] cursor-pointer'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={disabled}
                        onChange={() => togglePermissionInList(item.key, selected, setSelected)}
                        className="sr-only"
                      />
                      <span
                        aria-hidden="true"
                        className={`mt-0.5 w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                          checked
                            ? 'bg-[#6B1E33] border-[#6B1E33] text-white'
                            : 'bg-white border-[#C8B9B2]'
                        }`}
                      >
                        {checked && <Check className="w-3 h-3 stroke-[3]" />}
                      </span>
                      <span className="min-w-0">
                        <span className="block text-xs font-semibold text-[#2B1D1B] leading-snug">
                          {item.label}
                        </span>
                        <span className="block text-[11px] text-[#6E5A56] leading-snug mt-0.5">
                          {item.description}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <section className="bg-white border border-[#E9DFD9] rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-2xl font-semibold text-[#2B1D1B]">
            Staff & Page Permissions
          </h2>
          <p className="text-xs text-[#6E5A56] mt-0.5">
            Choose exact page access when creating staff logins, or promote a Salesperson to Manager and grant extra permissions anytime.
          </p>
        </div>
        <button
          type="button"
          onClick={openCreateModal}
          className="h-10 px-4 rounded-lg bg-[#6B1E33] hover:bg-[#541627] text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap self-start sm:self-auto cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>Add Staff User</span>
        </button>
      </section>

      <section className="bg-white border border-[#E9DFD9] rounded-xl overflow-hidden">
        {loading ? (
          <div className="p-6 space-y-3">
            {[1, 2].map((n) => (
              <div key={n} className="h-14 bg-[#FAF7F4] rounded-lg animate-pulse" />
            ))}
          </div>
        ) : (
          <div className="divide-y divide-[#E9DFD9]">
            {users.map((u) => {
              const canEditRow = actorIsFullAdmin || u.role !== 'admin';
              const permSummary =
                u.role === 'admin'
                  ? 'Full Admin Access (All pages & controls)'
                  : u.permissions.length > 0
                    ? u.permissions
                        .map((k) => PERM_LABEL_MAP.get(k) ?? k)
                        .join(' · ')
                    : 'No pages assigned';

              return (
                <div
                  key={u.id}
                  className="p-4 sm:px-5 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="text-sm font-semibold text-[#2B1D1B]">{u.displayName}</span>
                      {u.id === currentUser.id && (
                        <span className="text-xs font-medium text-[#6B1E33]">· You</span>
                      )}
                      <span aria-hidden="true" className="text-[#E9DFD9]">·</span>
                      <span className="text-xs font-semibold text-[#6B1E33]">{u.roleLabel}</span>
                      <span aria-hidden="true" className="text-[#E9DFD9]">·</span>
                      <span className={`text-xs font-medium ${u.active ? 'text-[#2E7D5B]' : 'text-[#B91C1C]'}`}>
                        {u.active ? 'Active' : 'Disabled'}
                      </span>
                    </div>
                    <div className="text-xs text-[#6E5A56] mt-0.5 font-mono">@{u.username}</div>
                    <div className="text-xs text-[#6E5A56] mt-1.5 leading-relaxed">
                      <span className="font-medium text-[#2B1D1B]">Access:</span> {permSummary}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {canEditRow && (
                      <button
                        type="button"
                        onClick={() => openEditPermissionsModal(u)}
                        className="h-9 px-3 rounded-lg border border-[#6B1E33]/40 bg-[#F8EFF1]/60 hover:bg-[#F8EFF1] text-xs font-semibold text-[#6B1E33] inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <ShieldCheck className="w-3.5 h-3.5" />
                        <span>Edit Permissions</span>
                      </button>
                    )}
                    {canEditRow && (
                      <button
                        type="button"
                        onClick={() => {
                          setResetUser(u);
                          setNewPassword('');
                        }}
                        className="h-9 px-3 rounded-lg border border-[#E9DFD9] hover:bg-[#FAF7F4] text-xs font-medium text-[#2B1D1B] inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <KeyRound className="w-3.5 h-3.5 text-[#6E5A56]" />
                        <span>Password</span>
                      </button>
                    )}
                    {canEditRow && (
                      <button
                        type="button"
                        onClick={() => void handleToggleActive(u)}
                        className="h-9 px-3 rounded-lg border border-[#E9DFD9] hover:bg-[#FAF7F4] text-xs font-medium text-[#2B1D1B] inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        {u.active ? (
                          <>
                            <UserX className="w-3.5 h-3.5 text-[#B45309]" />
                            <span>Disable</span>
                          </>
                        ) : (
                          <>
                            <UserCheck className="w-3.5 h-3.5 text-[#2E7D5B]" />
                            <span>Enable</span>
                          </>
                        )}
                      </button>
                    )}
                    {canEditRow && u.id !== currentUser.id && (
                      <button
                        type="button"
                        onClick={() => void handleDeleteUser(u)}
                        aria-label={`Delete ${u.username}`}
                        className="w-9 h-9 rounded-lg border border-[#E9DFD9] hover:bg-[#FEF2F2] text-[#6E5A56] hover:text-[#B91C1C] inline-flex items-center justify-center cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Create Staff Modal with Page Access Checkboxes */}
      {createOpen && (
        <div className="fixed inset-0 z-50 bg-[#2B1D1B]/45 backdrop-blur-[2px] flex items-center justify-center p-4 overflow-y-auto">
          <div className="w-full max-w-2xl bg-white rounded-2xl border border-[#E9DFD9] overflow-hidden my-auto max-h-[90vh] flex flex-col">
            <div className="px-5 py-4 border-b border-[#E9DFD9] flex items-center justify-between shrink-0">
              <div>
                <h3 className="font-display text-2xl font-semibold text-[#2B1D1B]">Add Staff User</h3>
                <p className="text-xs text-[#6E5A56]">
                  Pick a role preset and check the exact pages this staff member can access.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="w-9 h-9 flex items-center justify-center text-[#6E5A56] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateStaff} className="p-5 space-y-4 overflow-y-auto">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <label className="block">
                  <span className="text-xs font-medium text-[#6E5A56]">Full Name</span>
                  <input
                    type="text"
                    required
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="e.g. Nadia Sales"
                    className="mt-1 w-full h-10 px-3 rounded-lg border border-[#E9DFD9] text-sm focus:outline-none focus:border-[#6B1E33]"
                  />
                </label>
                <label className="block">
                  <span className="text-xs font-medium text-[#6E5A56]">Username</span>
                  <input
                    type="text"
                    required
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="e.g. nadia"
                    className="mt-1 w-full h-10 px-3 rounded-lg border border-[#E9DFD9] font-mono text-sm focus:outline-none focus:border-[#6B1E33]"
                  />
                </label>
                <label className="block">
                  <span className="text-xs font-medium text-[#6E5A56]">Password (min 6)</span>
                  <input
                    type="password"
                    required
                    minLength={6}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="mt-1 w-full h-10 px-3 rounded-lg border border-[#E9DFD9] text-sm focus:outline-none focus:border-[#6B1E33]"
                  />
                </label>
              </div>

              <div>
                <span className="text-xs font-medium text-[#6E5A56] block mb-1.5">Role Preset</span>
                <div className={`grid gap-2 ${actorIsFullAdmin ? 'grid-cols-3' : 'grid-cols-2'}`}>
                  {(
                    [
                      { id: 'salesperson', label: 'Salesperson', hint: 'POS & floor pages' },
                      { id: 'manager', label: 'Manager', hint: 'Reports, stock & POS' },
                      ...(actorIsFullAdmin ? [{ id: 'admin' as const, label: 'Admin (Full)', hint: 'All access' }] : []),
                    ] as Array<{ id: RolePreset; label: string; hint: string }>
                  ).map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => applyPresetToList(r.id, setCreatePreset, setCreatePerms)}
                      className={`p-2.5 rounded-lg border text-left transition-colors cursor-pointer ${
                        createPreset === r.id
                          ? 'bg-[#6B1E33] text-white border-[#6B1E33]'
                          : 'bg-[#FAF7F4] text-[#2B1D1B] border-[#E9DFD9] hover:bg-white'
                      }`}
                    >
                      <div className="text-xs font-semibold">{r.label}</div>
                      <div className={`text-[11px] ${createPreset === r.id ? 'text-white/80' : 'text-[#6E5A56]'}`}>
                        {r.hint}
                      </div>
                    </button>
                  ))}
                </div>
              </div>

              {renderPermissionChecklist(createPreset, createPerms, setCreatePerms)}

              <div className="pt-2 border-t border-[#E9DFD9] flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setCreateOpen(false)}
                  className="h-10 px-4 rounded-lg border border-[#E9DFD9] text-xs font-medium text-[#6E5A56] hover:text-[#2B1D1B] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="h-10 px-5 rounded-lg bg-[#6B1E33] hover:bg-[#541627] text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                >
                  {saving ? 'Creating...' : 'Create Staff Account'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Role & Page Permissions Modal (Promote Salesperson -> Manager anytime) */}
      {editingUser && (
        <div className="fixed inset-0 z-50 bg-[#2B1D1B]/45 backdrop-blur-[2px] flex items-center justify-center p-4 overflow-y-auto">
          <div className="w-full max-w-2xl bg-white rounded-2xl border border-[#E9DFD9] overflow-hidden my-auto max-h-[90vh] flex flex-col">
            <div className="px-5 py-4 border-b border-[#E9DFD9] flex items-center justify-between shrink-0">
              <div>
                <h3 className="font-display text-2xl font-semibold text-[#2B1D1B]">
                  Edit Role & Permissions · {editingUser.displayName}
                </h3>
                <p className="text-xs text-[#6E5A56]">
                  Promote @{editingUser.username} to Manager or adjust individual page access. Changes apply immediately.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingUser(null)}
                className="w-9 h-9 flex items-center justify-center text-[#6E5A56] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSavePermissions} className="p-5 space-y-4 overflow-y-auto">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block">
                  <span className="text-xs font-medium text-[#6E5A56]">Full Name</span>
                  <input
                    type="text"
                    required
                    value={editDisplayName}
                    onChange={(e) => setEditDisplayName(e.target.value)}
                    className="mt-1 w-full h-10 px-3 rounded-lg border border-[#E9DFD9] text-sm focus:outline-none focus:border-[#6B1E33]"
                  />
                </label>
                <label className="block">
                  <span className="text-xs font-medium text-[#6E5A56]">Role Title</span>
                  <input
                    type="text"
                    disabled={editPreset === 'admin'}
                    value={editPreset === 'admin' ? 'Admin' : editRoleLabel}
                    onChange={(e) => setEditRoleLabel(e.target.value)}
                    placeholder="e.g. Salesperson, Manager, Cashier"
                    className="mt-1 w-full h-10 px-3 rounded-lg border border-[#E9DFD9] text-sm focus:outline-none focus:border-[#6B1E33] disabled:bg-[#FAF7F4] disabled:text-[#6E5A56]"
                  />
                </label>
              </div>

              <div>
                <span className="text-xs font-medium text-[#6E5A56] block mb-1.5">
                  Quick Role Preset (Promotion / Template)
                </span>
                <div className={`grid gap-2 ${actorIsFullAdmin ? 'grid-cols-3' : 'grid-cols-2'}`}>
                  {(
                    [
                      { id: 'salesperson', label: 'Salesperson', hint: 'Standard counter access' },
                      { id: 'manager', label: 'Manager', hint: 'Expanded reports & stock' },
                      ...(actorIsFullAdmin ? [{ id: 'admin' as const, label: 'Admin (Full)', hint: 'Full owner access' }] : []),
                    ] as Array<{ id: RolePreset; label: string; hint: string }>
                  ).map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => applyPresetToList(r.id, setEditPreset, setEditPerms, setEditRoleLabel)}
                      className={`p-2.5 rounded-lg border text-left transition-colors cursor-pointer ${
                        editPreset === r.id
                          ? 'bg-[#6B1E33] text-white border-[#6B1E33]'
                          : 'bg-[#FAF7F4] text-[#2B1D1B] border-[#E9DFD9] hover:bg-white'
                      }`}
                    >
                      <div className="text-xs font-semibold">{r.label}</div>
                      <div className={`text-[11px] ${editPreset === r.id ? 'text-white/80' : 'text-[#6E5A56]'}`}>
                        {r.hint}
                      </div>
                    </button>
                  ))}
                </div>
              </div>

              {renderPermissionChecklist(editPreset, editPerms, setEditPerms)}

              <div className="pt-2 border-t border-[#E9DFD9] flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingUser(null)}
                  className="h-10 px-4 rounded-lg border border-[#E9DFD9] text-xs font-medium text-[#6E5A56] hover:text-[#2B1D1B] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="h-10 px-5 rounded-lg bg-[#6B1E33] hover:bg-[#541627] text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                >
                  {saving ? 'Saving...' : 'Save Permissions'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reset Password Modal */}
      {resetUser && (
        <div className="fixed inset-0 z-50 bg-[#2B1D1B]/45 backdrop-blur-[2px] flex items-center justify-center p-4">
          <div className="w-full max-w-sm bg-white rounded-2xl border border-[#E9DFD9] overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E9DFD9] flex items-center justify-between">
              <h3 className="font-display text-2xl font-semibold text-[#2B1D1B]">Reset Password</h3>
              <button
                type="button"
                onClick={() => setResetUser(null)}
                className="w-9 h-9 flex items-center justify-center text-[#6E5A56] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleResetPassword} className="p-5 space-y-4">
              <p className="text-xs text-[#6E5A56]">
                Set a new password for <strong className="text-[#2B1D1B]">{resetUser.displayName}</strong> (@{resetUser.username}).
              </p>
              <input
                type="password"
                required
                minLength={6}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="New password (min 6 chars)"
                className="w-full h-11 px-3 rounded-lg border border-[#E9DFD9] text-sm focus:outline-none focus:border-[#6B1E33]"
              />
              <button
                type="submit"
                disabled={saving}
                className="w-full h-11 rounded-lg bg-[#6B1E33] hover:bg-[#541627] text-white text-sm font-semibold cursor-pointer"
              >
                Update Password
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
