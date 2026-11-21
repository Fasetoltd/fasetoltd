import { useEffect, useState } from 'react';
import { Calendar, FileDown, Printer, RefreshCw, User } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { generateSalesReportPdf } from '../lib/pdfReport.ts';
import type { AnalyticsReport, Bill, StoreSettings } from '../types/pos.ts';

interface DashboardViewProps {
  settings: StoreSettings;
  canCreateBill?: boolean;
  onStartNewSale: () => void;
  onInspectBill: (bill: Bill) => void;
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
}

function toLocalDateStr(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function DashboardView({
  settings,
  canCreateBill = true,
  onStartNewSale,
  onInspectBill,
  onNotify,
}: DashboardViewProps) {
  const todayStr = toLocalDateStr(new Date());
  const [fromDate, setFromDate] = useState(todayStr);
  const [toDate, setToDate] = useState(todayStr);
  const [selectedSalespersonId, setSelectedSalespersonId] = useState('');
  const [report, setReport] = useState<AnalyticsReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [exportingPdf, setExportingPdf] = useState(false);

  const cur = settings.currencySymbol || 'Rs.';

  async function fetchReport(from: string, to: string, salespersonId: string) {
    setLoading(true);
    try {
      const spQuery = salespersonId ? `&salespersonId=${encodeURIComponent(salespersonId)}` : '';
      const data = await apiRequest<AnalyticsReport>(
        `/api/analytics?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}${spQuery}`
      );
      setReport(data);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load analytics.', 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void fetchReport(fromDate, toDate, selectedSalespersonId);
  }, [fromDate, toDate, selectedSalespersonId]);

  async function handleExportPdf() {
    if (!report) return;
    setExportingPdf(true);
    try {
      await generateSalesReportPdf(report, settings);
      onNotify('VelVora Sales Report PDF downloaded.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not generate PDF.', 'error');
    } finally {
      setExportingPdf(false);
    }
  }

  const kpiCards = [
    {
      label: 'Bills',
      value: report ? String(report.summary.billsCount) : '0',
      sub: report ? `${report.summary.totalItemsSold} units sold` : 'Completed',
      accent: false,
    },
    {
      label: 'Total Sale',
      value: `${cur} ${(report?.summary.netSaleAfterReturns ?? report?.summary.totalSale ?? 0).toLocaleString()}`,
      sub:
        report && report.summary.totalReturns > 0
          ? `Billed ${cur} ${report.summary.totalSale.toLocaleString()} · Returns -${cur} ${report.summary.totalReturns.toLocaleString()}`
          : report && report.summary.totalDiscount > 0
            ? `Discounts: ${cur} ${report.summary.totalDiscount.toLocaleString()}`
            : fromDate === toDate
              ? `Sales on ${fromDate}`
              : `${fromDate} to ${toDate}`,
      accent: true,
    },
    {
      label: 'Inventory Value',
      value: `${cur} ${(report?.summary.inventoryValue ?? 0).toLocaleString()}`,
      sub: 'Current stock valuation',
      accent: false,
    },
    {
      label: 'Bank Sale',
      value: `${cur} ${(report?.summary.bankSale ?? 0).toLocaleString()}`,
      sub: 'Online & card transfers',
      accent: false,
    },
    {
      label: 'Cash Sale',
      value: `${cur} ${(report?.summary.cashSale ?? 0).toLocaleString()}`,
      sub: 'Counter cash collected',
      accent: false,
    },
    {
      label: 'Credit Sale',
      value: `${cur} ${(report?.summary.creditSale ?? 0).toLocaleString()}`,
      sub: 'Outstanding receivable',
      accent: false,
    },
  ];

  return (
    <div className="space-y-6">
      {/* Date Range Controls, Staff Filter & Sales PDF Action */}
      <section className="bg-white border border-[#E9DFD9] rounded-xl p-4 sm:p-5">
        <div className="flex items-center justify-between gap-2 mb-3">
          <div className="text-xs font-semibold text-[#6E5A56]">
            {fromDate === todayStr && toDate === todayStr
              ? `Today's Sales · ${todayStr}`
              : fromDate === toDate
                ? `Sales · ${fromDate}`
                : `Sales · ${fromDate} to ${toDate}`}
          </div>
          <button
            type="button"
            onClick={() => void fetchReport(fromDate, toDate, selectedSalespersonId)}
            disabled={loading}
            aria-label="Refresh sales"
            title="Refresh sales"
            className="w-8 h-8 rounded-lg border border-[#E9DFD9] bg-[#FAF7F4] hover:bg-[#F8EFF1] text-[#6E5A56] hover:text-[#6B1E33] inline-flex items-center justify-center transition-colors shrink-0 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5">
          {/* Row 1: From and To in a single row */}
          <div className="grid grid-cols-2 gap-2">
            <label className="flex items-center gap-1.5 bg-[#FAF7F4] border border-[#E9DFD9] rounded-lg px-2.5 h-10 text-xs text-[#6E5A56] min-w-0">
              <Calendar className="w-3.5 h-3.5 text-[#6B1E33] shrink-0 hidden sm:block" />
              <span className="shrink-0 font-medium">From</span>
              <input
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                className="w-full min-w-0 bg-transparent font-mono tabular-nums text-[11px] sm:text-xs text-[#2B1D1B] focus:outline-none"
              />
            </label>
            <label className="flex items-center gap-1.5 bg-[#FAF7F4] border border-[#E9DFD9] rounded-lg px-2.5 h-10 text-xs text-[#6E5A56] min-w-0">
              <Calendar className="w-3.5 h-3.5 text-[#6B1E33] shrink-0 hidden sm:block" />
              <span className="shrink-0 font-medium">To</span>
              <input
                type="date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
                className="w-full min-w-0 bg-transparent font-mono tabular-nums text-[11px] sm:text-xs text-[#2B1D1B] focus:outline-none"
              />
            </label>
          </div>

          {/* Row 2: All Staff dropdown and Sales PDF button in a single row */}
          <div className="flex items-center gap-2">
            <label className="flex-1 min-w-0 inline-flex items-center gap-1.5 bg-[#FAF7F4] border border-[#E9DFD9] rounded-lg px-2.5 h-10">
              <User className="w-3.5 h-3.5 text-[#6B1E33] shrink-0" />
              <span className="sr-only">Filter by Salesperson</span>
              <select
                aria-label="Filter sales data by salesperson"
                value={selectedSalespersonId}
                onChange={(e) => setSelectedSalespersonId(e.target.value)}
                className="w-full min-w-0 bg-transparent text-xs font-medium text-[#2B1D1B] focus:outline-none pr-1 cursor-pointer"
              >
                <option value="">All Staff</option>
                {(report?.salespeople ?? []).map((sp) => (
                  <option key={sp.id} value={String(sp.id)}>
                    {sp.displayName} ({sp.roleLabel})
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              onClick={() => void handleExportPdf()}
              disabled={exportingPdf || loading || !report}
              className="h-10 px-3.5 sm:px-4 rounded-lg bg-[#6B1E33] hover:bg-[#541627] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FileDown className="w-4 h-4" />
              <span>{exportingPdf ? 'Generating...' : 'Sales PDF'}</span>
            </button>
          </div>
        </div>
      </section>

      {/* 6 ShopMaster-Inspired KPI Grid */}
      <section className="grid grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4">
        {kpiCards.map((card) => (
          <div
            key={card.label}
            className={`rounded-xl p-4 sm:p-5 border transition-colors ${
              card.accent
                ? 'bg-[#6B1E33] text-white border-[#6B1E33]'
                : 'bg-white text-[#2B1D1B] border-[#E9DFD9]'
            }`}
          >
            <div
              className={`text-xs font-medium ${card.accent ? 'text-white/80' : 'text-[#6E5A56]'}`}
            >
              {card.label}
            </div>
            <div className="mt-2 font-mono tabular-nums text-xl sm:text-2xl font-semibold tracking-tight">
              {loading ? '...' : card.value}
            </div>
            <div
              className={`mt-1 text-xs truncate ${card.accent ? 'text-white/75' : 'text-[#6E5A56]'}`}
            >
              {card.sub}
            </div>
          </div>
        ))}
      </section>

      {/* Cost-Based Profit & Loss — 2 Columns: Retail Sale & Wholesale Sale */}
      <section className="bg-white border border-[#E9DFD9] rounded-xl p-5">
        <div className="flex flex-col md:flex-row md:items-end md:justify-between gap-3 pb-4 border-b border-[#E9DFD9]">
          <div>
            <h2 className="font-display text-2xl font-semibold text-[#2B1D1B]">
              Profit & Loss Statement (Cost-Based)
            </h2>
            <p className="text-xs text-[#6E5A56] mt-0.5">
              Calculated from net sales minus item cost value ({fromDate === toDate ? fromDate : `${fromDate} to ${toDate}`}
              {report?.salespersonName ? ` · Staff: ${report.salespersonName}` : ''}).
            </p>
          </div>
          {report && (
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs">
              <div>
                <span className="text-[#6E5A56] block">Total Cost Value</span>
                <span className="font-mono tabular-nums text-sm font-semibold text-[#2B1D1B]">
                  {cur} {report.profitLoss.total.costValue.toLocaleString()}
                </span>
              </div>
              <div>
                <span className="text-[#6E5A56] block">
                  {report.profitLoss.total.profitOrLoss < 0 ? 'Combined Net Loss' : 'Combined Net Profit'}
                </span>
                <span
                  className={`font-mono tabular-nums text-sm font-semibold ${
                    report.profitLoss.total.profitOrLoss < 0
                      ? 'text-[#B91C1C]'
                      : report.profitLoss.total.profitOrLoss > 0
                        ? 'text-[#2E7D5B]'
                        : 'text-[#2B1D1B]'
                  }`}
                >
                  {report.profitLoss.total.profitOrLoss < 0 ? '-' : report.profitLoss.total.profitOrLoss > 0 ? '+' : ''}
                  {cur} {Math.abs(report.profitLoss.total.profitOrLoss).toLocaleString()}
                  <span className="ml-1.5 text-xs font-medium text-[#6E5A56]">
                    ({report.profitLoss.total.marginPercent.toFixed(1)}% margin)
                  </span>
                </span>
              </div>
            </div>
          )}
        </div>

        <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-4">
          {(
            [
              {
                key: 'retail',
                title: 'Retail Sale Profit & Loss',
                subtitle: 'Walk-in & boutique counter retail tier',
                data: report?.profitLoss.retail,
              },
              {
                key: 'wholesale',
                title: 'Wholesale Sale Profit & Loss',
                subtitle: 'Bulk & boutique wholesale tier',
                data: report?.profitLoss.wholesale,
              },
            ] as const
          ).map((col) => {
            const pl = col.data;
            const amount = pl?.profitOrLoss ?? 0;
            const isLoss = amount < 0;
            const isProfit = amount > 0;
            const statusText = isLoss ? 'Net Loss' : isProfit ? 'Net Profit' : 'Break-Even';

            return (
              <div
                key={col.key}
                className="rounded-xl border border-[#E9DFD9] bg-[#FAF7F4]/60 p-4 sm:p-5 flex flex-col justify-between"
              >
                <div className="flex items-start justify-between gap-3 pb-4 border-b border-[#E9DFD9]">
                  <div>
                    <h3 className="text-sm font-semibold text-[#2B1D1B]">{col.title}</h3>
                    <p className="text-xs text-[#6E5A56] mt-0.5">{col.subtitle}</p>
                  </div>
                  <div className="text-right shrink-0">
                    <div
                      className={`text-[11px] font-semibold uppercase tracking-wide ${
                        isLoss ? 'text-[#B91C1C]' : isProfit ? 'text-[#2E7D5B]' : 'text-[#6E5A56]'
                      }`}
                    >
                      {statusText}
                    </div>
                    <div
                      className={`font-mono tabular-nums text-xl sm:text-2xl font-semibold tracking-tight mt-0.5 ${
                        isLoss ? 'text-[#B91C1C]' : isProfit ? 'text-[#2E7D5B]' : 'text-[#2B1D1B]'
                      }`}
                    >
                      {loading
                        ? '...'
                        : `${isLoss ? '-' : isProfit ? '+' : ''}${cur} ${Math.abs(amount).toLocaleString()}`}
                    </div>
                    <div className="font-mono tabular-nums text-xs text-[#6E5A56] mt-0.5">
                      {loading ? '—' : `${(pl?.marginPercent ?? 0).toFixed(1)}% margin`}
                    </div>
                  </div>
                </div>

                <dl className="mt-3.5 divide-y divide-[#E9DFD9] text-xs">
                  <div className="py-2 flex items-center justify-between gap-2">
                    <dt className="text-[#6E5A56]">Net Sale Revenue</dt>
                    <dd className="font-mono tabular-nums font-medium text-[#2B1D1B]">
                      {loading ? '...' : `${cur} ${(pl?.netRevenue ?? 0).toLocaleString()}`}
                    </dd>
                  </div>
                  <div className="py-2 flex items-center justify-between gap-2">
                    <dt className="text-[#6E5A56]">Cost Value (COGS)</dt>
                    <dd className="font-mono tabular-nums font-medium text-[#2B1D1B]">
                      {loading ? '...' : `${cur} ${(pl?.costValue ?? 0).toLocaleString()}`}
                    </dd>
                  </div>
                  <div className="py-2 flex items-center justify-between gap-2">
                    <dt className="text-[#6E5A56]">Returns Deducted</dt>
                    <dd className="font-mono tabular-nums font-medium text-[#6E5A56]">
                      {loading
                        ? '...'
                        : pl && pl.returnsRefund > 0
                          ? `-${cur} ${pl.returnsRefund.toLocaleString()}`
                          : `${cur} 0`}
                    </dd>
                  </div>
                  <div className="pt-2 flex items-center justify-between gap-2">
                    <dt className="text-[#6E5A56]">Net Units Sold</dt>
                    <dd className="font-mono tabular-nums font-medium text-[#2B1D1B]">
                      {loading ? '...' : `${pl?.unitsSold ?? 0} pcs`}
                    </dd>
                  </div>
                </dl>
              </div>
            );
          })}
        </div>
      </section>

      {/* Filtered Bills Ledger for Selected Date Range */}
      <section className="bg-white border border-[#E9DFD9] rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E9DFD9] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div>
            <h2 className="font-display text-2xl font-semibold text-[#2B1D1B]">
              Sales Ledger ({fromDate === toDate ? fromDate : `${fromDate} to ${toDate}`}
              {report?.salespersonName ? ` · ${report.salespersonName}` : ''})
            </h2>
            <p className="text-xs text-[#6E5A56]">
              Every completed bill included in your current view and PDF export.
            </p>
          </div>
          {report && report.bills.length === 0 && canCreateBill && (
            <button
              type="button"
              onClick={onStartNewSale}
              className="h-9 px-3.5 rounded-lg bg-[#6B1E33] hover:bg-[#541627] text-white text-xs font-medium self-start sm:self-auto cursor-pointer"
            >
              Create First Bill
            </button>
          )}
        </div>

        {loading ? (
          <div className="p-5 space-y-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-10 rounded-lg bg-[#FAF7F4] animate-pulse" />
            ))}
          </div>
        ) : report && report.bills.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#E9DFD9] bg-[#FAF7F4] text-xs font-semibold text-[#6E5A56]">
                  <th className="py-3 px-4">Bill #</th>
                  <th className="py-3 px-4">Time</th>
                  <th className="py-3 px-4">Customer</th>
                  <th className="py-3 px-4">Cashier</th>
                  <th className="py-3 px-4">Payment</th>
                  <th className="py-3 px-4 text-right">Paid</th>
                  <th className="py-3 px-4 text-right">Credit</th>
                  <th className="py-3 px-4 text-right">Total</th>
                  <th className="py-3 px-4 text-right">Receipt</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E9DFD9] text-sm">
                {report.bills.map((bill) => (
                  <tr key={bill.id} className="hover:bg-[#FAF7F4]/70 transition-colors">
                    <td className="py-3 px-4 font-mono tabular-nums font-medium text-[#2B1D1B] whitespace-nowrap">
                      {bill.billNumber}
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-xs text-[#6E5A56] whitespace-nowrap">
                      {new Date(bill.createdAt).toLocaleString([], {
                        month: 'short',
                        day: '2-digit',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </td>
                    <td className="py-3 px-4 text-[#2B1D1B]">{bill.customerName}</td>
                    <td className="py-3 px-4 text-xs text-[#6E5A56]">{bill.createdByName}</td>
                    <td className="py-3 px-4 text-xs uppercase text-[#6E5A56]">{bill.paymentMethod}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-[#2E7D5B]">
                      {cur} {bill.paidAmount.toLocaleString()}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-[#B91C1C]">
                      {bill.creditAmount > 0 ? `${cur} ${bill.creditAmount.toLocaleString()}` : '—'}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-[#2B1D1B]">
                      {cur} {bill.grandTotal.toLocaleString()}
                    </td>
                    <td className="py-3 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => onInspectBill(bill)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-[#6B1E33] hover:underline cursor-pointer"
                      >
                        <Printer className="w-3.5 h-3.5" />
                        <span>View</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="p-10 text-center">
            <p className="text-sm text-[#2B1D1B] font-medium">
              No sales recorded for {fromDate === toDate ? fromDate : `${fromDate} to ${toDate}`}.
            </p>
            <p className="text-xs text-[#6E5A56] mt-1">
              Record a bill in New Sale or widen your date range to inspect past receipts and export a PDF report.
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
