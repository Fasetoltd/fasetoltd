import React, { useMemo, useState } from 'react';
import {
  Ban,
  CreditCard,
  Play,
  Printer,
  RotateCcw,
  Search,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import {
  deleteHoldBillOfflineSafe,
  settleBillCreditOfflineSafe,
} from '../lib/offlineSync.ts';
import type { Bill, StoreSettings } from '../types/pos.ts';

interface BillsViewProps {
  mode: 'history' | 'hold';
  bills: Bill[];
  canManageBills: boolean;
  canProcessReturns: boolean;
  settings: StoreSettings;
  onResumeHold: (bill: Bill) => void;
  onStartReturn: (billNumber: string) => void;
  onInspectBill: (bill: Bill) => void;
  onQueuePrint: (bill: Bill) => Promise<void>;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
}

export function BillsView({
  mode,
  bills,
  canManageBills,
  canProcessReturns,
  settings,
  onResumeHold,
  onStartReturn,
  onInspectBill,
  onQueuePrint,
  onRefresh,
  onNotify,
}: BillsViewProps) {
  const cur = settings.currencySymbol || 'Rs.';

  const [search, setSearch] = useState('');
  const [salespersonFilter, setSalespersonFilter] = useState('');
  const [settlingBill, setSettlingBill] = useState<Bill | null>(null);
  const [settleAmount, setSettleAmount] = useState('');
  const [cancellingBill, setCancellingBill] = useState<Bill | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  const cashiers = useMemo(() => {
    const map = new Map<number, string>();
    for (const b of bills) {
      if (b.createdById && !map.has(b.createdById)) {
        map.set(b.createdById, b.createdByName);
      }
    }
    return Array.from(map.entries())
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [bills]);

  const visibleBills = bills.filter((b) => {
    if (mode === 'hold' && b.status !== 'hold') return false;
    if (mode === 'history' && b.status === 'hold') return false;
    if (salespersonFilter && String(b.createdById) !== salespersonFilter) return false;
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      b.billNumber.toLowerCase().includes(q) ||
      b.customerName.toLowerCase().includes(q) ||
      b.createdByName.toLowerCase().includes(q)
    );
  });

  async function handleDeleteHold(bill: Bill) {
    setBusyId(bill.id);
    try {
      const res = await deleteHoldBillOfflineSafe(bill.id);
      onNotify(
        res.offline
          ? `Removed held bill ${bill.billNumber} offline (will sync when online).`
          : `Removed held bill ${bill.billNumber}.`,
        'success'
      );
      if (!res.offline) {
        await onRefresh();
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not delete held bill.', 'error');
    } finally {
      setBusyId(null);
    }
  }

  async function handleSettleCredit(e: React.FormEvent) {
    e.preventDefault();
    if (!settlingBill) return;
    const amount = Number(settleAmount) || 0;
    if (amount <= 0) return;
    setBusyId(settlingBill.id);
    try {
      const res = await settleBillCreditOfflineSafe(settlingBill.id, amount);
      onNotify(
        res.offline
          ? `Recorded ${cur} ${amount.toLocaleString()} credit payment offline (will sync when online).`
          : `Recorded ${cur} ${amount.toLocaleString()} credit payment on ${settlingBill.billNumber}.`,
        'success'
      );
      setSettlingBill(null);
      if (!res.offline) {
        await onRefresh();
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to record payment.', 'error');
    } finally {
      setBusyId(null);
    }
  }

  async function handleCancelBill() {
    if (!cancellingBill) return;
    setBusyId(cancellingBill.id);
    try {
      await apiRequest(`/api/bills/${cancellingBill.id}/cancel`, { method: 'POST' });
      onNotify(`Cancelled ${cancellingBill.billNumber} and restored stock.`, 'success');
      setCancellingBill(null);
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to cancel bill.', 'error');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-5">
      {/* Search & Salesperson Filter Bar */}
      <section className="bg-white border border-[#E9DFD9] rounded-xl p-4">
        <div className="flex flex-col sm:flex-row sm:items-center gap-3">
          <div className="relative flex-1 max-w-md">
            <Search className="w-4 h-4 text-[#6E5A56] absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={
                mode === 'hold'
                  ? 'Search held bills by customer or bill #...'
                  : 'Search history by bill #, customer, or cashier...'
              }
              className="w-full h-11 pl-10 pr-3.5 rounded-lg border border-[#E9DFD9] bg-[#FAF7F4]/60 text-sm focus:outline-none focus:border-[#6B1E33] focus:bg-white"
            />
          </div>
          {cashiers.length > 0 && (
            <label className="inline-flex items-center gap-2 h-11 px-3 rounded-lg border border-[#E9DFD9] bg-[#FAF7F4]/60 text-xs text-[#6E5A56]">
              <User className="w-3.5 h-3.5 text-[#6B1E33] shrink-0" />
              <select
                aria-label="Filter bills by salesperson"
                value={salespersonFilter}
                onChange={(e) => setSalespersonFilter(e.target.value)}
                className="bg-transparent text-xs font-medium text-[#2B1D1B] focus:outline-none cursor-pointer"
              >
                <option value="">All Salespeople</option>
                {cashiers.map((c) => (
                  <option key={c.id} value={String(c.id)}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      </section>

      {/* Bills List */}
      <section className="bg-white border border-[#E9DFD9] rounded-xl overflow-hidden">
        {visibleBills.length === 0 ? (
          <div className="p-12 text-center">
            <p className="text-sm font-medium text-[#2B1D1B]">
              {mode === 'hold' ? 'No bills currently on hold' : 'No completed bills found'}
            </p>
            <p className="text-xs text-[#6E5A56] mt-1">
              {mode === 'hold'
                ? 'Use Hold Bill in New Sale to park an open order while assisting another customer.'
                : 'Completed and cancelled sales will appear here with reprint and credit settlement actions.'}
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[#E9DFD9]">
            {visibleBills.map((bill) => (
              <div
                key={bill.id}
                className="p-4 sm:px-5 flex flex-col md:flex-row md:items-center md:justify-between gap-3 hover:bg-[#FAF7F4]/60 transition-colors"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                    <span className="font-mono tabular-nums text-sm font-semibold text-[#2B1D1B]">
                      {bill.billNumber}
                    </span>
                    <span aria-hidden="true" className="text-[#E9DFD9]">·</span>
                    <span className="text-sm font-medium text-[#2B1D1B]">{bill.customerName}</span>
                    <span aria-hidden="true" className="text-[#E9DFD9]">·</span>
                    <span
                      className={`text-xs font-medium ${
                        bill.status === 'cancelled'
                          ? 'text-[#B91C1C]'
                          : bill.status === 'hold'
                            ? 'text-[#B45309]'
                            : bill.creditAmount > 0
                              ? 'text-[#B45309]'
                              : 'text-[#2E7D5B]'
                      }`}
                    >
                      {bill.status === 'cancelled'
                        ? 'Cancelled'
                        : bill.status === 'hold'
                          ? 'On Hold'
                          : bill.creditAmount > 0
                            ? `Credit Due ${cur} ${bill.creditAmount.toLocaleString()}`
                            : 'Paid'}
                    </span>
                    {bill.id < 0 && (
                      <>
                        <span aria-hidden="true" className="text-[#E9DFD9]">·</span>
                        <span className="text-xs font-medium text-[#B45309]">Pending Sync</span>
                      </>
                    )}
                  </div>

                  <div className="mt-1 text-xs text-[#6E5A56] flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className="font-mono tabular-nums">
                      {new Date(bill.createdAt).toLocaleString([], {
                        day: '2-digit',
                        month: 'short',
                        year: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{bill.items.length} line(s)</span>
                    <span aria-hidden="true">·</span>
                    <span>Cashier: {bill.createdByName}</span>
                    {bill.status !== 'hold' && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="uppercase">{bill.paymentMethod}</span>
                      </>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between md:justify-end gap-3 shrink-0">
                  <div className="font-mono tabular-nums text-right">
                    <div className="text-base font-bold text-[#2B1D1B]">
                      {cur} {bill.grandTotal.toLocaleString()}
                    </div>
                    {bill.status === 'completed' && (
                      <div className="text-[11px] text-[#6E5A56]">
                        Paid {cur} {bill.paidAmount.toLocaleString()}
                      </div>
                    )}
                  </div>

                  {mode === 'hold' ? (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onResumeHold(bill)}
                        className="h-9 px-3.5 rounded-lg bg-[#6B1E33] hover:bg-[#541627] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Play className="w-3.5 h-3.5" />
                        <span>Resume Bill</span>
                      </button>
                      <button
                        type="button"
                        disabled={busyId === bill.id}
                        onClick={() => void handleDeleteHold(bill)}
                        aria-label="Delete held bill"
                        className="w-9 h-9 rounded-lg border border-[#E9DFD9] hover:bg-[#FEF2F2] text-[#6E5A56] hover:text-[#B91C1C] inline-flex items-center justify-center cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onInspectBill(bill)}
                        className="h-9 px-3 rounded-lg border border-[#E9DFD9] bg-white hover:bg-[#FAF7F4] text-xs font-medium text-[#2B1D1B] cursor-pointer"
                      >
                        Receipt
                      </button>
                      {bill.id > 0 && (
                        <button
                          type="button"
                          onClick={() => void onQueuePrint(bill)}
                          className="h-9 px-3 rounded-lg bg-[#6B1E33] hover:bg-[#541627] text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Printer className="w-3.5 h-3.5" />
                          <span>Print</span>
                        </button>
                      )}
                      {canProcessReturns && bill.status === 'completed' && bill.id > 0 && (
                        <button
                          type="button"
                          onClick={() => onStartReturn(bill.billNumber)}
                          className="h-9 px-3 rounded-lg border border-[#E9DFD9] bg-white hover:bg-[#F8EFF1] text-xs font-medium text-[#6B1E33] inline-flex items-center gap-1 cursor-pointer"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>Return</span>
                        </button>
                      )}
                      {bill.status === 'completed' && bill.creditAmount > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setSettlingBill(bill);
                            setSettleAmount(String(bill.creditAmount));
                          }}
                          className="h-9 px-3 rounded-lg border border-[#2E7D5B] text-[#2E7D5B] hover:bg-[#2E7D5B]/5 text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                        >
                          <CreditCard className="w-3.5 h-3.5" />
                          <span>Collect</span>
                        </button>
                      )}
                      {canManageBills && bill.status === 'completed' && bill.id > 0 && (
                        <button
                          type="button"
                          onClick={() => setCancellingBill(bill)}
                          aria-label="Cancel bill"
                          className="w-9 h-9 rounded-lg border border-[#E9DFD9] hover:bg-[#FEF2F2] text-[#6E5A56] hover:text-[#B91C1C] inline-flex items-center justify-center cursor-pointer"
                        >
                          <Ban className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Collect Credit Modal */}
      {settlingBill && (
        <div className="fixed inset-0 z-50 bg-[#2B1D1B]/45 backdrop-blur-[2px] flex items-center justify-center p-4">
          <div className="w-full max-w-sm bg-white rounded-2xl border border-[#E9DFD9] overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E9DFD9] flex items-center justify-between">
              <h3 className="font-display text-2xl font-semibold text-[#2B1D1B]">
                Collect Credit Payment
              </h3>
              <button
                type="button"
                onClick={() => setSettlingBill(null)}
                className="w-9 h-9 flex items-center justify-center text-[#6E5A56] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSettleCredit} className="p-5 space-y-4">
              <div className="text-sm text-[#6E5A56]">
                Bill <strong className="font-mono text-[#2B1D1B]">{settlingBill.billNumber}</strong> ·{' '}
                {settlingBill.customerName}
                <div className="mt-1 font-mono tabular-nums text-[#B91C1C] font-semibold">
                  Outstanding Credit: {cur} {settlingBill.creditAmount.toLocaleString()}
                </div>
              </div>
              <label className="block">
                <span className="text-xs font-medium text-[#6E5A56]">Amount Received ({cur})</span>
                <input
                  type="number"
                  min={1}
                  max={settlingBill.creditAmount}
                  step="0.01"
                  required
                  value={settleAmount}
                  onChange={(e) => setSettleAmount(e.target.value)}
                  className="mt-1 w-full h-11 px-3 rounded-lg border border-[#E9DFD9] font-mono tabular-nums text-sm focus:outline-none focus:border-[#6B1E33]"
                />
              </label>
              <button
                type="submit"
                disabled={busyId === settlingBill.id}
                className="w-full h-11 rounded-lg bg-[#6B1E33] hover:bg-[#541627] text-white text-sm font-semibold cursor-pointer"
              >
                Confirm Payment
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Cancel Bill Confirmation Modal */}
      {cancellingBill && (
        <div className="fixed inset-0 z-50 bg-[#2B1D1B]/45 backdrop-blur-[2px] flex items-center justify-center p-4">
          <div className="w-full max-w-sm bg-white rounded-2xl border border-[#E9DFD9] p-6">
            <h3 className="font-display text-2xl font-semibold text-[#2B1D1B]">Cancel Bill</h3>
            <p className="text-sm text-[#6E5A56] mt-2">
              Cancel <strong className="font-mono text-[#2B1D1B]">{cancellingBill.billNumber}</strong>? All item quantities will be restored back to inventory and any credit balance will be reversed.
            </p>
            <div className="mt-5 flex gap-2.5">
              <button
                type="button"
                onClick={() => setCancellingBill(null)}
                className="flex-1 h-10 rounded-lg border border-[#E9DFD9] text-xs font-semibold text-[#6E5A56] cursor-pointer"
              >
                Keep Bill
              </button>
              <button
                type="button"
                disabled={busyId === cancellingBill.id}
                onClick={() => void handleCancelBill()}
                className="flex-1 h-10 rounded-lg bg-[#B91C1C] hover:bg-[#991B1B] text-white text-xs font-semibold cursor-pointer"
              >
                Cancel & Restore Stock
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
