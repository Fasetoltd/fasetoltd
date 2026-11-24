import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  BluetoothConnected,
  Check,
  Eye,
  EyeOff,
  Lock,
  ShieldCheck,
  User,
  UserCheck,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { getAccountTierLabel } from '../types/pos.ts';
import type { AccountTier, AuthUser, SwitchableAccount } from '../types/pos.ts';

interface SwitchAccountModalProps {
  open: boolean;
  currentUser: AuthUser;
  printerConnectedName: string | null;
  onClose: () => void;
  onSwitched: (token: string, nextUser: AuthUser) => void;
}

const TIER_FILTERS: Array<{ id: 'all' | AccountTier; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'owner', label: 'Owner' },
  { id: 'manager', label: 'Manager' },
  { id: 'staff', label: 'Staff' },
];

export function SwitchAccountModal({
  open,
  currentUser,
  printerConnectedName,
  onClose,
  onSwitched,
}: SwitchAccountModalProps) {
  const [accounts, setAccounts] = useState<SwitchableAccount[]>([]);
  const [loadingAccounts, setLoadingAccounts] = useState(false);
  const [tierFilter, setTierFilter] = useState<'all' | AccountTier>('all');
  const [selectedUsername, setSelectedUsername] = useState('');
  const [manualUsername, setManualUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const passwordInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setPassword('');
    setShowPassword(false);
    setTierFilter('all');
    setManualUsername('');

    let cancelled = false;
    setLoadingAccounts(true);
    void apiRequest<{ accounts: SwitchableAccount[] }>('/api/auth/switch-accounts')
      .then((res) => {
        if (cancelled) return;
        const list = res.accounts || [];
        setAccounts(list);
        const firstOther = list.find((a) => a.id !== currentUser.id);
        setSelectedUsername(firstOther ? firstOther.username : '');
      })
      .catch((err) => {
        if (cancelled) return;
        setError(
          err instanceof Error
            ? err.message
            : 'Unable to load accounts. You can still enter a username manually.'
        );
      })
      .finally(() => {
        if (!cancelled) setLoadingAccounts(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, currentUser.id]);

  const filteredAccounts = useMemo(() => {
    if (tierFilter === 'all') return accounts;
    return accounts.filter((a) => a.accountTier === tierFilter);
  }, [accounts, tierFilter]);

  const activeTargetUsername = (selectedUsername || manualUsername).trim().toLowerCase();
  const selectedAccountObj = useMemo(
    () => accounts.find((a) => a.username === selectedUsername) ?? null,
    [accounts, selectedUsername]
  );

  if (!open) return null;

  function handleSelectAccount(acc: SwitchableAccount) {
    setSelectedUsername(acc.username);
    setManualUsername('');
    setPassword('');
    setError(null);
    window.setTimeout(() => {
      passwordInputRef.current?.focus();
    }, 30);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (!activeTargetUsername) {
      setError('Select an account or enter a username to switch to.');
      return;
    }
    if (!password) {
      setError('Enter the password for the selected account.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiRequest<{ token: string; user: AuthUser }>('/api/auth/switch', {
        method: 'POST',
        body: {
          username: activeTargetUsername,
          password,
        },
      });
      setPassword('');
      onSwitched(res.token, res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not switch account.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="switch-account-title"
      className="fixed inset-0 z-50 bg-[#2B1D1B]/50 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-y-auto"
    >
      <div className="w-full sm:max-w-lg bg-white rounded-t-2xl sm:rounded-2xl border border-[#E9DFD9] overflow-hidden my-auto max-h-[92vh] flex flex-col shadow-xl">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#E9DFD9] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-[#F8EFF1] border border-[#E9DFD9] flex items-center justify-center shrink-0">
              <ArrowLeftRight className="w-4 h-4 text-[#6B1E33]" />
            </div>
            <div className="min-w-0">
              <h3
                id="switch-account-title"
                className="font-display text-2xl font-semibold text-[#2B1D1B] leading-tight"
              >
                Switch Account
              </h3>
              <p className="text-xs text-[#6E5A56] truncate">
                Switch between Owner, Manager & Staff without disturbing POS settings
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close switch account dialog"
            className="w-9 h-9 flex items-center justify-center text-[#6E5A56] hover:text-[#2B1D1B] cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <form onSubmit={handleSubmit} className="p-5 space-y-4 overflow-y-auto">
          {/* Printer & Settings Preservation Notice */}
          <div className="px-3.5 py-2.5 rounded-xl bg-[#ECFDF5] border border-[#A7F3D0] text-xs text-[#1E5B42] flex items-center gap-2">
            <BluetoothConnected className="w-4 h-4 shrink-0 text-[#2E7D5B]" />
            <span>
              {printerConnectedName
                ? `Connected printer (${printerConnectedName}) and all POS settings will stay active.`
                : 'Your paired Bluetooth printer and store settings will stay undisturbed.'}
            </span>
          </div>

          {/* Role Filter Tabs */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#2B1D1B]">Select Account</span>
              <div className="inline-flex items-center p-0.5 bg-[#FAF7F4] border border-[#E9DFD9] rounded-lg">
                {TIER_FILTERS.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setTierFilter(t.id)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors cursor-pointer ${
                      tierFilter === t.id
                        ? 'bg-[#6B1E33] text-white'
                        : 'text-[#6E5A56] hover:text-[#2B1D1B]'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            </div>

            {loadingAccounts ? (
              <div className="space-y-2">
                {[1, 2].map((n) => (
                  <div key={n} className="h-14 rounded-xl bg-[#FAF7F4] animate-pulse" />
                ))}
              </div>
            ) : filteredAccounts.length === 0 ? (
              <div className="p-4 rounded-xl border border-[#E9DFD9] bg-[#FAF7F4] text-center text-xs text-[#6E5A56]">
                No active {tierFilter === 'all' ? '' : `${tierFilter} `}accounts found.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-56 overflow-y-auto pr-0.5">
                {filteredAccounts.map((acc) => {
                  const isCurrent = acc.id === currentUser.id;
                  const isSelected = selectedUsername === acc.username;
                  const tierLabel = getAccountTierLabel(acc.accountTier);
                  return (
                    <button
                      key={acc.id}
                      type="button"
                      onClick={() => handleSelectAccount(acc)}
                      className={`p-3 rounded-xl border text-left transition-all cursor-pointer flex items-start justify-between gap-2 ${
                        isSelected
                          ? 'border-[#6B1E33] bg-[#F8EFF1]/80'
                          : 'border-[#E9DFD9] bg-white hover:bg-[#FAF7F4]'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-semibold text-[#2B1D1B] truncate">
                            {acc.displayName}
                          </span>
                        </div>
                        <div className="text-[11px] font-mono text-[#6E5A56] truncate mt-0.5">
                          @{acc.username}
                        </div>
                        <div className="mt-1 flex items-center gap-1.5 text-[11px] font-semibold">
                          <span
                            className={
                              acc.accountTier === 'owner'
                                ? 'text-[#6B1E33]'
                                : acc.accountTier === 'manager'
                                  ? 'text-[#B45309]'
                                  : 'text-[#2E7D5B]'
                            }
                          >
                            {tierLabel}
                          </span>
                          {acc.roleLabel &&
                            acc.roleLabel.toLowerCase() !== tierLabel.toLowerCase() && (
                              <span className="text-[#6E5A56] font-normal truncate">
                                · {acc.roleLabel}
                              </span>
                            )}
                          {isCurrent && (
                            <span className="text-[#6E5A56] font-normal">· Active</span>
                          )}
                        </div>
                      </div>
                      <span
                        className={`w-5 h-5 rounded-full border flex items-center justify-center shrink-0 mt-0.5 ${
                          isSelected
                            ? 'bg-[#6B1E33] border-[#6B1E33] text-white'
                            : 'border-[#D6C7C0] bg-white text-transparent'
                        }`}
                      >
                        <Check className="w-3 h-3 stroke-[3]" />
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Fallback Manual Username (if list didn't load or switching to hidden username) */}
          {accounts.length === 0 && !loadingAccounts && (
            <label className="block">
              <span className="text-xs font-medium text-[#6E5A56]">Username</span>
              <div className="relative mt-1">
                <User className="w-4 h-4 text-[#6E5A56] absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  required
                  autoComplete="username"
                  value={manualUsername}
                  onChange={(e) => setManualUsername(e.target.value)}
                  placeholder="Enter username (e.g. admin, manager, staff)"
                  className="w-full h-11 pl-10 pr-3.5 rounded-lg border border-[#E9DFD9] bg-[#FAF7F4]/60 text-sm text-[#2B1D1B] focus:outline-none focus:border-[#6B1E33] focus:bg-white"
                />
              </div>
            </label>
          )}

          {/* Selected Account Password Verification */}
          <div className="pt-2 border-t border-[#E9DFD9] space-y-3">
            {selectedAccountObj && (
              <div className="flex items-center justify-between text-xs">
                <span className="text-[#6E5A56] inline-flex items-center gap-1.5">
                  <UserCheck className="w-3.5 h-3.5 text-[#6B1E33]" />
                  <span>
                    Switching to{' '}
                    <strong className="text-[#2B1D1B]">{selectedAccountObj.displayName}</strong> (
                    {getAccountTierLabel(selectedAccountObj.accountTier)})
                  </span>
                </span>
                {selectedAccountObj.accountTier === 'staff' && (
                  <span className="text-[11px] font-medium text-[#6E5A56]">Retail-only view</span>
                )}
              </div>
            )}

            <label className="block">
              <span className="text-xs font-medium text-[#6E5A56] inline-flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5 text-[#6B1E33]" />
                <span>Account Password</span>
              </span>
              <div className="relative mt-1">
                <ShieldCheck className="w-4 h-4 text-[#6E5A56] absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  ref={passwordInputRef}
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (error) setError(null);
                  }}
                  placeholder={
                    selectedAccountObj
                      ? `Enter password for @${selectedAccountObj.username}`
                      : 'Enter account password'
                  }
                  className="w-full h-11 pl-10 pr-11 rounded-lg border border-[#E9DFD9] bg-[#FAF7F4]/60 text-sm text-[#2B1D1B] focus:outline-none focus:border-[#6B1E33] focus:bg-white"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-1 top-1/2 -translate-y-1/2 w-9 h-9 flex items-center justify-center text-[#6E5A56] hover:text-[#2B1D1B] cursor-pointer"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </label>

            {error && (
              <div className="px-3.5 py-2.5 rounded-lg bg-[#FEF2F2] border border-[#FECACA] text-xs font-medium text-[#B91C1C]">
                {error}
              </div>
            )}

            <div className="flex items-center gap-2.5 pt-1">
              <button
                type="button"
                disabled={submitting}
                onClick={onClose}
                className="flex-1 h-11 rounded-lg border border-[#E9DFD9] hover:bg-[#FAF7F4] text-xs font-semibold text-[#6E5A56] cursor-pointer disabled:opacity-60"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting || !activeTargetUsername || !password}
                className="flex-1 h-11 rounded-lg bg-[#6B1E33] hover:bg-[#541627] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                <ArrowLeftRight className="w-3.5 h-3.5" />
                <span>{submitting ? 'Verifying...' : 'Switch View'}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
