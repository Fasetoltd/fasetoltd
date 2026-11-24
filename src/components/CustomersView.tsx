import React, { useMemo, useState } from 'react';
import { CreditCard, Plus, Search, X } from 'lucide-react';
import {
  createCustomerOfflineSafe,
  payCustomerCreditOfflineSafe,
} from '../lib/offlineSync.ts';
import type { Customer, PriceTier, StoreSettings } from '../types/pos.ts';

interface CustomersViewProps {
  customers: Customer[];
  canViewWholesale: boolean;
  settings: StoreSettings;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
}

export function CustomersView({
  customers,
  canViewWholesale,
  settings,
  onRefresh,
  onNotify,
}: CustomersViewProps) {
  const cur = settings.currencySymbol || 'Rs.';

  const [search, setSearch] = useState('');
  const [creditOnly, setCreditOnly] = useState(false);

  const [addOpen, setAddOpen] = useState(false);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [customerType, setCustomerType] = useState<PriceTier>('retail');
  const [saving, setSaving] = useState(false);

  const [payingCustomer, setPayingCustomer] = useState<Customer | null>(null);
  const [payAmount, setPayAmount] = useState('');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return customers.filter((c) => {
      if (creditOnly && c.creditBalance <= 0) return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.phone.toLowerCase().includes(q) ||
        c.address.toLowerCase().includes(q)
      );
    });
  }, [customers, search, creditOnly]);

  const totalReceivable = useMemo(
    () => customers.reduce((sum, c) => sum + c.creditBalance, 0),
    [customers]
  );

  async function handleAddCustomer(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await createCustomerOfflineSafe({
        name,
        phone,
        address,
        customerType: canViewWholesale ? customerType : 'retail',
      });
      setAddOpen(false);
      setName('');
      setPhone('');
      setAddress('');
      onNotify(
        res.offline
          ? `Added ${res.customer.name} offline (will sync when online).`
          : `Added customer ${res.customer.name}.`,
        'success'
      );
      if (!res.offline) {
        await onRefresh();
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to add customer.', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handlePayCredit(e: React.FormEvent) {
    e.preventDefault();
    if (!payingCustomer) return;
    const amount = Number(payAmount) || 0;
    if (amount <= 0) return;
    setSaving(true);
    try {
      const res = await payCustomerCreditOfflineSafe(payingCustomer.id, amount);
      onNotify(
        res.offline
          ? `Recorded ${cur} ${amount.toLocaleString()} credit payment offline (will sync when online).`
          : `Recorded ${cur} ${amount.toLocaleString()} credit recovery from ${payingCustomer.name}.`,
        'success'
      );
      setPayingCustomer(null);
      if (!res.offline) {
        await onRefresh();
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to record payment.', 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-5">
      {/* Header Controls */}
      <section className="bg-white border border-[#E9DFD9] rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex flex-1 items-center gap-2.5">
          <div className="relative flex-1 max-w-md">
            <Search className="w-4 h-4 text-[#6E5A56] absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search customers by name, phone, or area..."
              className="w-full h-11 pl-10 pr-3.5 rounded-lg border border-[#E9DFD9] bg-[#FAF7F4]/60 text-sm focus:outline-none focus:border-[#6B1E33] focus:bg-white"
            />
          </div>
          <button
            type="button"
            onClick={() => setCreditOnly((v) => !v)}
            className={`h-11 px-3.5 rounded-lg border text-xs font-medium whitespace-nowrap cursor-pointer ${
              creditOnly
                ? 'bg-[#FEF2F2] border-[#FECACA] text-[#B91C1C]'
                : 'bg-white border-[#E9DFD9] text-[#6E5A56] hover:text-[#2B1D1B]'
            }`}
          >
            Credit Due Only
          </button>
        </div>

        <div className="flex items-center justify-between sm:justify-end gap-4">
          <div className="text-right">
            <div className="text-[11px] text-[#6E5A56]">Total Credit Receivable</div>
            <div className="font-mono tabular-nums text-sm font-bold text-[#B91C1C]">
              {cur} {totalReceivable.toLocaleString()}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setAddOpen(true)}
            className="h-11 px-4 rounded-lg bg-[#6B1E33] hover:bg-[#541627] text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Add Customer</span>
          </button>
        </div>
      </section>

      {/* Table */}
      <section className="bg-white border border-[#E9DFD9] rounded-xl overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-10 text-center text-sm text-[#6E5A56]">
            No customers match your current filter.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#E9DFD9] bg-[#FAF7F4] text-xs font-semibold text-[#6E5A56]">
                  <th className="py-3 px-4">Customer</th>
                  {canViewWholesale && <th className="py-3 px-4">Tier</th>}
                  <th className="py-3 px-4">Phone & Address</th>
                  <th className="py-3 px-4 text-right">Credit Balance</th>
                  <th className="py-3 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E9DFD9] text-sm">
                {filtered.map((c) => (
                  <tr key={c.id} className="hover:bg-[#FAF7F4]/60 transition-colors">
                    <td className="py-3 px-4 font-medium text-[#2B1D1B]">{c.name}</td>
                    {canViewWholesale && (
                      <td className="py-3 px-4 text-xs capitalize text-[#6E5A56]">{c.customerType}</td>
                    )}
                    <td className="py-3 px-4 text-xs text-[#6E5A56]">
                      <span className="font-mono text-[#2B1D1B]">{c.phone || '—'}</span>
                      {c.address ? ` · ${c.address}` : ''}
                    </td>
                    <td
                      className={`py-3 px-4 text-right font-mono tabular-nums font-semibold ${
                        c.creditBalance > 0 ? 'text-[#B91C1C]' : 'text-[#2E7D5B]'
                      }`}
                    >
                      {c.creditBalance > 0 ? `${cur} ${c.creditBalance.toLocaleString()}` : 'Clear'}
                    </td>
                    <td className="py-3 px-4 text-right">
                      {c.creditBalance > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setPayingCustomer(c);
                            setPayAmount(String(c.creditBalance));
                          }}
                          className="h-8 px-3 rounded-lg border border-[#2E7D5B] text-[#2E7D5B] hover:bg-[#2E7D5B]/5 text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                        >
                          <CreditCard className="w-3.5 h-3.5" />
                          <span>Receive</span>
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Add Customer Modal */}
      {addOpen && (
        <div className="fixed inset-0 z-50 bg-[#2B1D1B]/45 backdrop-blur-[2px] flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white rounded-2xl border border-[#E9DFD9] overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E9DFD9] flex items-center justify-between">
              <h3 className="font-display text-2xl font-semibold text-[#2B1D1B]">New Customer</h3>
              <button
                type="button"
                onClick={() => setAddOpen(false)}
                className="w-9 h-9 flex items-center justify-center text-[#6E5A56] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleAddCustomer} className="p-5 space-y-3.5">
              <label className="block">
                <span className="text-xs font-medium text-[#6E5A56]">Full Name / Shop Name</span>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="mt-1 w-full h-11 px-3 rounded-lg border border-[#E9DFD9] text-sm focus:outline-none focus:border-[#6B1E33]"
                />
              </label>
              <label className="block">
                <span className="text-xs font-medium text-[#6E5A56]">Phone Number</span>
                <input
                  type="text"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+92 3xx xxx xxxx"
                  className="mt-1 w-full h-11 px-3 rounded-lg border border-[#E9DFD9] font-mono text-sm focus:outline-none focus:border-[#6B1E33]"
                />
              </label>
              <label className="block">
                <span className="text-xs font-medium text-[#6E5A56]">Address</span>
                <input
                  type="text"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  className="mt-1 w-full h-11 px-3 rounded-lg border border-[#E9DFD9] text-sm focus:outline-none focus:border-[#6B1E33]"
                />
              </label>
              {canViewWholesale && (
                <div className="grid grid-cols-2 gap-2">
                  {(['retail', 'wholesale'] as const).map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setCustomerType(t)}
                      className={`h-10 rounded-lg border text-xs font-semibold capitalize cursor-pointer ${
                        customerType === t
                          ? 'bg-[#6B1E33] text-white border-[#6B1E33]'
                          : 'bg-[#FAF7F4] text-[#6E5A56] border-[#E9DFD9]'
                      }`}
                    >
                      {t} Tier
                    </button>
                  ))}
                </div>
              )}
              <button
                type="submit"
                disabled={saving}
                className="w-full h-11 rounded-lg bg-[#6B1E33] hover:bg-[#541627] text-white text-sm font-semibold cursor-pointer"
              >
                {saving ? 'Saving...' : 'Save Customer'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Receive Credit Modal */}
      {payingCustomer && (
        <div className="fixed inset-0 z-50 bg-[#2B1D1B]/45 backdrop-blur-[2px] flex items-center justify-center p-4">
          <div className="w-full max-w-sm bg-white rounded-2xl border border-[#E9DFD9] overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E9DFD9] flex items-center justify-between">
              <h3 className="font-display text-2xl font-semibold text-[#2B1D1B]">Receive Credit</h3>
              <button
                type="button"
                onClick={() => setPayingCustomer(null)}
                className="w-9 h-9 flex items-center justify-center text-[#6E5A56] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handlePayCredit} className="p-5 space-y-4">
              <div className="text-sm text-[#6E5A56]">
                <strong className="text-[#2B1D1B]">{payingCustomer.name}</strong>
                <div className="mt-1 font-mono tabular-nums text-[#B91C1C] font-semibold">
                  Balance Due: {cur} {payingCustomer.creditBalance.toLocaleString()}
                </div>
              </div>
              <label className="block">
                <span className="text-xs font-medium text-[#6E5A56]">Amount Received ({cur})</span>
                <input
                  type="number"
                  min={1}
                  max={payingCustomer.creditBalance}
                  step="0.01"
                  required
                  value={payAmount}
                  onChange={(e) => setPayAmount(e.target.value)}
                  className="mt-1 w-full h-11 px-3 rounded-lg border border-[#E9DFD9] font-mono tabular-nums text-sm focus:outline-none focus:border-[#6B1E33]"
                />
              </label>
              <button
                type="submit"
                disabled={saving}
                className="w-full h-11 rounded-lg bg-[#6B1E33] hover:bg-[#541627] text-white text-sm font-semibold cursor-pointer"
              >
                Record Payment
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
