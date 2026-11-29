import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BadgePercent,
  Banknote,
  Calendar,
  Check,
  ChevronDown,
  Download,
  FileText,
  KeyRound,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserMinus,
  UserX,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import {
  ALL_PAGE_PERMISSIONS,
  MANAGER_DEFAULT_PERMISSIONS,
  PAGE_PERMISSION_CATALOG,
  SALESPERSON_DEFAULT_PERMISSIONS,
} from '../types/pos.ts';
import type {
  AuthUser,
  PagePermission,
  PayrollEmployeeOption,
  PayrollEmployeeSummary,
  SalaryPaymentMethod,
  SalaryRecord,
  StoreSettings,
  UserRole,
} from '../types/pos.ts';

interface StaffViewProps {
  currentUser: AuthUser;
  settings: StoreSettings;
  onCurrentUserUpdated?: (user: AuthUser) => void;
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
}

type RolePreset = 'salesperson' | 'manager' | 'admin';
type StaffTab = 'accounts' | 'payroll';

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

function getCurrentMonthBounds(): { monthValue: string; from: string; to: string } {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return {
    monthValue: `${yyyy}-${mm}`,
    from: `${yyyy}-${mm}-01`,
    to: `${yyyy}-${mm}-${dd}`,
  };
}

function getMonthDateBounds(monthValue: string): { from: string; to: string } {
  const match = monthValue.match(/^(\d{4})-(\d{2})$/);
  if (!match) {
    const def = getCurrentMonthBounds();
    return { from: def.from, to: def.to };
  }
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  const lastDay = new Date(year, monthIndex + 1, 0).getDate();
  const mm = String(monthIndex + 1).padStart(2, '0');
  return {
    from: `${year}-${mm}-01`,
    to: `${year}-${mm}-${String(lastDay).padStart(2, '0')}`,
  };
}

function formatPayPeriodTitle(from: string, to: string): string {
  const fMatch = from.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const tMatch = to.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (fMatch && tMatch && fMatch[1] === tMatch[1] && fMatch[2] === tMatch[2]) {
    const d = new Date(Number(fMatch[1]), Number(fMatch[2]) - 1, 1);
    return d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  }
  return `${from} to ${to}`;
}

function formatMoney(currency: string, val: number): string {
  return `${currency} ${Number(val || 0).toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })}`;
}

function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString([], { day: '2-digit', month: 'short', year: 'numeric' });
}

export function StaffView({
  currentUser,
  settings,
  onCurrentUserUpdated,
  onNotify,
}: StaffViewProps) {
  const actorIsFullAdmin = currentUser.role === 'admin';
  const currency = settings.currencySymbol || 'Rs.';

  const [activeSubTab, setActiveSubTab] = useState<StaffTab>('accounts');
  const [users, setUsers] = useState<AuthUser[]>([]);
  const [loadingUsers, setLoadingUsers] = useState(true);

  // Create Staff modal state
  const [createOpen, setCreateOpen] = useState(false);
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [createBaseSalary, setCreateBaseSalary] = useState('0');
  const [createCommissionRate, setCreateCommissionRate] = useState('0');
  const [createPreset, setCreatePreset] = useState<RolePreset>('salesperson');
  const [createPerms, setCreatePerms] = useState<PagePermission[]>([
    ...SALESPERSON_DEFAULT_PERMISSIONS,
  ]);
  const [saving, setSaving] = useState(false);

  // Edit Role, Salary, Commission & Permissions modal state
  const [editingUser, setEditingUser] = useState<AuthUser | null>(null);
  const [editDisplayName, setEditDisplayName] = useState('');
  const [editPreset, setEditPreset] = useState<RolePreset>('salesperson');
  const [editRoleLabel, setEditRoleLabel] = useState('Salesperson');
  const [editBaseSalary, setEditBaseSalary] = useState('0');
  const [editCommissionRate, setEditCommissionRate] = useState('0');
  const [editPerms, setEditPerms] = useState<PagePermission[]>([]);

  // Reset Password modal state
  const [resetUser, setResetUser] = useState<AuthUser | null>(null);
  const [newPassword, setNewPassword] = useState('');

  // Confirmation modal for Resign / Delete staff
  const [confirmAction, setConfirmAction] = useState<{
    type: 'resign' | 'delete';
    user: AuthUser;
  } | null>(null);

  // Payroll / Commission Summary state
  const initialBounds = useMemo(() => getCurrentMonthBounds(), []);
  const [monthPicker, setMonthPicker] = useState(initialBounds.monthValue);
  const [periodFrom, setPeriodFrom] = useState(initialBounds.from);
  const [periodTo, setPeriodTo] = useState(initialBounds.to);
  const [payrollSummaries, setPayrollSummaries] = useState<PayrollEmployeeSummary[]>([]);
  const [loadingSummary, setLoadingSummary] = useState(false);

  // Released Salary History & Searchable Employee Dropdown (Combobox) state
  const [salaryRecords, setSalaryRecords] = useState<SalaryRecord[]>([]);
  const [employeeOptions, setEmployeeOptions] = useState<PayrollEmployeeOption[]>([]);
  const [loadingRecords, setLoadingRecords] = useState(false);
  const [selectedEmployeeKey, setSelectedEmployeeKey] = useState<string>('all');
  const [comboboxQuery, setComboboxQuery] = useState('');
  const [comboboxOpen, setComboboxOpen] = useState(false);
  const comboboxRef = useRef<HTMLDivElement | null>(null);
  const [pdfBusyId, setPdfBusyId] = useState<number | null>(null);

  // Release Salary Modal state
  const [releaseTarget, setReleaseTarget] = useState<PayrollEmployeeSummary | null>(null);
  const [releasePeriodLabel, setReleasePeriodLabel] = useState('');
  const [releaseBaseSalary, setReleaseBaseSalary] = useState('0');
  const [releaseCommissionRate, setReleaseCommissionRate] = useState('0');
  const [releaseBonus, setReleaseBonus] = useState('0');
  const [releaseDeductions, setReleaseDeductions] = useState('0');
  const [releasePaymentMethod, setReleasePaymentMethod] = useState<SalaryPaymentMethod>('cash');
  const [releaseNotes, setReleaseNotes] = useState('');
  const [releaseAutoPdf, setReleaseAutoPdf] = useState(true);
  const [releasing, setReleasing] = useState(false);

  const loadUsers = useCallback(async () => {
    setLoadingUsers(true);
    try {
      const res = await apiRequest<{ users: AuthUser[] }>('/api/users');
      setUsers(res.users);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load staff accounts.', 'error');
    } finally {
      setLoadingUsers(false);
    }
  }, [onNotify]);

  const loadPayrollSummary = useCallback(
    async (from: string, to: string) => {
      setLoadingSummary(true);
      try {
        const params = new URLSearchParams({ from, to });
        const res = await apiRequest<{
          from: string;
          to: string;
          employees: PayrollEmployeeSummary[];
        }>(`/api/payroll/summary?${params.toString()}`);
        setPayrollSummaries(res.employees);
      } catch (err) {
        onNotify(
          err instanceof Error ? err.message : 'Failed to load salary & commission summary.',
          'error'
        );
      } finally {
        setLoadingSummary(false);
      }
    },
    [onNotify]
  );

  const loadSalaryRecords = useCallback(async () => {
    setLoadingRecords(true);
    try {
      const res = await apiRequest<{
        records: SalaryRecord[];
        employees: PayrollEmployeeOption[];
      }>('/api/payroll/records');
      setSalaryRecords(res.records);
      setEmployeeOptions(res.employees);
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'Failed to load released salary records.',
        'error'
      );
    } finally {
      setLoadingRecords(false);
    }
  }, [onNotify]);

  useEffect(() => {
    void loadUsers();
    void loadSalaryRecords();
  }, [loadUsers, loadSalaryRecords]);

  useEffect(() => {
    void loadPayrollSummary(periodFrom, periodTo);
  }, [loadPayrollSummary, periodFrom, periodTo]);

  // Close searchable dropdown on outside click
  useEffect(() => {
    function handleOutsideClick(e: MouseEvent) {
      if (comboboxRef.current && !comboboxRef.current.contains(e.target as Node)) {
        setComboboxOpen(false);
      }
    }
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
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
      if (perm === 'products') {
        next = next.filter((p) => p !== 'manage-products');
      }
      setList(next);
    } else {
      const next = new Set<PagePermission>(current);
      next.add(perm);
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
    setCreateBaseSalary('0');
    setCreateCommissionRate('0');
    applyPresetToList('salesperson', setCreatePreset, setCreatePerms);
    setCreateOpen(true);
  }

  function openEditPermissionsModal(user: AuthUser) {
    setEditingUser(user);
    setEditDisplayName(user.displayName);
    setEditPreset(detectPreset(user));
    setEditRoleLabel(user.roleLabel || (user.role === 'admin' ? 'Admin' : 'Salesperson'));
    setEditBaseSalary(String(user.baseSalary ?? 0));
    setEditCommissionRate(String(user.commissionRate ?? 0));
    setEditPerms(user.role === 'admin' ? [...ALL_PAGE_PERMISSIONS] : [...user.permissions]);
  }

  async function handleCreateStaff(e: React.FormEvent) {
    e.preventDefault();
    const role: UserRole = createPreset === 'admin' ? 'admin' : 'salesperson';
    if (role !== 'admin' && createPerms.length === 0) {
      onNotify('Select at least one page permission for this staff account.', 'error');
      return;
    }

    const parsedSalary = Math.max(0, Number(createBaseSalary) || 0);
    const parsedCommission = Math.min(100, Math.max(0, Number(createCommissionRate) || 0));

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
          baseSalary: parsedSalary,
          commissionRate: parsedCommission,
          permissions: role === 'admin' ? ALL_PAGE_PERMISSIONS : createPerms,
        },
      });
      setCreateOpen(false);
      onNotify(
        `Created ${defaultLabelForPreset(createPreset)} "${displayName}" (Salary: ${formatMoney(currency, parsedSalary)}, Commission: ${parsedCommission}%).`,
        'success'
      );
      await Promise.all([loadUsers(), loadPayrollSummary(periodFrom, periodTo), loadSalaryRecords()]);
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

    const parsedSalary = Math.max(0, Number(editBaseSalary) || 0);
    const parsedCommission = Math.min(100, Math.max(0, Number(editCommissionRate) || 0));

    setSaving(true);
    try {
      const res = await apiRequest<{ user: AuthUser }>(`/api/users/${editingUser.id}`, {
        method: 'PATCH',
        body: {
          displayName: editDisplayName.trim() || editingUser.displayName,
          role,
          roleLabel:
            role === 'admin'
              ? 'Admin'
              : editRoleLabel.trim() || defaultLabelForPreset(editPreset),
          baseSalary: parsedSalary,
          commissionRate: parsedCommission,
          permissions: role === 'admin' ? ALL_PAGE_PERMISSIONS : editPerms,
        },
      });
      if (editingUser.id === currentUser.id && onCurrentUserUpdated) {
        onCurrentUserUpdated(res.user);
      }
      setEditingUser(null);
      onNotify(`Updated profile, salary & permissions for ${res.user.displayName}.`, 'success');
      await Promise.all([loadUsers(), loadPayrollSummary(periodFrom, periodTo), loadSalaryRecords()]);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not update staff account.', 'error');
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
      await Promise.all([loadUsers(), loadPayrollSummary(periodFrom, periodTo)]);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not update status.', 'error');
    }
  }

  async function handleMarkResigned(user: AuthUser) {
    setSaving(true);
    try {
      await apiRequest(`/api/users/${user.id}`, {
        method: 'PATCH',
        body: { employmentStatus: 'resigned', active: false },
      });
      setConfirmAction(null);
      onNotify(
        `${user.displayName} marked as Resigned. Login revoked & all salary records preserved.`,
        'success'
      );
      await Promise.all([loadUsers(), loadPayrollSummary(periodFrom, periodTo), loadSalaryRecords()]);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not mark staff resigned.', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleReinstateStaff(user: AuthUser) {
    try {
      await apiRequest(`/api/users/${user.id}`, {
        method: 'PATCH',
        body: { employmentStatus: 'active', active: true },
      });
      onNotify(`${user.displayName} reinstated as Active staff.`, 'success');
      await Promise.all([loadUsers(), loadPayrollSummary(periodFrom, periodTo), loadSalaryRecords()]);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not reinstate staff.', 'error');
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
    setSaving(true);
    try {
      await apiRequest(`/api/users/${user.id}`, { method: 'DELETE' });
      setConfirmAction(null);
      onNotify(
        `Removed login for ${user.displayName}. All past salary records remain archived.`,
        'success'
      );
      await Promise.all([loadUsers(), loadPayrollSummary(periodFrom, periodTo), loadSalaryRecords()]);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not delete user.', 'error');
    } finally {
      setSaving(false);
    }
  }

  function openReleaseSalaryModal(emp: PayrollEmployeeSummary) {
    setReleaseTarget(emp);
    setReleasePeriodLabel(formatPayPeriodTitle(emp.periodFrom, emp.periodTo));
    setReleaseBaseSalary(String(emp.baseSalary));
    setReleaseCommissionRate(String(emp.commissionRate));
    setReleaseBonus('0');
    setReleaseDeductions('0');
    setReleasePaymentMethod('cash');
    setReleaseNotes('');
    setReleaseAutoPdf(true);
  }

  async function handleReleaseSalarySubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!releaseTarget) return;

    const baseVal = Math.max(0, Number(releaseBaseSalary) || 0);
    const rateVal = Math.min(100, Math.max(0, Number(releaseCommissionRate) || 0));
    const bonusVal = Math.max(0, Number(releaseBonus) || 0);
    const deductVal = Math.max(0, Number(releaseDeductions) || 0);

    setReleasing(true);
    try {
      const res = await apiRequest<{ record: SalaryRecord }>('/api/payroll/release', {
        method: 'POST',
        body: {
          userId: releaseTarget.userId,
          periodFrom: releaseTarget.periodFrom,
          periodTo: releaseTarget.periodTo,
          payPeriodLabel:
            releasePeriodLabel.trim() ||
            formatPayPeriodTitle(releaseTarget.periodFrom, releaseTarget.periodTo),
          baseSalary: baseVal,
          commissionRate: rateVal,
          bonus: bonusVal,
          deductions: deductVal,
          paymentMethod: releasePaymentMethod,
          notes: releaseNotes.trim(),
        },
      });

      const createdRecord = res.record;
      setReleaseTarget(null);
      onNotify(
        `Salary released for ${createdRecord.employeeName} (${createdRecord.slipNumber} · ${formatMoney(currency, createdRecord.netPayable)}).`,
        'success'
      );

      await Promise.all([loadPayrollSummary(periodFrom, periodTo), loadSalaryRecords()]);

      if (releaseAutoPdf) {
        try {
          await (await import('../lib/pdfReport.ts')).generateSalarySlipPdf(createdRecord, settings);
        } catch {
          onNotify('Salary released, but PDF download failed. You can retry from the table.', 'error');
        }
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not release salary.', 'error');
    } finally {
      setReleasing(false);
    }
  }

  async function handleDownloadSlipPdf(record: SalaryRecord) {
    setPdfBusyId(record.id);
    try {
      await (await import('../lib/pdfReport.ts')).generateSalarySlipPdf(record, settings);
    } catch {
      onNotify('Failed to generate Salary Slip PDF.', 'error');
    } finally {
      setPdfBusyId(null);
    }
  }

  // Live preview numbers inside Release Salary modal
  const releasePreview = useMemo(() => {
    if (!releaseTarget) return null;
    const base = Math.max(0, Number(releaseBaseSalary) || 0);
    const rate = Math.min(100, Math.max(0, Number(releaseCommissionRate) || 0));
    const bonus = Math.max(0, Number(releaseBonus) || 0);
    const deductions = Math.max(0, Number(releaseDeductions) || 0);
    const commissionEarned = Math.round(((releaseTarget.netSales * rate) / 100) * 100) / 100;
    const netPayable = Math.round(Math.max(0, base + commissionEarned + bonus - deductions) * 100) / 100;
    return { base, rate, bonus, deductions, commissionEarned, netPayable };
  }, [releaseTarget, releaseBaseSalary, releaseCommissionRate, releaseBonus, releaseDeductions]);

  // Payroll summary KPI totals
  const payrollKpis = useMemo(() => {
    let activeBaseTotal = 0;
    let totalCommission = 0;
    let totalEstimatedPayable = 0;
    for (const emp of payrollSummaries) {
      if (emp.employmentStatus !== 'resigned') {
        activeBaseTotal += emp.baseSalary;
        totalEstimatedPayable += emp.estimatedTotalPayable;
      } else if (emp.commissionEarned > 0) {
        totalEstimatedPayable += emp.commissionEarned;
      }
      totalCommission += emp.commissionEarned;
    }
    return {
      activeBaseTotal,
      totalCommission,
      totalEstimatedPayable,
      totalSlips: salaryRecords.length,
    };
  }, [payrollSummaries, salaryRecords.length]);

  // Searchable employee dropdown options filtered live
  const selectedEmployeeMeta = useMemo(
    () => employeeOptions.find((e) => e.key === selectedEmployeeKey) ?? null,
    [employeeOptions, selectedEmployeeKey]
  );

  const filteredDropdownEmployees = useMemo(() => {
    const q = comboboxQuery.trim().toLowerCase();
    if (!q) return employeeOptions;
    return employeeOptions.filter(
      (opt) =>
        opt.employeeName.toLowerCase().includes(q) ||
        opt.employeeUsername.toLowerCase().includes(q) ||
        opt.employeeRoleLabel.toLowerCase().includes(q) ||
        opt.employeeStatus.toLowerCase().includes(q)
    );
  }, [employeeOptions, comboboxQuery]);

  // Filter salary records by selected dropdown employee OR live search box query
  const filteredSalaryRecords = useMemo(() => {
    const q = comboboxQuery.trim().toLowerCase();
    return salaryRecords.filter((rec) => {
      if (selectedEmployeeKey !== 'all') {
        return rec.employeeUsername.toLowerCase() === selectedEmployeeKey;
      }
      if (!q) return true;
      return (
        rec.employeeName.toLowerCase().includes(q) ||
        rec.employeeUsername.toLowerCase().includes(q) ||
        rec.employeeRoleLabel.toLowerCase().includes(q) ||
        rec.employeeStatus.toLowerCase().includes(q) ||
        rec.slipNumber.toLowerCase().includes(q) ||
        rec.payPeriodLabel.toLowerCase().includes(q)
      );
    });
  }, [salaryRecords, selectedEmployeeKey, comboboxQuery]);

  const filteredRecordTotals = useMemo(() => {
    let totalBase = 0;
    let totalComm = 0;
    let totalNet = 0;
    for (const r of filteredSalaryRecords) {
      totalBase += r.baseSalary;
      totalComm += r.commissionEarned;
      totalNet += r.netPayable;
    }
    return { totalBase, totalComm, totalNet };
  }, [filteredSalaryRecords]);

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
            {isAdminPreset
              ? `${ALL_PAGE_PERMISSIONS.length}/${ALL_PAGE_PERMISSIONS.length}`
              : `${selected.length}/${ALL_PAGE_PERMISSIONS.length}`}{' '}
            enabled
          </span>
        </div>

        {isAdminPreset ? (
          <div className="rounded-lg border border-[#E9DFD9] bg-[#FAF7F4] p-3 text-xs text-[#6E5A56]">
            Full Admin accounts automatically have access to every page, Profit & Loss report, inventory control, payroll, and staff permission setting.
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
                    !actorIsFullAdmin &&
                    (item.key === 'staff' || !currentUser.permissions.includes(item.key));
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
      {/* Header + Sub-Tab Switcher */}
      <section className="bg-white border border-[#E9DFD9] rounded-xl p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-2xl font-semibold text-[#2B1D1B]">
              Staff, Salary & Commission
            </h2>
            <p className="text-xs text-[#6E5A56] mt-0.5">
              Manage staff roles, base salary, sales commission rates, release monthly salaries with branded PDF slips, and inspect payroll history even for resigned staff.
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
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-[#E9DFD9]">
          <button
            type="button"
            onClick={() => setActiveSubTab('accounts')}
            className={`h-9 px-4 rounded-lg text-xs font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer ${
              activeSubTab === 'accounts'
                ? 'bg-[#6B1E33] text-white'
                : 'bg-[#FAF7F4] text-[#6E5A56] hover:text-[#2B1D1B] border border-[#E9DFD9]'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            <span>Staff Accounts ({users.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab('payroll')}
            className={`h-9 px-4 rounded-lg text-xs font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer ${
              activeSubTab === 'payroll'
                ? 'bg-[#6B1E33] text-white'
                : 'bg-[#FAF7F4] text-[#6E5A56] hover:text-[#2B1D1B] border border-[#E9DFD9]'
            }`}
          >
            <Wallet className="w-3.5 h-3.5" />
            <span>Salary & Commission ({salaryRecords.length} slips)</span>
          </button>
        </div>
      </section>

      {/* TAB 1: STAFF ACCOUNTS */}
      {activeSubTab === 'accounts' && (
        <section className="bg-white border border-[#E9DFD9] rounded-xl overflow-hidden">
          {loadingUsers ? (
            <div className="p-6 space-y-3">
              {[1, 2].map((n) => (
                <div key={n} className="h-16 bg-[#FAF7F4] rounded-lg animate-pulse" />
              ))}
            </div>
          ) : (
            <div className="divide-y divide-[#E9DFD9]">
              {users.map((u) => {
                const canEditRow = actorIsFullAdmin || u.role !== 'admin';
                const isResigned = u.employmentStatus === 'resigned';
                const permSummary =
                  u.role === 'admin'
                    ? 'Full Admin Access (All pages & controls)'
                    : u.permissions.length > 0
                      ? u.permissions.map((k) => PERM_LABEL_MAP.get(k) ?? k).join(' · ')
                      : 'No pages assigned';

                return (
                  <div
                    key={u.id}
                    className={`p-4 sm:px-5 flex flex-col lg:flex-row lg:items-center justify-between gap-3 ${
                      isResigned ? 'bg-[#FAF7F4]/70' : ''
                    }`}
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
                        {isResigned ? (
                          <span className="text-xs font-semibold text-[#B45309]">
                            Resigned{u.resignedAt ? ` (${formatShortDate(u.resignedAt)})` : ''}
                          </span>
                        ) : (
                          <span
                            className={`text-xs font-medium ${
                              u.active ? 'text-[#2E7D5B]' : 'text-[#B91C1C]'
                            }`}
                          >
                            {u.active ? 'Active' : 'Disabled'}
                          </span>
                        )}
                      </div>

                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#6E5A56]">
                        <span className="font-mono">@{u.username}</span>
                        <span aria-hidden="true" className="text-[#E9DFD9]">·</span>
                        <span>
                          Base Salary:{' '}
                          <strong className="font-mono tabular-nums text-[#2B1D1B]">
                            {formatMoney(currency, u.baseSalary)}
                          </strong>
                        </span>
                        <span aria-hidden="true" className="text-[#E9DFD9]">·</span>
                        <span>
                          Commission:{' '}
                          <strong className="font-mono tabular-nums text-[#6B1E33]">
                            {u.commissionRate}%
                          </strong>
                        </span>
                      </div>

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
                          <span>Edit Staff</span>
                        </button>
                      )}
                      {canEditRow && !isResigned && (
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
                      {canEditRow && !isResigned && u.role !== 'admin' && (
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
                      {canEditRow && u.id !== currentUser.id && !isResigned && u.role !== 'admin' && (
                        <button
                          type="button"
                          onClick={() => setConfirmAction({ type: 'resign', user: u })}
                          className="h-9 px-3 rounded-lg border border-[#E9DFD9] hover:bg-[#FEF3C7]/60 text-xs font-medium text-[#B45309] inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <UserMinus className="w-3.5 h-3.5" />
                          <span>Mark Resigned</span>
                        </button>
                      )}
                      {canEditRow && isResigned && (
                        <button
                          type="button"
                          onClick={() => void handleReinstateStaff(u)}
                          className="h-9 px-3 rounded-lg border border-[#A7F3D0] bg-[#ECFDF5] hover:bg-[#D1FAE5] text-xs font-semibold text-[#2E7D5B] inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <UserCheck className="w-3.5 h-3.5" />
                          <span>Rehire / Activate</span>
                        </button>
                      )}
                      {canEditRow && u.id !== currentUser.id && (
                        <button
                          type="button"
                          onClick={() => setConfirmAction({ type: 'delete', user: u })}
                          aria-label={`Delete ${u.username}`}
                          title="Delete login (salary records stay preserved)"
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
      )}

      {/* TAB 2: SALARY & COMMISSION WORKSPACE */}
      {activeSubTab === 'payroll' && (
        <div className="space-y-5">
          {/* KPI Summary Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-white border border-[#E9DFD9] rounded-xl p-4">
              <div className="text-[11px] font-medium text-[#6E5A56] uppercase tracking-wide">
                Active Base Salaries
              </div>
              <div className="mt-1 font-mono tabular-nums text-lg font-semibold text-[#2B1D1B]">
                {formatMoney(currency, payrollKpis.activeBaseTotal)}
              </div>
            </div>
            <div className="bg-white border border-[#E9DFD9] rounded-xl p-4">
              <div className="text-[11px] font-medium text-[#6E5A56] uppercase tracking-wide">
                Period Commission Earned
              </div>
              <div className="mt-1 font-mono tabular-nums text-lg font-semibold text-[#2E7D5B]">
                {formatMoney(currency, payrollKpis.totalCommission)}
              </div>
            </div>
            <div className="bg-white border border-[#E9DFD9] rounded-xl p-4">
              <div className="text-[11px] font-medium text-[#6E5A56] uppercase tracking-wide">
                Est. Period Payable
              </div>
              <div className="mt-1 font-mono tabular-nums text-lg font-semibold text-[#6B1E33]">
                {formatMoney(currency, payrollKpis.totalEstimatedPayable)}
              </div>
            </div>
            <div className="bg-white border border-[#E9DFD9] rounded-xl p-4">
              <div className="text-[11px] font-medium text-[#6E5A56] uppercase tracking-wide">
                Archived Salary Slips
              </div>
              <div className="mt-1 font-mono tabular-nums text-lg font-semibold text-[#2B1D1B]">
                {payrollKpis.totalSlips}
              </div>
            </div>
          </div>

          {/* SECTION A: LIVE COMMISSION & SALARY SUMMARY + RELEASE */}
          <section className="bg-white border border-[#E9DFD9] rounded-xl overflow-hidden">
            <div className="p-4 sm:p-5 border-b border-[#E9DFD9] flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div>
                <h3 className="font-display text-xl font-semibold text-[#2B1D1B]">
                  Live Staff Commission & Salary Calculator
                </h3>
                <p className="text-xs text-[#6E5A56] mt-0.5">
                  Commission is calculated automatically from each salesperson or manager&apos;s net completed sales (after returns) in the selected period.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-1.5 bg-[#FAF7F4] border border-[#E9DFD9] rounded-lg px-2.5 h-9 text-xs text-[#6E5A56]">
                  <Calendar className="w-3.5 h-3.5 text-[#6B1E33] shrink-0" />
                  <span className="font-medium">Month</span>
                  <input
                    type="month"
                    value={monthPicker}
                    onChange={(e) => {
                      const val = e.target.value;
                      setMonthPicker(val);
                      if (val) {
                        const bounds = getMonthDateBounds(val);
                        setPeriodFrom(bounds.from);
                        setPeriodTo(bounds.to);
                      }
                    }}
                    className="bg-transparent font-mono tabular-nums text-xs text-[#2B1D1B] focus:outline-none"
                  />
                </label>

                <label className="flex items-center gap-1.5 bg-[#FAF7F4] border border-[#E9DFD9] rounded-lg px-2.5 h-9 text-xs text-[#6E5A56]">
                  <span className="font-medium">From</span>
                  <input
                    type="date"
                    value={periodFrom}
                    onChange={(e) => setPeriodFrom(e.target.value)}
                    className="bg-transparent font-mono tabular-nums text-xs text-[#2B1D1B] focus:outline-none"
                  />
                </label>

                <label className="flex items-center gap-1.5 bg-[#FAF7F4] border border-[#E9DFD9] rounded-lg px-2.5 h-9 text-xs text-[#6E5A56]">
                  <span className="font-medium">To</span>
                  <input
                    type="date"
                    value={periodTo}
                    onChange={(e) => setPeriodTo(e.target.value)}
                    className="bg-transparent font-mono tabular-nums text-xs text-[#2B1D1B] focus:outline-none"
                  />
                </label>

                <button
                  type="button"
                  onClick={() => void loadPayrollSummary(periodFrom, periodTo)}
                  disabled={loadingSummary}
                  aria-label="Refresh payroll summary"
                  className="w-9 h-9 rounded-lg border border-[#E9DFD9] bg-[#FAF7F4] hover:bg-[#F8EFF1] text-[#6E5A56] hover:text-[#6B1E33] inline-flex items-center justify-center cursor-pointer disabled:opacity-60"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingSummary ? 'animate-spin' : ''}`} />
                </button>
              </div>
            </div>

            {loadingSummary ? (
              <div className="p-5 space-y-2.5">
                {[1, 2, 3].map((i) => (
                  <div key={i} className="h-12 bg-[#FAF7F4] rounded-lg animate-pulse" />
                ))}
              </div>
            ) : payrollSummaries.length === 0 ? (
              <div className="p-8 text-center text-xs text-[#6E5A56]">
                No staff accounts found yet. Add a staff member to track salary and sales commissions.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[#E9DFD9] bg-[#FAF7F4] text-xs font-semibold text-[#6E5A56]">
                      <th className="py-3 px-4 whitespace-nowrap">Employee</th>
                      <th className="py-3 px-4 whitespace-nowrap text-right">Base Salary</th>
                      <th className="py-3 px-4 whitespace-nowrap text-right">Period Net Sales</th>
                      <th className="py-3 px-4 whitespace-nowrap text-center">Comm. %</th>
                      <th className="py-3 px-4 whitespace-nowrap text-right">Commission Earned</th>
                      <th className="py-3 px-4 whitespace-nowrap text-right">Total Payable</th>
                      <th className="py-3 px-4 whitespace-nowrap text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E9DFD9] text-sm">
                    {payrollSummaries.map((emp) => {
                      const isResigned = emp.employmentStatus === 'resigned';
                      return (
                        <tr
                          key={emp.userId}
                          className={`hover:bg-[#FAF7F4]/70 transition-colors ${
                            isResigned ? 'bg-[#FAF7F4]/60' : ''
                          }`}
                        >
                          <td className="py-3 px-4">
                            <div className="flex flex-wrap items-center gap-x-1.5">
                              <span className="font-semibold text-[#2B1D1B] text-xs sm:text-sm">
                                {emp.displayName}
                              </span>
                              <span className="text-[11px] font-semibold text-[#6B1E33]">
                                · {emp.roleLabel}
                              </span>
                              {isResigned && (
                                <span className="text-[11px] font-semibold text-[#B45309]">
                                  · Resigned
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-[#6E5A56] font-mono">
                              @{emp.username}
                              {emp.releasedCountInPeriod > 0 && (
                                <span className="ml-2 font-sans text-[#2E7D5B] font-medium">
                                  · {emp.releasedCountInPeriod} slip
                                  {emp.releasedCountInPeriod === 1 ? '' : 's'} released in period
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums text-xs text-[#2B1D1B] whitespace-nowrap">
                            {formatMoney(currency, emp.baseSalary)}
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <div className="font-mono tabular-nums text-xs font-medium text-[#2B1D1B]">
                              {formatMoney(currency, emp.netSales)}
                            </div>
                            <div className="text-[11px] text-[#6E5A56]">
                              {emp.billsCount} bill{emp.billsCount === 1 ? '' : 's'}
                              {emp.returnsAmount > 0
                                ? ` · -${formatMoney(currency, emp.returnsAmount)} ret.`
                                : ''}
                            </div>
                          </td>
                          <td className="py-3 px-4 text-center font-mono tabular-nums text-xs font-semibold text-[#6B1E33] whitespace-nowrap">
                            {emp.commissionRate}%
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums text-xs font-semibold text-[#2E7D5B] whitespace-nowrap">
                            {formatMoney(currency, emp.commissionEarned)}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums text-sm font-bold text-[#2B1D1B] whitespace-nowrap">
                            {formatMoney(currency, emp.estimatedTotalPayable)}
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => openReleaseSalaryModal(emp)}
                              className="h-8 px-3 rounded-lg bg-[#6B1E33] hover:bg-[#541627] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                            >
                              <Banknote className="w-3.5 h-3.5" />
                              <span>Release Salary</span>
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* SECTION B: RELEASED SALARY RECORDS ARCHIVE + SEARCHABLE EMPLOYEE DROPDOWN */}
          <section className="bg-white border border-[#E9DFD9] rounded-xl overflow-visible">
            <div className="p-4 sm:p-5 border-b border-[#E9DFD9] space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h3 className="font-display text-xl font-semibold text-[#2B1D1B]">
                    Salary & Commission History (Includes Resigned Staff)
                  </h3>
                  <p className="text-xs text-[#6E5A56] mt-0.5">
                    Every released salary record is preserved permanently even after an employee resigns. Search by name or pick an employee from the dropdown below.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void loadSalaryRecords()}
                  disabled={loadingRecords}
                  aria-label="Refresh salary records"
                  className="w-9 h-9 rounded-lg border border-[#E9DFD9] bg-[#FAF7F4] hover:bg-[#F8EFF1] text-[#6E5A56] hover:text-[#6B1E33] inline-flex items-center justify-center self-start sm:self-auto cursor-pointer disabled:opacity-60"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingRecords ? 'animate-spin' : ''}`} />
                </button>
              </div>

              {/* Searchable Employee Dropdown (Acts as Search Box + Selectable Dropdown) */}
              <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
                <div ref={comboboxRef} className="relative flex-1 max-w-xl">
                  <div className="relative flex items-center">
                    <Search className="w-4 h-4 text-[#6B1E33] absolute left-3.5 pointer-events-none" />
                    <input
                      type="text"
                      value={comboboxQuery}
                      onFocus={() => setComboboxOpen(true)}
                      onChange={(e) => {
                        setComboboxQuery(e.target.value);
                        if (selectedEmployeeKey !== 'all') {
                          setSelectedEmployeeKey('all');
                        }
                        setComboboxOpen(true);
                      }}
                      placeholder={
                        selectedEmployeeMeta
                          ? `${selectedEmployeeMeta.employeeName} (@${selectedEmployeeMeta.employeeUsername})`
                          : 'Search employee name or select from dropdown (active & resigned)...'
                      }
                      aria-label="Search or select employee salary records"
                      className="w-full h-11 pl-10 pr-16 rounded-lg border border-[#E9DFD9] bg-[#FAF7F4]/70 focus:bg-white text-sm text-[#2B1D1B] placeholder:text-[#6E5A56] focus:outline-none focus:border-[#6B1E33]"
                    />
                    <div className="absolute right-2 flex items-center gap-1">
                      {(selectedEmployeeKey !== 'all' || comboboxQuery.trim().length > 0) && (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedEmployeeKey('all');
                            setComboboxQuery('');
                            setComboboxOpen(false);
                          }}
                          aria-label="Clear employee filter"
                          className="w-7 h-7 rounded-md hover:bg-[#F8EFF1] text-[#6E5A56] hover:text-[#6B1E33] flex items-center justify-center cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setComboboxOpen((prev) => !prev)}
                        aria-label="Toggle employee dropdown"
                        className="w-7 h-7 rounded-md hover:bg-[#F8EFF1] text-[#6E5A56] hover:text-[#6B1E33] flex items-center justify-center cursor-pointer"
                      >
                        <ChevronDown
                          className={`w-4 h-4 transition-transform ${
                            comboboxOpen ? 'rotate-180' : ''
                          }`}
                        />
                      </button>
                    </div>
                  </div>

                  {comboboxOpen && (
                    <div className="absolute left-0 right-0 mt-1.5 z-40 bg-white border border-[#E9DFD9] rounded-xl shadow-lg max-h-72 overflow-y-auto py-1">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedEmployeeKey('all');
                          setComboboxQuery('');
                          setComboboxOpen(false);
                        }}
                        className={`w-full px-3.5 py-2.5 text-left flex items-center justify-between gap-2 text-xs transition-colors cursor-pointer ${
                          selectedEmployeeKey === 'all' && !comboboxQuery.trim()
                            ? 'bg-[#F8EFF1] text-[#6B1E33] font-semibold'
                            : 'hover:bg-[#FAF7F4] text-[#2B1D1B]'
                        }`}
                      >
                        <span>All Employees (Active & Resigned)</span>
                        <span className="font-mono tabular-nums text-[11px] text-[#6E5A56]">
                          {salaryRecords.length} slip{salaryRecords.length === 1 ? '' : 's'}
                        </span>
                      </button>

                      {filteredDropdownEmployees.length === 0 ? (
                        <div className="px-3.5 py-4 text-xs text-[#6E5A56] text-center">
                          No matching staff or resigned employee found.
                        </div>
                      ) : (
                        filteredDropdownEmployees.map((opt) => {
                          const isSelected = selectedEmployeeKey === opt.key;
                          const isResigned = opt.employeeStatus === 'resigned';
                          return (
                            <button
                              key={opt.key}
                              type="button"
                              onClick={() => {
                                setSelectedEmployeeKey(opt.key);
                                setComboboxQuery(
                                  `${opt.employeeName} (@${opt.employeeUsername})`
                                );
                                setComboboxOpen(false);
                              }}
                              className={`w-full px-3.5 py-2.5 text-left flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                                isSelected
                                  ? 'bg-[#F8EFF1] text-[#6B1E33]'
                                  : 'hover:bg-[#FAF7F4] text-[#2B1D1B]'
                              }`}
                            >
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-x-1.5">
                                  <span className="text-xs font-semibold truncate">
                                    {opt.employeeName}
                                  </span>
                                  <span className="text-[11px] font-mono text-[#6E5A56]">
                                    @{opt.employeeUsername}
                                  </span>
                                  <span className="text-[11px] text-[#6E5A56]">
                                    · {opt.employeeRoleLabel}
                                  </span>
                                  {isResigned && (
                                    <span className="text-[10.5px] font-semibold text-[#B45309]">
                                      · Resigned
                                    </span>
                                  )}
                                </div>
                              </div>
                              <span className="font-mono tabular-nums text-[11px] text-[#6E5A56] shrink-0">
                                {opt.recordCount} slip{opt.recordCount === 1 ? '' : 's'}
                              </span>
                            </button>
                          );
                        })
                      )}
                    </div>
                  )}
                </div>

                {selectedEmployeeMeta && (
                  <div className="text-xs text-[#6E5A56] flex items-center gap-2">
                    <span>
                      Showing all records for{' '}
                      <strong className="text-[#2B1D1B]">{selectedEmployeeMeta.employeeName}</strong>
                      {selectedEmployeeMeta.employeeStatus === 'resigned' ? ' (Resigned)' : ''}
                    </span>
                  </div>
                )}
              </div>

              {/* Filtered Summary Strip */}
              {filteredSalaryRecords.length > 0 && (
                <div className="pt-2 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-[#6E5A56]">
                  <span>
                    Records:{' '}
                    <strong className="font-mono tabular-nums text-[#2B1D1B]">
                      {filteredSalaryRecords.length}
                    </strong>
                  </span>
                  <span>
                    Total Base Paid:{' '}
                    <strong className="font-mono tabular-nums text-[#2B1D1B]">
                      {formatMoney(currency, filteredRecordTotals.totalBase)}
                    </strong>
                  </span>
                  <span>
                    Total Commission Paid:{' '}
                    <strong className="font-mono tabular-nums text-[#2E7D5B]">
                      {formatMoney(currency, filteredRecordTotals.totalComm)}
                    </strong>
                  </span>
                  <span>
                    Total Net Disbursed:{' '}
                    <strong className="font-mono tabular-nums text-[#6B1E33]">
                      {formatMoney(currency, filteredRecordTotals.totalNet)}
                    </strong>
                  </span>
                </div>
              )}
            </div>

            {loadingRecords ? (
              <div className="p-5 space-y-2.5">
                {[1, 2, 3].map((i) => (
                  <div key={i} className="h-12 bg-[#FAF7F4] rounded-lg animate-pulse" />
                ))}
              </div>
            ) : filteredSalaryRecords.length === 0 ? (
              <div className="p-10 text-center">
                <FileText className="w-8 h-8 text-[#C8B9B2] mx-auto mb-2" />
                <p className="text-sm font-medium text-[#2B1D1B]">
                  No released salary records found
                </p>
                <p className="text-xs text-[#6E5A56] mt-1">
                  {selectedEmployeeKey !== 'all' || comboboxQuery.trim()
                    ? 'No salary slips match the selected employee or search query yet.'
                    : 'Release a staff member’s salary above to generate their Salary Slip PDF and build a permanent payroll archive.'}
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[#E9DFD9] bg-[#FAF7F4] text-xs font-semibold text-[#6E5A56]">
                      <th className="py-3 px-4 whitespace-nowrap">Slip # / Date</th>
                      <th className="py-3 px-4 whitespace-nowrap">Employee</th>
                      <th className="py-3 px-4 whitespace-nowrap">Pay Period</th>
                      <th className="py-3 px-4 whitespace-nowrap text-right">Base Salary</th>
                      <th className="py-3 px-4 whitespace-nowrap text-right">Commission</th>
                      <th className="py-3 px-4 whitespace-nowrap text-right">Net Paid</th>
                      <th className="py-3 px-4 whitespace-nowrap text-right">Salary Slip</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E9DFD9] text-sm">
                    {filteredSalaryRecords.map((rec) => {
                      const isResigned = rec.employeeStatus === 'resigned';
                      return (
                        <tr key={rec.id} className="hover:bg-[#FAF7F4]/70 transition-colors">
                          <td className="py-3 px-4 whitespace-nowrap">
                            <div className="font-mono text-xs font-semibold text-[#2B1D1B]">
                              {rec.slipNumber}
                            </div>
                            <div className="text-[11px] text-[#6E5A56]">
                              {formatShortDate(rec.releasedAt)} · {rec.paymentMethod.toUpperCase()}
                            </div>
                          </td>
                          <td className="py-3 px-4">
                            <div className="flex flex-wrap items-center gap-x-1.5">
                              <span className="text-xs font-semibold text-[#2B1D1B]">
                                {rec.employeeName}
                              </span>
                              <span className="text-[11px] text-[#6E5A56]">
                                · {rec.employeeRoleLabel}
                              </span>
                              {isResigned && (
                                <span className="text-[11px] font-semibold text-[#B45309]">
                                  · Resigned
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] font-mono text-[#6E5A56]">
                              @{rec.employeeUsername}
                            </div>
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <div className="text-xs font-medium text-[#2B1D1B]">
                              {rec.payPeriodLabel}
                            </div>
                            <div className="text-[11px] font-mono tabular-nums text-[#6E5A56]">
                              {rec.periodFrom} → {rec.periodTo}
                            </div>
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums text-xs text-[#2B1D1B] whitespace-nowrap">
                            {formatMoney(currency, rec.baseSalary)}
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <div className="font-mono tabular-nums text-xs font-semibold text-[#2E7D5B]">
                              {formatMoney(currency, rec.commissionEarned)}
                            </div>
                            <div className="text-[11px] text-[#6E5A56]">
                              {rec.commissionRate}% on {formatMoney(currency, rec.netSales)}
                            </div>
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <div className="font-mono tabular-nums text-sm font-bold text-[#6B1E33]">
                              {formatMoney(currency, rec.netPayable)}
                            </div>
                            {(rec.bonus > 0 || rec.deductions > 0) && (
                              <div className="text-[10.5px] text-[#6E5A56]">
                                {rec.bonus > 0 ? `+${formatMoney(currency, rec.bonus)} bonus` : ''}
                                {rec.bonus > 0 && rec.deductions > 0 ? ' · ' : ''}
                                {rec.deductions > 0
                                  ? `-${formatMoney(currency, rec.deductions)} ded.`
                                  : ''}
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <button
                              type="button"
                              disabled={pdfBusyId === rec.id}
                              onClick={() => void handleDownloadSlipPdf(rec)}
                              className="h-8 px-3 rounded-lg border border-[#6B1E33]/40 bg-[#F8EFF1]/70 hover:bg-[#F8EFF1] text-xs font-semibold text-[#6B1E33] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                            >
                              <Download className="w-3.5 h-3.5" />
                              <span>{pdfBusyId === rec.id ? 'Generating...' : 'PDF Slip'}</span>
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {/* Create Staff Modal with Salary, Commission & Page Access Checkboxes */}
      {createOpen && (
        <div className="fixed inset-0 z-50 bg-[#2B1D1B]/45 backdrop-blur-[2px] flex items-center justify-center p-4 overflow-y-auto">
          <div className="w-full max-w-2xl bg-white rounded-2xl border border-[#E9DFD9] overflow-hidden my-auto max-h-[90vh] flex flex-col">
            <div className="px-5 py-4 border-b border-[#E9DFD9] flex items-center justify-between shrink-0">
              <div>
                <h3 className="font-display text-2xl font-semibold text-[#2B1D1B]">
                  Add Staff User
                </h3>
                <p className="text-xs text-[#6E5A56]">
                  Set login details, monthly base salary, sales commission rate, and exact page permissions.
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

              {/* Salary & Commission Boxes */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3.5 rounded-xl bg-[#FAF7F4] border border-[#E9DFD9]">
                <label className="block">
                  <span className="text-xs font-semibold text-[#2B1D1B] flex items-center gap-1.5">
                    <Banknote className="w-3.5 h-3.5 text-[#6B1E33]" />
                    <span>Monthly Base Salary ({currency})</span>
                  </span>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={createBaseSalary}
                    onChange={(e) => setCreateBaseSalary(e.target.value)}
                    placeholder="e.g. 25000"
                    className="mt-1.5 w-full h-10 px-3 rounded-lg border border-[#E9DFD9] bg-white font-mono tabular-nums text-sm focus:outline-none focus:border-[#6B1E33]"
                  />
                </label>
                <label className="block">
                  <span className="text-xs font-semibold text-[#2B1D1B] flex items-center gap-1.5">
                    <BadgePercent className="w-3.5 h-3.5 text-[#6B1E33]" />
                    <span>Sales Commission Rate (%)</span>
                  </span>
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="0.1"
                    value={createCommissionRate}
                    onChange={(e) => setCreateCommissionRate(e.target.value)}
                    placeholder="e.g. 2.5"
                    className="mt-1.5 w-full h-10 px-3 rounded-lg border border-[#E9DFD9] bg-white font-mono tabular-nums text-sm focus:outline-none focus:border-[#6B1E33]"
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
                      ...(actorIsFullAdmin
                        ? [{ id: 'admin' as const, label: 'Admin (Full)', hint: 'All access' }]
                        : []),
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
                      <div
                        className={`text-[11px] ${
                          createPreset === r.id ? 'text-white/80' : 'text-[#6E5A56]'
                        }`}
                      >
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

      {/* Edit Staff, Salary, Commission & Permissions Modal */}
      {editingUser && (
        <div className="fixed inset-0 z-50 bg-[#2B1D1B]/45 backdrop-blur-[2px] flex items-center justify-center p-4 overflow-y-auto">
          <div className="w-full max-w-2xl bg-white rounded-2xl border border-[#E9DFD9] overflow-hidden my-auto max-h-[90vh] flex flex-col">
            <div className="px-5 py-4 border-b border-[#E9DFD9] flex items-center justify-between shrink-0">
              <div>
                <h3 className="font-display text-2xl font-semibold text-[#2B1D1B]">
                  Edit Staff & Compensation · {editingUser.displayName}
                </h3>
                <p className="text-xs text-[#6E5A56]">
                  Update @{editingUser.username}&apos;s role, monthly salary, commission rate, or page access.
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

              {/* Edit Salary & Commission Boxes */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3.5 rounded-xl bg-[#FAF7F4] border border-[#E9DFD9]">
                <label className="block">
                  <span className="text-xs font-semibold text-[#2B1D1B] flex items-center gap-1.5">
                    <Banknote className="w-3.5 h-3.5 text-[#6B1E33]" />
                    <span>Monthly Base Salary ({currency})</span>
                  </span>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={editBaseSalary}
                    onChange={(e) => setEditBaseSalary(e.target.value)}
                    className="mt-1.5 w-full h-10 px-3 rounded-lg border border-[#E9DFD9] bg-white font-mono tabular-nums text-sm focus:outline-none focus:border-[#6B1E33]"
                  />
                </label>
                <label className="block">
                  <span className="text-xs font-semibold text-[#2B1D1B] flex items-center gap-1.5">
                    <BadgePercent className="w-3.5 h-3.5 text-[#6B1E33]" />
                    <span>Sales Commission Rate (%)</span>
                  </span>
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="0.1"
                    value={editCommissionRate}
                    onChange={(e) => setEditCommissionRate(e.target.value)}
                    className="mt-1.5 w-full h-10 px-3 rounded-lg border border-[#E9DFD9] bg-white font-mono tabular-nums text-sm focus:outline-none focus:border-[#6B1E33]"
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
                      ...(actorIsFullAdmin
                        ? [
                            {
                              id: 'admin' as const,
                              label: 'Admin (Full)',
                              hint: 'Full owner access',
                            },
                          ]
                        : []),
                    ] as Array<{ id: RolePreset; label: string; hint: string }>
                  ).map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() =>
                        applyPresetToList(r.id, setEditPreset, setEditPerms, setEditRoleLabel)
                      }
                      className={`p-2.5 rounded-lg border text-left transition-colors cursor-pointer ${
                        editPreset === r.id
                          ? 'bg-[#6B1E33] text-white border-[#6B1E33]'
                          : 'bg-[#FAF7F4] text-[#2B1D1B] border-[#E9DFD9] hover:bg-white'
                      }`}
                    >
                      <div className="text-xs font-semibold">{r.label}</div>
                      <div
                        className={`text-[11px] ${
                          editPreset === r.id ? 'text-white/80' : 'text-[#6E5A56]'
                        }`}
                      >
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
                  {saving ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Release Salary & Generate Salary Slip PDF Modal */}
      {releaseTarget && releasePreview && (
        <div className="fixed inset-0 z-50 bg-[#2B1D1B]/45 backdrop-blur-[2px] flex items-center justify-center p-4 overflow-y-auto">
          <div className="w-full max-w-lg bg-white rounded-2xl border border-[#E9DFD9] overflow-hidden my-auto max-h-[92vh] flex flex-col">
            <div className="px-5 py-4 border-b border-[#E9DFD9] flex items-center justify-between shrink-0">
              <div>
                <h3 className="font-display text-2xl font-semibold text-[#2B1D1B]">
                  Release Salary · {releaseTarget.displayName}
                </h3>
                <p className="text-xs text-[#6E5A56]">
                  @{releaseTarget.username} · {releaseTarget.roleLabel} · Period:{' '}
                  {releaseTarget.periodFrom} to {releaseTarget.periodTo}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReleaseTarget(null)}
                className="w-9 h-9 flex items-center justify-center text-[#6E5A56] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleReleaseSalarySubmit} className="p-5 space-y-4 overflow-y-auto">
              {/* Period Sales Snapshot */}
              <div className="grid grid-cols-3 gap-2 p-3 rounded-xl bg-[#FAF7F4] border border-[#E9DFD9] text-center">
                <div>
                  <div className="text-[10.5px] text-[#6E5A56]">Completed Bills</div>
                  <div className="font-mono tabular-nums text-sm font-semibold text-[#2B1D1B]">
                    {releaseTarget.billsCount}
                  </div>
                </div>
                <div>
                  <div className="text-[10.5px] text-[#6E5A56]">Returns Deducted</div>
                  <div className="font-mono tabular-nums text-sm font-semibold text-[#B91C1C]">
                    {formatMoney(currency, releaseTarget.returnsAmount)}
                  </div>
                </div>
                <div>
                  <div className="text-[10.5px] text-[#6E5A56]">Net Eligible Sales</div>
                  <div className="font-mono tabular-nums text-sm font-semibold text-[#2E7D5B]">
                    {formatMoney(currency, releaseTarget.netSales)}
                  </div>
                </div>
              </div>

              <label className="block">
                <span className="text-xs font-medium text-[#6E5A56]">Pay Period Title (Shown on PDF)</span>
                <input
                  type="text"
                  required
                  value={releasePeriodLabel}
                  onChange={(e) => setReleasePeriodLabel(e.target.value)}
                  placeholder="e.g. November 2026"
                  className="mt-1 w-full h-10 px-3 rounded-lg border border-[#E9DFD9] text-sm focus:outline-none focus:border-[#6B1E33]"
                />
              </label>

              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="text-xs font-medium text-[#6E5A56]">Base Salary ({currency})</span>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    required
                    value={releaseBaseSalary}
                    onChange={(e) => setReleaseBaseSalary(e.target.value)}
                    className="mt-1 w-full h-10 px-3 rounded-lg border border-[#E9DFD9] font-mono tabular-nums text-sm focus:outline-none focus:border-[#6B1E33]"
                  />
                </label>
                <label className="block">
                  <span className="text-xs font-medium text-[#6E5A56]">Commission Rate (%)</span>
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="0.1"
                    required
                    value={releaseCommissionRate}
                    onChange={(e) => setReleaseCommissionRate(e.target.value)}
                    className="mt-1 w-full h-10 px-3 rounded-lg border border-[#E9DFD9] font-mono tabular-nums text-sm focus:outline-none focus:border-[#6B1E33]"
                  />
                </label>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="text-xs font-medium text-[#6E5A56]">
                    Bonus / Allowance ({currency})
                  </span>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={releaseBonus}
                    onChange={(e) => setReleaseBonus(e.target.value)}
                    className="mt-1 w-full h-10 px-3 rounded-lg border border-[#E9DFD9] font-mono tabular-nums text-sm focus:outline-none focus:border-[#6B1E33]"
                  />
                </label>
                <label className="block">
                  <span className="text-xs font-medium text-[#6E5A56]">
                    Deductions / Advance ({currency})
                  </span>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={releaseDeductions}
                    onChange={(e) => setReleaseDeductions(e.target.value)}
                    className="mt-1 w-full h-10 px-3 rounded-lg border border-[#E9DFD9] font-mono tabular-nums text-sm focus:outline-none focus:border-[#6B1E33]"
                  />
                </label>
              </div>

              <div>
                <span className="text-xs font-medium text-[#6E5A56] block mb-1.5">
                  Payment Method
                </span>
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      { id: 'cash', label: 'Cash Counter' },
                      { id: 'bank', label: 'Bank Transfer' },
                    ] as Array<{ id: SalaryPaymentMethod; label: string }>
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setReleasePaymentMethod(m.id)}
                      className={`h-10 rounded-lg border text-xs font-semibold transition-colors cursor-pointer ${
                        releasePaymentMethod === m.id
                          ? 'bg-[#6B1E33] text-white border-[#6B1E33]'
                          : 'bg-[#FAF7F4] text-[#2B1D1B] border-[#E9DFD9] hover:bg-white'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              <label className="block">
                <span className="text-xs font-medium text-[#6E5A56]">
                  Remarks / Notes (Optional)
                </span>
                <input
                  type="text"
                  value={releaseNotes}
                  onChange={(e) => setReleaseNotes(e.target.value)}
                  placeholder="e.g. Paid via bank transfer / Eid bonus included"
                  className="mt-1 w-full h-10 px-3 rounded-lg border border-[#E9DFD9] text-sm focus:outline-none focus:border-[#6B1E33]"
                />
              </label>

              {/* Live Calculation Summary Box */}
              <div className="rounded-xl border border-[#6B1E33]/25 bg-[#F8EFF1]/60 p-3.5 space-y-1.5 text-xs">
                <div className="flex justify-between text-[#6E5A56]">
                  <span>Base Salary</span>
                  <span className="font-mono tabular-nums text-[#2B1D1B]">
                    {formatMoney(currency, releasePreview.base)}
                  </span>
                </div>
                <div className="flex justify-between text-[#6E5A56]">
                  <span>
                    Sales Commission ({releasePreview.rate}% on{' '}
                    {formatMoney(currency, releaseTarget.netSales)})
                  </span>
                  <span className="font-mono tabular-nums font-semibold text-[#2E7D5B]">
                    +{formatMoney(currency, releasePreview.commissionEarned)}
                  </span>
                </div>
                {releasePreview.bonus > 0 && (
                  <div className="flex justify-between text-[#6E5A56]">
                    <span>Bonus / Allowance</span>
                    <span className="font-mono tabular-nums text-[#2E7D5B]">
                      +{formatMoney(currency, releasePreview.bonus)}
                    </span>
                  </div>
                )}
                {releasePreview.deductions > 0 && (
                  <div className="flex justify-between text-[#6E5A56]">
                    <span>Deductions / Advance</span>
                    <span className="font-mono tabular-nums text-[#B91C1C]">
                      -{formatMoney(currency, releasePreview.deductions)}
                    </span>
                  </div>
                )}
                <div className="pt-2 mt-1 border-t border-[#6B1E33]/20 flex justify-between items-center text-sm font-bold text-[#6B1E33]">
                  <span>Net Salary Payable</span>
                  <span className="font-mono tabular-nums">
                    {formatMoney(currency, releasePreview.netPayable)}
                  </span>
                </div>
              </div>

              <label className="flex items-center gap-2.5 text-xs text-[#2B1D1B] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={releaseAutoPdf}
                  onChange={(e) => setReleaseAutoPdf(e.target.checked)}
                  className="w-4 h-4 accent-[#6B1E33]"
                />
                <span>Generate &amp; download branded Salary Slip PDF immediately</span>
              </label>

              <div className="pt-2 border-t border-[#E9DFD9] flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setReleaseTarget(null)}
                  className="h-10 px-4 rounded-lg border border-[#E9DFD9] text-xs font-medium text-[#6E5A56] hover:text-[#2B1D1B] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={releasing}
                  className="h-10 px-5 rounded-lg bg-[#6B1E33] hover:bg-[#541627] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>
                    {releasing
                      ? 'Releasing...'
                      : releaseAutoPdf
                        ? 'Release Salary & Generate PDF'
                        : 'Release Salary'}
                  </span>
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
                Set a new password for{' '}
                <strong className="text-[#2B1D1B]">{resetUser.displayName}</strong> (@
                {resetUser.username}).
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

      {/* Resign / Delete Confirmation Modal */}
      {confirmAction && (
        <div className="fixed inset-0 z-50 bg-[#2B1D1B]/45 backdrop-blur-[2px] flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white rounded-2xl border border-[#E9DFD9] overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E9DFD9] flex items-center justify-between">
              <h3 className="font-display text-2xl font-semibold text-[#2B1D1B]">
                {confirmAction.type === 'resign' ? 'Mark Employee Resigned' : 'Delete Staff Login'}
              </h3>
              <button
                type="button"
                onClick={() => setConfirmAction(null)}
                className="w-9 h-9 flex items-center justify-center text-[#6E5A56] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <p className="text-xs text-[#6E5A56] leading-relaxed">
                {confirmAction.type === 'resign' ? (
                  <>
                    Mark{' '}
                    <strong className="text-[#2B1D1B]">{confirmAction.user.displayName}</strong> (@
                    {confirmAction.user.username}) as <strong className="text-[#B45309]">Resigned</strong>?
                    Their POS sign-in will be disabled immediately, while all their past salary slips &amp; commission records stay permanently searchable in Salary &amp; Commission.
                  </>
                ) : (
                  <>
                    Remove login account for{' '}
                    <strong className="text-[#2B1D1B]">{confirmAction.user.displayName}</strong> (@
                    {confirmAction.user.username})? Their past salary &amp; commission records will remain safely archived under Resigned staff.
                  </>
                )}
              </p>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmAction(null)}
                  className="h-10 px-4 rounded-lg border border-[#E9DFD9] text-xs font-medium text-[#6E5A56] hover:text-[#2B1D1B] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() =>
                    confirmAction.type === 'resign'
                      ? void handleMarkResigned(confirmAction.user)
                      : void handleDeleteUser(confirmAction.user)
                  }
                  className={`h-10 px-4 rounded-lg text-white text-xs font-semibold cursor-pointer disabled:opacity-60 ${
                    confirmAction.type === 'resign'
                      ? 'bg-[#B45309] hover:bg-[#92400E]'
                      : 'bg-[#B91C1C] hover:bg-[#991B1B]'
                  }`}
                >
                  {saving
                    ? 'Processing...'
                    : confirmAction.type === 'resign'
                      ? 'Yes, Mark Resigned'
                      : 'Yes, Delete Login'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
