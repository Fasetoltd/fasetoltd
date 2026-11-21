import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Minus,
  Plus,
  Printer,
  RotateCcw,
  Search,
} from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import type {
  PaperWidth,
  PrintJob,
  ReceiptPayload,
  RefundMethod,
  ReturnLookupBill,
  ReturnRecord,
  StoreSettings,
} from '../types/pos.ts';

interface ReturnsViewProps {
  settings: StoreSettings;
  initialQuery: string;
  onClearInitialQuery: () => void;
  onReturnCompleted: (record: ReturnRecord, printJob: PrintJob | null) => void;
  onInspectReturnSlip: (payload: ReceiptPayload, paperWidth: PaperWidth) => void;
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
}

export function ReturnsView({
  settings,
  initialQuery,
  onClearInitialQuery,
  onReturnCompleted,
  onInspectReturnSlip,
  onNotify,
}: ReturnsViewProps) {
  const cur = settings.currencySymbol || 'Rs.';

  const [lookupInput, setLookupInput] = useState(initialQuery);
  const [searching, setSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [matchedBills, setMatchedBills] = useState<ReturnLookupBill[]>([]);
  const [selectedBill, setSelectedBill] = useState<ReturnLookupBill | null>(null);

  // Selected return quantities keyed by billItemId
  const [returnQtys, setReturnQtys] = useState<Record<number, number>>({});
  const [refundMethod, setRefundMethod] = useState<RefundMethod>('cash');
  const [reason, setReason] = useState('');
  const [restockItems, setRestockItems] = useState(true);
  const [autoPrint, setAutoPrint] = useState(true);
  const [paperWidth, setPaperWidth] = useState<PaperWidth>(settings.defaultPaperWidth);
  const [submitting, setSubmitting] = useState(false);

  // Recent returns history
  const [returnsHistory, setReturnsHistory] = useState<ReturnRecord[]>([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historySearch, setHistorySearch] = useState('');

  async function loadReturnsHistory(searchVal = '') {
    setHistoryLoading(true);
    try {
      const qs = searchVal.trim() ? `?search=${encodeURIComponent(searchVal.trim())}` : '';
      const res = await apiRequest<{ returns: ReturnRecord[] }>(`/api/returns${qs}`);
      setReturnsHistory(res.returns);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load returns history.', 'error');
    } finally {
      setHistoryLoading(false);
    }
  }

  async function runLookup(queryText: string) {
    const cleaned = queryText.trim();
    if (!cleaned) {
      setMatchedBills([]);
      setSelectedBill(null);
      setHasSearched(false);
      return;
    }

    setSearching(true);
    setHasSearched(true);
    try {
      const res = await apiRequest<{ bills: ReturnLookupBill[] }>(
        `/api/returns/lookup?query=${encodeURIComponent(cleaned)}`
      );
      setMatchedBills(res.bills);
      if (res.bills.length === 1) {
        selectBillForReturn(res.bills[0], cleaned);
      } else {
        setSelectedBill(null);
        setReturnQtys({});
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not fetch bill.', 'error');
    } finally {
      setSearching(false);
    }
  }

  function selectBillForReturn(bill: ReturnLookupBill, hintQuery = '') {
    setSelectedBill(bill);
    const initialMap: Record<number, number> = {};
    const q = hintQuery.trim().toLowerCase();
    for (const item of bill.items) {
      // If staff searched by a specific SKU/product code, pre-select 1 unit of that matching item
      if (
        bill.withinReturnWindow &&
        item.returnableQty > 0 &&
        q &&
        !bill.billNumber.toLowerCase().includes(q) &&
        (item.sku.toLowerCase().includes(q) || item.productName.toLowerCase().includes(q))
      ) {
        initialMap[item.id] = 1;
      } else {
        initialMap[item.id] = 0;
      }
    }
    setReturnQtys(initialMap);
    setRefundMethod(bill.creditAmount > 0 ? 'credit_adjustment' : 'cash');
    setReason('');
    setRestockItems(true);
  }

  useEffect(() => {
    void loadReturnsHistory();
  }, []);

  useEffect(() => {
    if (initialQuery) {
      setLookupInput(initialQuery);
      void runLookup(initialQuery);
      onClearInitialQuery();
    }
  }, [initialQuery]);

  function handleSearchSubmit(e: React.FormEvent) {
    e.preventDefault();
    void runLookup(lookupInput);
  }

  function adjustQty(billItemId: number, maxQty: number, delta: number) {
    setReturnQtys((prev) => {
      const current = prev[billItemId] || 0;
      const next = Math.min(maxQty, Math.max(0, current + delta));
      return { ...prev, [billItemId]: next };
    });
  }

  const selectedItemsSummary = useMemo(() => {
    if (!selectedBill) return { units: 0, amount: 0, payloadItems: [] as Array<{ billItemId: number; qty: number }> };
    let units = 0;
    let amount = 0;
    const payloadItems: Array<{ billItemId: number; qty: number }> = [];
    for (const item of selectedBill.items) {
      const qty = returnQtys[item.id] || 0;
      if (qty > 0) {
        units += qty;
        amount += item.effectiveUnitPrice * qty;
        payloadItems.push({ billItemId: item.id, qty });
      }
    }
    return { units, amount: Number(amount.toFixed(2)), payloadItems };
  }, [selectedBill, returnQtys]);

  async function handleProcessReturn(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedBill) return;
    if (!selectedBill.withinReturnWindow) {
      onNotify('This bill is outside the 7-day return window.', 'error');
      return;
    }
    if (selectedItemsSummary.payloadItems.length === 0) {
      onNotify('Select at least 1 product quantity to return.', 'error');
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiRequest<{ returnRecord: ReturnRecord; printJob: PrintJob | null }>(
        '/api/returns',
        {
          method: 'POST',
          body: {
            billId: selectedBill.id,
            items: selectedItemsSummary.payloadItems,
            refundMethod,
            reason: reason.trim(),
            restockItems,
            autoPrint,
            paperWidth,
          },
        }
      );

      onReturnCompleted(res.returnRecord, res.printJob);
      await loadReturnsHistory(historySearch);
      await runLookup(selectedBill.billNumber);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not process return.', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  function returnRecordToPayload(rec: ReturnRecord): ReceiptPayload {
    return {
      isReturnSlip: true,
      originalBillNumber: rec.billNumber,
      returnReason: rec.reason,
      storeName: settings.storeName,
      tagline: settings.tagline,
      address: settings.address,
      phone: settings.phone,
      currencySymbol: settings.currencySymbol,
      receiptFooter: settings.receiptFooter,
      billNumber: rec.returnNumber,
      createdAt: rec.createdAt,
      customerName: rec.customerName,
      cashierName: rec.processedByName,
      paymentMethod: rec.refundMethod,
      subTotal: rec.refundAmount,
      discount: 0,
      labour: 0,
      tax: 0,
      grandTotal: rec.refundAmount,
      paidAmount: rec.refundAmount,
      creditAmount: 0,
      items: rec.items.map((it) => ({
        name: it.productName,
        sku: it.sku,
        size: it.size,
        color: it.color,
        priceTier: 'retail',
        unitPrice: it.unitPrice,
        qty: it.qty,
        lineTotal: it.lineTotal,
      })),
    };
  }

  return (
    <div className="space-y-6">
      {/* STEP 1: Fetch Old Bill by Bill Number or Product Code */}
      <section className="bg-white border border-[#E9DFD9] rounded-xl p-5 space-y-4">
        <div>
          <h2 className="font-display text-2xl font-semibold text-[#2B1D1B]">
            7-Day Product Return Lookup
          </h2>
          <p className="text-xs text-[#6E5A56] mt-0.5">
            Enter the customer's <strong>Bill Number</strong> (e.g. VLV-261121-001) or <strong>Product Code / SKU</strong> (e.g. VLV-BR101) to fetch the original bill and process a return within 7 days of purchase.
          </p>
        </div>

        <form onSubmit={handleSearchSubmit} className="flex flex-col sm:flex-row gap-2.5">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-[#6E5A56] absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={lookupInput}
              onChange={(e) => setLookupInput(e.target.value)}
              placeholder="Enter Bill Number or Product Code / SKU..."
              className="w-full h-11 pl-10 pr-3.5 rounded-lg border border-[#E9DFD9] bg-[#FAF7F4]/70 font-mono text-sm text-[#2B1D1B] focus:outline-none focus:border-[#6B1E33] focus:bg-white transition-colors"
            />
          </div>
          <button
            type="submit"
            disabled={searching}
            className="h-11 px-5 rounded-lg bg-[#6B1E33] hover:bg-[#541627] text-white text-xs font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
          >
            <RotateCcw className="w-4 h-4" />
            <span>{searching ? 'Searching...' : 'Fetch Old Bill'}</span>
          </button>
        </form>

        {/* Lookup Results List */}
        {hasSearched && !searching && matchedBills.length === 0 && (
          <div className="p-4 rounded-lg bg-[#FAF7F4] border border-[#E9DFD9] text-sm text-[#6E5A56]">
            No completed bills found matching <strong className="font-mono text-[#2B1D1B]">{lookupInput}</strong>.
          </div>
        )}

        {matchedBills.length > 0 && (
          <div className="divide-y divide-[#E9DFD9] border border-[#E9DFD9] rounded-lg overflow-hidden">
            {matchedBills.map((bill) => {
              const isSelected = selectedBill?.id === bill.id;
              return (
                <button
                  key={bill.id}
                  type="button"
                  onClick={() => selectBillForReturn(bill, lookupInput)}
                  className={`w-full text-left px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 transition-colors cursor-pointer ${
                    isSelected ? 'bg-[#F8EFF1]' : 'bg-white hover:bg-[#FAF7F4]'
                  }`}
                >
                  <div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
                      <span className="font-mono font-semibold text-[#2B1D1B]">{bill.billNumber}</span>
                      <span className="text-[#E9DFD9]">·</span>
                      <span className="font-medium text-[#2B1D1B]">{bill.customerName}</span>
                      <span className="text-[#E9DFD9]">·</span>
                      {bill.withinReturnWindow ? (
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#2E7D5B]">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>
                            Eligible ({bill.daysRemaining === 0 ? 'Last day of 7' : `${bill.daysRemaining}d left of 7`})
                          </span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#B91C1C]">
                          <AlertCircle className="w-3.5 h-3.5" />
                          <span>Expired ({bill.daysSinceSale} days ago · 7-day limit)</span>
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-[#6E5A56] mt-0.5 font-mono tabular-nums">
                      Sold {new Date(bill.createdAt).toLocaleString([], {
                        day: '2-digit',
                        month: 'short',
                        year: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}{' '}
                      · {bill.items.length} item(s) · {bill.totalReturnableUnits} unit(s) returnable
                    </div>
                  </div>
                  <div className="font-mono tabular-nums text-sm font-semibold text-[#2B1D1B] shrink-0">
                    {cur} {bill.grandTotal.toLocaleString()}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* STEP 2: Process Return Form for Selected Bill */}
      {selectedBill && (
        <section className="bg-white border border-[#E9DFD9] rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-[#E9DFD9] bg-[#FAF7F4]/60 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <h3 className="font-display text-2xl font-semibold text-[#2B1D1B]">
                  Bill {selectedBill.billNumber}
                </h3>
                <span className="text-xs text-[#6E5A56]">· {selectedBill.customerName}</span>
              </div>
              <div className="text-xs text-[#6E5A56] mt-0.5">
                Original Payment: <span className="uppercase font-medium text-[#2B1D1B]">{selectedBill.paymentMethod}</span> · Paid{' '}
                <span className="font-mono tabular-nums">{cur} {selectedBill.paidAmount.toLocaleString()}</span>
                {selectedBill.creditAmount > 0 && (
                  <>
                    {' '}· Credit Due{' '}
                    <span className="font-mono tabular-nums text-[#B91C1C]">
                      {cur} {selectedBill.creditAmount.toLocaleString()}
                    </span>
                  </>
                )}
              </div>
            </div>

            {selectedBill.withinReturnWindow ? (
              <div className="text-xs font-semibold text-[#2E7D5B]">
                Within 7-Day Window (Day {selectedBill.daysSinceSale} of 7)
              </div>
            ) : (
              <div className="text-xs font-semibold text-[#B91C1C]">
                Outside 7-Day Return Policy ({selectedBill.daysSinceSale} days elapsed)
              </div>
            )}
          </div>

          {!selectedBill.withinReturnWindow ? (
            <div className="p-6 text-sm text-[#B91C1C] bg-[#FEF2F2]/60">
              Returns are only permitted within <strong>7 days</strong> of the purchase date. This bill was issued {selectedBill.daysSinceSale} days ago and is locked against returns.
            </div>
          ) : selectedBill.totalReturnableUnits === 0 ? (
            <div className="p-6 text-sm text-[#6E5A56]">
              All units on bill <strong className="font-mono text-[#2B1D1B]">{selectedBill.billNumber}</strong> have already been returned.
            </div>
          ) : (
            <form onSubmit={handleProcessReturn}>
              {/* Bill Items & Return Qty Controls */}
              <div className="divide-y divide-[#E9DFD9]">
                {selectedBill.items.map((item) => {
                  const chosenQty = returnQtys[item.id] || 0;
                  const disabled = item.returnableQty <= 0;
                  return (
                    <div
                      key={item.id}
                      className={`px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                        chosenQty > 0 ? 'bg-[#F8EFF1]/50' : ''
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-[#2B1D1B]">{item.productName}</div>
                        <div className="text-xs text-[#6E5A56] font-mono mt-0.5 flex flex-wrap items-center gap-x-2">
                          <span className="text-[#6B1E33] font-semibold">{item.sku}</span>
                          <span>·</span>
                          <span>{item.size} / {item.color}</span>
                          <span>·</span>
                          <span>
                            Refund Rate: {cur} {item.effectiveUnitPrice.toLocaleString()}
                          </span>
                        </div>
                        <div className="text-xs text-[#6E5A56] mt-0.5">
                          Purchased: <strong className="font-mono text-[#2B1D1B]">{item.qty}</strong>
                          {item.alreadyReturnedQty > 0 && (
                            <>
                              {' '}· Already Returned:{' '}
                              <strong className="font-mono text-[#B45309]">{item.alreadyReturnedQty}</strong>
                            </>
                          )}{' '}
                          · Returnable: <strong className="font-mono text-[#2E7D5B]">{item.returnableQty}</strong>
                        </div>
                      </div>

                      <div className="flex items-center justify-between sm:justify-end gap-4 shrink-0">
                        <div className="inline-flex items-center border border-[#E9DFD9] rounded-lg bg-white">
                          <button
                            type="button"
                            disabled={disabled || chosenQty <= 0}
                            onClick={() => adjustQty(item.id, item.returnableQty, -1)}
                            className="w-9 h-9 flex items-center justify-center text-[#6E5A56] hover:text-[#2B1D1B] disabled:opacity-40 cursor-pointer"
                          >
                            <Minus className="w-3.5 h-3.5" />
                          </button>
                          <span className="w-10 text-center font-mono tabular-nums text-sm font-semibold text-[#2B1D1B]">
                            {chosenQty}
                          </span>
                          <button
                            type="button"
                            disabled={disabled || chosenQty >= item.returnableQty}
                            onClick={() => adjustQty(item.id, item.returnableQty, 1)}
                            className="w-9 h-9 flex items-center justify-center text-[#6E5A56] hover:text-[#2B1D1B] disabled:opacity-40 cursor-pointer"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        <div className="w-24 text-right font-mono tabular-nums text-sm font-semibold text-[#6B1E33]">
                          {cur} {(chosenQty * item.effectiveUnitPrice).toLocaleString()}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Refund Method, Restock & Confirmation Footer */}
              <div className="p-5 border-t border-[#E9DFD9] bg-[#FAF7F4]/60 space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <span className="text-xs font-medium text-[#6E5A56] block mb-1.5">Refund Mode</span>
                    <div className="grid grid-cols-3 gap-1.5">
                      {(
                        [
                          { id: 'cash', label: 'Cash Refund' },
                          { id: 'bank', label: 'Bank Refund' },
                          { id: 'credit_adjustment', label: 'Adjust Credit' },
                        ] as const
                      ).map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => setRefundMethod(m.id)}
                          className={`h-10 rounded-lg border text-xs font-semibold cursor-pointer ${
                            refundMethod === m.id
                              ? 'bg-[#6B1E33] text-white border-[#6B1E33]'
                              : 'bg-white text-[#6E5A56] border-[#E9DFD9]'
                          }`}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <label className="block">
                    <span className="text-xs font-medium text-[#6E5A56]">Return Reason (Optional)</span>
                    <input
                      type="text"
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      placeholder="e.g. Size exchange, fit issue, sealed tag intact"
                      className="mt-1.5 w-full h-10 px-3 rounded-lg border border-[#E9DFD9] bg-white text-sm focus:outline-none focus:border-[#6B1E33]"
                    />
                  </label>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <div className="flex flex-wrap items-center gap-4 text-xs text-[#2B1D1B]">
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={restockItems}
                        onChange={(e) => setRestockItems(e.target.checked)}
                        className="accent-[#6B1E33] w-4 h-4"
                      />
                      <span>Restock returned units to inventory</span>
                    </label>
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={autoPrint}
                        onChange={(e) => setAutoPrint(e.target.checked)}
                        className="accent-[#6B1E33] w-4 h-4"
                      />
                      <span>Queue Thermal Return Slip</span>
                    </label>
                    <div className="inline-flex items-center gap-1 bg-white border border-[#E9DFD9] rounded-md p-0.5">
                      {(['58mm', '80mm'] as const).map((w) => (
                        <button
                          key={w}
                          type="button"
                          onClick={() => setPaperWidth(w)}
                          className={`px-2 py-0.5 text-[11px] font-mono rounded cursor-pointer ${
                            paperWidth === w ? 'bg-[#6B1E33] text-white' : 'text-[#6E5A56]'
                          }`}
                        >
                          {w}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex items-center gap-4 ml-auto">
                    <div className="text-right">
                      <div className="text-[11px] text-[#6E5A56]">
                        Total Refund ({selectedItemsSummary.units} unit{selectedItemsSummary.units === 1 ? '' : 's'})
                      </div>
                      <div className="font-mono tabular-nums text-xl font-bold text-[#6B1E33]">
                        {cur} {selectedItemsSummary.amount.toLocaleString()}
                      </div>
                    </div>
                    <button
                      type="submit"
                      disabled={submitting || selectedItemsSummary.units === 0}
                      className="h-11 px-5 rounded-lg bg-[#6B1E33] hover:bg-[#541627] text-white text-xs font-semibold inline-flex items-center gap-2 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                    >
                      <RotateCcw className="w-4 h-4" />
                      <span>{submitting ? 'Processing...' : 'Confirm Return'}</span>
                    </button>
                  </div>
                </div>
              </div>
            </form>
          )}
        </section>
      )}

      {/* STEP 3: Recent Returns Log */}
      <section className="bg-white border border-[#E9DFD9] rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E9DFD9] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-2xl font-semibold text-[#2B1D1B]">
              Processed Returns Log
            </h3>
            <p className="text-xs text-[#6E5A56]">
              Audit trail of all 7-day product returns, restocked items, and refunds issued.
            </p>
          </div>
          <div className="relative w-full sm:w-64">
            <Search className="w-3.5 h-3.5 text-[#6E5A56] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={historySearch}
              onChange={(e) => {
                setHistorySearch(e.target.value);
                void loadReturnsHistory(e.target.value);
              }}
              placeholder="Filter returns by RET#, bill, SKU..."
              className="w-full h-9 pl-8 pr-3 rounded-lg border border-[#E9DFD9] bg-[#FAF7F4]/60 text-xs focus:outline-none focus:border-[#6B1E33] focus:bg-white"
            />
          </div>
        </div>

        {historyLoading ? (
          <div className="p-5 space-y-2.5">
            {[1, 2].map((i) => (
              <div key={i} className="h-12 bg-[#FAF7F4] rounded-lg animate-pulse" />
            ))}
          </div>
        ) : returnsHistory.length === 0 ? (
          <div className="p-10 text-center text-sm text-[#6E5A56]">
            No product returns processed yet.
          </div>
        ) : (
          <div className="divide-y divide-[#E9DFD9]">
            {returnsHistory.map((rec) => (
              <div
                key={rec.id}
                className="px-5 py-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3 hover:bg-[#FAF7F4]/60"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
                    <span className="font-mono font-semibold text-[#6B1E33]">{rec.returnNumber}</span>
                    <span className="text-[#E9DFD9]">·</span>
                    <span className="font-mono text-xs text-[#2B1D1B]">Orig: {rec.billNumber}</span>
                    <span className="text-[#E9DFD9]">·</span>
                    <span className="font-medium text-[#2B1D1B]">{rec.customerName}</span>
                    <span className="text-[#E9DFD9]">·</span>
                    <span className="text-xs text-[#2E7D5B] font-medium">
                      {rec.restockItems ? 'Restocked' : 'Not Restocked'}
                    </span>
                  </div>
                  <div className="text-xs text-[#6E5A56] mt-1">
                    {rec.items.map((it) => `${it.qty}× ${it.productName} (${it.sku})`).join(' · ')}
                  </div>
                  <div className="text-xs text-[#6E5A56] mt-0.5">
                    {new Date(rec.createdAt).toLocaleString([], {
                      day: '2-digit',
                      month: 'short',
                      year: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}{' '}
                    · By {rec.processedByName} · {rec.refundMethod.replace('_', ' ').toUpperCase()}
                    {rec.reason ? ` · "${rec.reason}"` : ''}
                  </div>
                </div>

                <div className="flex items-center justify-between md:justify-end gap-3 shrink-0">
                  <div className="font-mono tabular-nums text-base font-bold text-[#B91C1C]">
                    -{cur} {rec.refundAmount.toLocaleString()}
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      onInspectReturnSlip(returnRecordToPayload(rec), settings.defaultPaperWidth)
                    }
                    className="h-9 px-3 rounded-lg border border-[#E9DFD9] bg-white hover:bg-[#FAF7F4] text-xs font-medium text-[#2B1D1B] inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Printer className="w-3.5 h-3.5 text-[#6B1E33]" />
                    <span>Return Slip</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
