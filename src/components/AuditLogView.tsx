import { useCallback, useEffect, useState } from 'react';
import {
  Calendar,
  ChevronLeft,
  ChevronRight,
  Filter,
  RefreshCw,
  Search,
  User,
} from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import type { AuditLogEntry } from '../types/pos.ts';

interface AuditLogViewProps {
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
}

interface AuditLogActorOption {
  username: string;
  displayName: string;
}

interface AuditLogResponse {
  logs: AuditLogEntry[];
  total: number;
  page: number;
  pageSize: number;
  actors: AuditLogActorOption[];
}

const PAGE_SIZE = 20;

const ACTION_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'all', label: 'All Sensitive Actions' },
  { value: 'product_deleted', label: 'Product Deletions' },
  { value: 'stock_adjusted', label: 'Stock Adjustments' },
  { value: 'bill_returned', label: 'Returned Bills' },
  { value: 'bill_cancelled', label: 'Cancelled Bills' },
  { value: 'credit_settled', label: 'Credit Settlements' },
  { value: 'product_updated', label: 'Price Updates' },
  { value: 'staff', label: 'Staff & Payroll Changes' },
  { value: 'salary_released', label: 'Salary Releases' },
  { value: 'settings_updated', label: 'Store & Bridge Settings' },
];

function getActionMeta(action: string): { label: string; toneClass: string } {
  switch (action) {
    case 'product_deleted':
      return { label: 'Product Deleted', toneClass: 'text-[#B91C1C]' };
    case 'stock_adjusted':
      return { label: 'Stock Adjusted', toneClass: 'text-[#B45309]' };
    case 'product_updated':
      return { label: 'Price Updated', toneClass: 'text-[#6B1E33]' };
    case 'bill_returned':
      return { label: 'Bill Returned', toneClass: 'text-[#B91C1C]' };
    case 'bill_cancelled':
      return { label: 'Bill Cancelled', toneClass: 'text-[#B91C1C]' };
    case 'credit_settled':
      return { label: 'Credit Settled', toneClass: 'text-[#2E7D5B]' };
    case 'staff_created':
      return { label: 'Staff Created', toneClass: 'text-[#2E7D5B]' };
    case 'staff_updated':
      return { label: 'Staff Updated', toneClass: 'text-[#6B1E33]' };
    case 'staff_resigned':
      return { label: 'Staff Resigned', toneClass: 'text-[#B45309]' };
    case 'staff_deleted':
      return { label: 'Staff Deleted', toneClass: 'text-[#B91C1C]' };
    case 'salary_released':
      return { label: 'Salary Released', toneClass: 'text-[#2E7D5B]' };
    case 'settings_updated':
      return { label: 'Settings Updated', toneClass: 'text-[#6E5A56]' };
    default:
      return { label: action.replace(/_/g, ' '), toneClass: 'text-[#2B1D1B]' };
  }
}

export function AuditLogView({ onNotify }: AuditLogViewProps) {
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [actors, setActors] = useState<AuditLogActorOption[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);

  const [search, setSearch] = useState('');
  const [actionFilter, setActionFilter] = useState('all');
  const [usernameFilter, setUsernameFilter] = useState('all');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  const loadAuditLogs = useCallback(
    async (targetPage: number) => {
      setLoading(true);
      try {
        const params = new URLSearchParams();
        params.set('page', String(targetPage));
        params.set('pageSize', String(PAGE_SIZE));
        if (actionFilter !== 'all') params.set('action', actionFilter);
        if (usernameFilter !== 'all') params.set('username', usernameFilter);
        if (search.trim()) params.set('search', search.trim());
        if (fromDate) params.set('from', fromDate);
        if (toDate) params.set('to', toDate);

        const res = await apiRequest<AuditLogResponse>(`/api/audit-logs?${params.toString()}`);
        setLogs(res.logs);
        setTotal(res.total);
        setActors(res.actors);
      } catch (err) {
        onNotify(err instanceof Error ? err.message : 'Failed to load audit log.', 'error');
      } finally {
        setLoading(false);
      }
    },
    [actionFilter, usernameFilter, search, fromDate, toDate, onNotify]
  );

  useEffect(() => {
    setPage(1);
  }, [actionFilter, usernameFilter, search, fromDate, toDate]);

  useEffect(() => {
    void loadAuditLogs(page);
  }, [loadAuditLogs, page]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const hasActiveFilters =
    actionFilter !== 'all' ||
    usernameFilter !== 'all' ||
    search.trim().length > 0 ||
    fromDate.length > 0 ||
    toDate.length > 0;

  function clearFilters() {
    setSearch('');
    setActionFilter('all');
    setUsernameFilter('all');
    setFromDate('');
    setToDate('');
  }

  return (
    <div className="space-y-5">
      {/* Filter Bar */}
      <section className="bg-white border border-[#E9DFD9] rounded-xl p-4 sm:p-5 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-display text-2xl font-semibold text-[#2B1D1B]">
              Security & Activity Audit Log
            </h2>
            <p className="text-xs text-[#6E5A56] mt-0.5">
              Immutable server trail of product deletions, stock adjustments, returned or cancelled bills, and admin changes.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadAuditLogs(page)}
            disabled={loading}
            aria-label="Refresh audit log"
            title="Refresh audit log"
            className="w-8 h-8 rounded-lg border border-[#E9DFD9] bg-[#FAF7F4] hover:bg-[#F8EFF1] text-[#6E5A56] hover:text-[#6B1E33] inline-flex items-center justify-center transition-colors shrink-0 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        <div className="space-y-2.5">
          {/* Search Input */}
          <div className="relative">
            <Search className="w-4 h-4 text-[#6E5A56] absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by product, SKU, bill #, username, or details..."
              className="w-full h-10 pl-10 pr-3.5 rounded-lg border border-[#E9DFD9] bg-[#FAF7F4]/60 text-sm focus:outline-none focus:border-[#6B1E33] focus:bg-white"
            />
          </div>

          {/* Action Type & User Dropdowns + Date Range */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5">
            <div className="grid grid-cols-2 gap-2">
              <label className="flex items-center gap-1.5 bg-[#FAF7F4] border border-[#E9DFD9] rounded-lg px-2.5 h-10 min-w-0">
                <Filter className="w-3.5 h-3.5 text-[#6B1E33] shrink-0" />
                <select
                  aria-label="Filter by action type"
                  value={actionFilter}
                  onChange={(e) => setActionFilter(e.target.value)}
                  className="w-full min-w-0 bg-transparent text-xs font-medium text-[#2B1D1B] focus:outline-none cursor-pointer"
                >
                  {ACTION_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex items-center gap-1.5 bg-[#FAF7F4] border border-[#E9DFD9] rounded-lg px-2.5 h-10 min-w-0">
                <User className="w-3.5 h-3.5 text-[#6B1E33] shrink-0" />
                <select
                  aria-label="Filter by username"
                  value={usernameFilter}
                  onChange={(e) => setUsernameFilter(e.target.value)}
                  className="w-full min-w-0 bg-transparent text-xs font-medium text-[#2B1D1B] focus:outline-none cursor-pointer"
                >
                  <option value="all">All Users</option>
                  {actors.map((a) => (
                    <option key={a.username} value={a.username}>
                      @{a.username} ({a.displayName})
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="flex items-center gap-2">
              <label className="flex-1 flex items-center gap-1.5 bg-[#FAF7F4] border border-[#E9DFD9] rounded-lg px-2.5 h-10 text-xs text-[#6E5A56] min-w-0">
                <Calendar className="w-3.5 h-3.5 text-[#6B1E33] shrink-0 hidden sm:block" />
                <span className="shrink-0 font-medium">From</span>
                <input
                  type="date"
                  value={fromDate}
                  onChange={(e) => setFromDate(e.target.value)}
                  className="w-full min-w-0 bg-transparent font-mono tabular-nums text-[11px] sm:text-xs text-[#2B1D1B] focus:outline-none"
                />
              </label>
              <label className="flex-1 flex items-center gap-1.5 bg-[#FAF7F4] border border-[#E9DFD9] rounded-lg px-2.5 h-10 text-xs text-[#6E5A56] min-w-0">
                <Calendar className="w-3.5 h-3.5 text-[#6B1E33] shrink-0 hidden sm:block" />
                <span className="shrink-0 font-medium">To</span>
                <input
                  type="date"
                  value={toDate}
                  onChange={(e) => setToDate(e.target.value)}
                  className="w-full min-w-0 bg-transparent font-mono tabular-nums text-[11px] sm:text-xs text-[#2B1D1B] focus:outline-none"
                />
              </label>
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={clearFilters}
                  className="h-10 px-3 rounded-lg border border-[#E9DFD9] bg-white hover:bg-[#FAF7F4] text-xs font-medium text-[#6B1E33] whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Reset
                </button>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Audit Entries Table */}
      <section className="bg-white border border-[#E9DFD9] rounded-xl overflow-hidden">
        <div className="px-4 py-3 border-b border-[#E9DFD9] flex items-center justify-between text-xs text-[#6E5A56]">
          <span>
            {total === 0 ? (
              <>
                Showing <strong className="font-mono tabular-nums text-[#2B1D1B]">0</strong> entries
              </>
            ) : (
              <>
                Showing{' '}
                <strong className="font-mono tabular-nums text-[#2B1D1B]">
                  {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, total)}
                </strong>{' '}
                of <strong className="font-mono tabular-nums text-[#2B1D1B]">{total}</strong> recorded actions
              </>
            )}
          </span>
          <span>Read-only audit trail</span>
        </div>

        {loading ? (
          <div className="p-5 space-y-2.5">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-11 rounded-lg bg-[#FAF7F4] animate-pulse" />
            ))}
          </div>
        ) : logs.length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-sm font-medium text-[#2B1D1B]">No audit entries recorded yet</p>
            <p className="text-xs text-[#6E5A56] mt-1">
              {hasActiveFilters
                ? 'Try clearing your filters or widening the date range.'
                : 'Sensitive actions such as product deletions, stock adjustments, returned bills, and staff changes will appear here automatically.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#E9DFD9] bg-[#FAF7F4] text-xs font-semibold text-[#6E5A56]">
                  <th className="py-3 px-4 whitespace-nowrap">Timestamp</th>
                  <th className="py-3 px-4 whitespace-nowrap">User</th>
                  <th className="py-3 px-4 whitespace-nowrap">Action</th>
                  <th className="py-3 px-4">Target</th>
                  <th className="py-3 px-4">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E9DFD9] text-sm">
                {logs.map((entry) => {
                  const meta = getActionMeta(entry.action);
                  const ts = new Date(entry.createdAt);
                  const formattedTs = Number.isNaN(ts.getTime())
                    ? entry.createdAt
                    : ts.toLocaleString([], {
                        day: '2-digit',
                        month: 'short',
                        year: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                      });

                  return (
                    <tr key={entry.id} className="hover:bg-[#FAF7F4]/70 transition-colors align-top">
                      <td className="py-3 px-4 font-mono tabular-nums text-xs text-[#6E5A56] whitespace-nowrap">
                        {formattedTs}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <div className="font-mono text-xs font-semibold text-[#2B1D1B]">
                          @{entry.actorUsername}
                        </div>
                        <div className="text-[11px] text-[#6E5A56]">
                          {entry.actorName}
                          {entry.actorRole ? ` · ${entry.actorRole}` : ''}
                        </div>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span className={`text-xs font-semibold ${meta.toneClass}`}>
                          {meta.label}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-xs font-medium text-[#2B1D1B] whitespace-nowrap">
                        {entry.entityLabel || '—'}
                      </td>
                      <td className="py-3 px-4 text-xs text-[#6E5A56] min-w-[240px]">
                        {entry.details}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination Footer */}
        {total > PAGE_SIZE && (
          <div className="px-4 py-3 border-t border-[#E9DFD9] bg-[#FAF7F4]/60 flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs text-[#6E5A56]">
              Page <strong className="font-mono tabular-nums text-[#2B1D1B]">{page}</strong> of{' '}
              <strong className="font-mono tabular-nums text-[#2B1D1B]">{totalPages}</strong>
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="h-8 px-2.5 rounded-lg border border-[#E9DFD9] bg-white hover:bg-[#FAF7F4] text-xs font-medium text-[#2B1D1B] inline-flex items-center gap-1 disabled:opacity-45 cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>Prev</span>
              </button>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="h-8 px-2.5 rounded-lg border border-[#E9DFD9] bg-white hover:bg-[#FAF7F4] text-xs font-medium text-[#2B1D1B] inline-flex items-center gap-1 disabled:opacity-45 cursor-pointer"
              >
                <span>Next</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
