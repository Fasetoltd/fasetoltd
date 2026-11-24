import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Minus,
  PauseCircle,
  Plus,
  Printer,
  ScanBarcode,
  Search,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import {
  createCustomerOfflineSafe,
  submitBillOfflineSafe,
} from '../lib/offlineSync.ts';
import type {
  Bill,
  BillItem,
  Customer,
  PaperWidth,
  PaymentMethod,
  PriceTier,
  PrintJob,
  Product,
  StoreSettings,
} from '../types/pos.ts';
import { resolveEffectivePaperWidth, saveDevicePrinterConfig } from '../lib/thermalPrinter.ts';

interface NewBillViewProps {
  products: Product[];
  customers: Customer[];
  settings: StoreSettings;
  isOwner: boolean;
  canViewWholesale: boolean;
  cashierId: number;
  cashierName: string;
  resumedHoldBill: Bill | null;
  onClearResumedHold: () => void;
  onSettingsUpdated: (settings: StoreSettings) => void;
  onCustomerCreated: (customer: Customer) => void;
  onSaleCompleted: (
    bill: Bill,
    printJob: PrintJob | null,
    offline?: boolean,
    shouldAutoPrint?: boolean,
    paperWidth?: PaperWidth
  ) => void;
  onHoldSaved: () => void;
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
}

export function NewBillView({
  products,
  customers,
  settings,
  isOwner,
  canViewWholesale,
  cashierId,
  cashierName,
  resumedHoldBill,
  onClearResumedHold,
  onSettingsUpdated,
  onCustomerCreated,
  onSaleCompleted,
  onHoldSaved,
  onNotify,
}: NewBillViewProps) {
  const cur = settings.currencySymbol || 'Rs.';

  // Active Bill State (hydrated if resuming a Hold Bill)
  const [holdBillId, setHoldBillId] = useState<number | null>(resumedHoldBill?.id ?? null);
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(() => {
    if (!resumedHoldBill?.customerId) return null;
    return customers.find((c) => c.id === resumedHoldBill.customerId) ?? null;
  });
  const [items, setItems] = useState<BillItem[]>(resumedHoldBill?.items ?? []);
  const [discount, setDiscount] = useState<number>(resumedHoldBill?.discount ?? 0);
  const [labour, setLabour] = useState<number>(resumedHoldBill?.labour ?? 0);
  const [tax, setTax] = useState<number>(resumedHoldBill?.tax ?? 0);

  // Catalog Search & Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('All');

  // Barcode Scanner State (visible only when Owner enables barcodeScannerEnabled)
  const [barcodeInput, setBarcodeInput] = useState('');
  const [scanTier, setScanTier] = useState<PriceTier>(
    canViewWholesale && selectedCustomer?.customerType === 'wholesale' ? 'wholesale' : 'retail'
  );
  const [scanFeedback, setScanFeedback] = useState<{ msg: string; tone: 'success' | 'error' } | null>(null);
  const [togglingScanner, setTogglingScanner] = useState(false);
  const barcodeInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setScanTier(
      canViewWholesale && selectedCustomer?.customerType === 'wholesale' ? 'wholesale' : 'retail'
    );
  }, [selectedCustomer, canViewWholesale]);

  useEffect(() => {
    if (!canViewWholesale) {
      setScanTier('retail');
      setPickTier('retail');
      setNewCustType('retail');
      setPickingProduct(null);
    }
  }, [canViewWholesale]);

  useEffect(() => {
    if (settings.barcodeScannerEnabled) {
      barcodeInputRef.current?.focus();
    }
  }, [settings.barcodeScannerEnabled]);

  // Add-to-Bill Pricing Modal (matches ShopMaster Retail/Wholesale modal)
  const [pickingProduct, setPickingProduct] = useState<Product | null>(null);
  const [pickTier, setPickTier] = useState<PriceTier>('retail');
  const [pickPrice, setPickPrice] = useState<string>('0');
  const [pickQty, setPickQty] = useState<string>('1');

  // Select / Add Customer Modal
  const [customerModalOpen, setCustomerModalOpen] = useState(false);
  const [customerSearch, setCustomerSearch] = useState('');
  const [addingCustomer, setAddingCustomer] = useState(false);
  const [newCustName, setNewCustName] = useState('');
  const [newCustPhone, setNewCustPhone] = useState('');
  const [newCustAddress, setNewCustAddress] = useState('');
  const [newCustType, setNewCustType] = useState<PriceTier>('retail');

  // Bill Payment Modal (matches ShopMaster Payment modal)
  const [paymentModalOpen, setPaymentModalOpen] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('cash');
  const [paidAmountInput, setPaidAmountInput] = useState<string>('0');
  const [autoPrint, setAutoPrint] = useState(true);
  const [paperWidth, setPaperWidth] = useState<PaperWidth>(() =>
    resolveEffectivePaperWidth(settings.defaultPaperWidth)
  );
  const [submitting, setSubmitting] = useState(false);

  const categories = useMemo(() => {
    const set = new Set<string>(['All']);
    for (const p of products) set.add(p.category);
    return Array.from(set);
  }, [products]);

  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return products.filter((p) => {
      if (selectedCategory !== 'All' && p.category !== selectedCategory) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q) ||
        p.size.toLowerCase().includes(q) ||
        p.color.toLowerCase().includes(q)
      );
    });
  }, [products, searchQuery, selectedCategory]);

  const filteredCustomers = useMemo(() => {
    const q = customerSearch.trim().toLowerCase();
    if (!q) return customers;
    return customers.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.phone.toLowerCase().includes(q) ||
        c.address.toLowerCase().includes(q)
    );
  }, [customers, customerSearch]);

  const subTotal = useMemo(
    () => Number(items.reduce((sum, item) => sum + item.lineTotal, 0).toFixed(2)),
    [items]
  );
  const grandTotal = useMemo(
    () => Number(Math.max(0, subTotal - discount + labour + tax).toFixed(2)),
    [subTotal, discount, labour, tax]
  );
  const parsedPaidAmount = Math.min(grandTotal, Math.max(0, Number(paidAmountInput) || 0));
  const creditAmount = Number(Math.max(0, grandTotal - parsedPaidAmount).toFixed(2));

  function openAddToBill(product: Product) {
    const defaultTier: PriceTier =
      canViewWholesale && selectedCustomer?.customerType === 'wholesale' ? 'wholesale' : 'retail';
    setPickingProduct(product);
    setPickTier(defaultTier);
    setPickPrice(String(defaultTier === 'wholesale' ? product.wholesalePrice : product.retailPrice));
    setPickQty('1');
  }

  function handleTierChange(nextTier: PriceTier) {
    if (!pickingProduct) return;
    const resolvedTier: PriceTier = canViewWholesale ? nextTier : 'retail';
    setPickTier(resolvedTier);
    setPickPrice(
      String(resolvedTier === 'wholesale' ? pickingProduct.wholesalePrice : pickingProduct.retailPrice)
    );
  }

  function confirmAddToBill(e: React.FormEvent) {
    e.preventDefault();
    if (!pickingProduct) return;
    const qty = Math.max(1, Math.floor(Number(pickQty) || 1));
    const unitPrice = Math.max(0, Number(pickPrice) || 0);

    if (qty > pickingProduct.stock) {
      onNotify(`Only ${pickingProduct.stock} units available in stock.`, 'error');
      return;
    }

    setItems((prev) => {
      const existingIdx = prev.findIndex(
        (it) => it.productId === pickingProduct.id && it.priceTier === pickTier && it.unitPrice === unitPrice
      );
      if (existingIdx >= 0) {
        const next = [...prev];
        const nextQty = next[existingIdx].qty + qty;
        if (nextQty > pickingProduct.stock) {
          onNotify(`Cannot exceed available stock (${pickingProduct.stock}).`, 'error');
          return prev;
        }
        next[existingIdx] = {
          ...next[existingIdx],
          qty: nextQty,
          lineTotal: Number((nextQty * unitPrice).toFixed(2)),
        };
        return next;
      }
      return [
        ...prev,
        {
          productId: pickingProduct.id,
          productName: pickingProduct.name,
          sku: pickingProduct.sku,
          size: pickingProduct.size,
          color: pickingProduct.color,
          priceTier: pickTier,
          unitPrice,
          qty,
          packed: true,
          lineTotal: Number((qty * unitPrice).toFixed(2)),
        },
      ];
    });
    setPickingProduct(null);
  }

  function handleBarcodeScanSubmit(e: React.FormEvent) {
    e.preventDefault();
    const rawCode = barcodeInput.trim();
    if (!rawCode) return;

    const normalized = rawCode.toLowerCase();
    const matched = products.find((p) => p.sku.trim().toLowerCase() === normalized);

    if (!matched) {
      const msg = `No product matched barcode / SKU "${rawCode}".`;
      setScanFeedback({ msg, tone: 'error' });
      onNotify(msg, 'error');
      setBarcodeInput('');
      barcodeInputRef.current?.focus();
      return;
    }

    if (matched.stock <= 0) {
      const msg = `${matched.name} (${matched.sku}) is out of stock.`;
      setScanFeedback({ msg, tone: 'error' });
      onNotify(msg, 'error');
      setBarcodeInput('');
      barcodeInputRef.current?.focus();
      return;
    }

    const tier: PriceTier = canViewWholesale ? scanTier : 'retail';
    const unitPrice = tier === 'wholesale' ? matched.wholesalePrice : matched.retailPrice;
    const currentInCartQty = items
      .filter((it) => it.productId === matched.id)
      .reduce((sum, it) => sum + it.qty, 0);

    if (currentInCartQty + 1 > matched.stock) {
      const msg = `Cannot exceed available stock (${matched.stock}) for ${matched.name}.`;
      setScanFeedback({ msg, tone: 'error' });
      onNotify(msg, 'error');
      setBarcodeInput('');
      barcodeInputRef.current?.focus();
      return;
    }

    setItems((prev) => {
      const existingIdx = prev.findIndex(
        (it) => it.productId === matched.id && it.priceTier === tier && it.unitPrice === unitPrice
      );
      if (existingIdx >= 0) {
        const next = [...prev];
        const nextQty = next[existingIdx].qty + 1;
        next[existingIdx] = {
          ...next[existingIdx],
          qty: nextQty,
          lineTotal: Number((nextQty * unitPrice).toFixed(2)),
        };
        return next;
      }
      return [
        ...prev,
        {
          productId: matched.id,
          productName: matched.name,
          sku: matched.sku,
          size: matched.size,
          color: matched.color,
          priceTier: tier,
          unitPrice,
          qty: 1,
          packed: true,
          lineTotal: Number(unitPrice.toFixed(2)),
        },
      ];
    });

    setScanFeedback({
      msg: `Added 1× ${matched.name} (${matched.sku}) · ${cur} ${unitPrice.toLocaleString()}`,
      tone: 'success',
    });
    setBarcodeInput('');
    barcodeInputRef.current?.focus();
  }

  async function handleToggleBarcodeScanner() {
    if (!isOwner || togglingScanner) return;
    setTogglingScanner(true);
    try {
      const nextEnabled = !settings.barcodeScannerEnabled;
      const res = await apiRequest<{ settings: StoreSettings }>('/api/settings/barcode-scanner', {
        method: 'PATCH',
        body: { enabled: nextEnabled },
      });
      onSettingsUpdated(res.settings);
      setScanFeedback(null);
      onNotify(
        nextEnabled ? 'Barcode scanner enabled for New Bill.' : 'Barcode scanner switched off.',
        'success'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not update barcode scanner setting.', 'error');
    } finally {
      setTogglingScanner(false);
    }
  }

  function updateItemQty(idx: number, delta: number) {
    setItems((prev) => {
      const target = prev[idx];
      if (!target) return prev;
      const product = products.find((p) => p.id === target.productId);
      const nextQty = target.qty + delta;
      if (nextQty <= 0) {
        return prev.filter((_, i) => i !== idx);
      }
      if (product && nextQty > product.stock) {
        onNotify(`Max available stock for ${target.productName} is ${product.stock}.`, 'error');
        return prev;
      }
      const next = [...prev];
      next[idx] = {
        ...target,
        qty: nextQty,
        lineTotal: Number((nextQty * target.unitPrice).toFixed(2)),
      };
      return next;
    });
  }

  function togglePacked(idx: number) {
    setItems((prev) =>
      prev.map((it, i) => (i === idx ? { ...it, packed: !it.packed } : it))
    );
  }

  function removeItem(idx: number) {
    setItems((prev) => prev.filter((_, i) => i !== idx));
  }

  function resetBill() {
    setHoldBillId(null);
    setSelectedCustomer(null);
    setItems([]);
    setDiscount(0);
    setLabour(0);
    setTax(0);
    onClearResumedHold();
  }

  function openPaymentModal() {
    if (items.length === 0) {
      onNotify('Add at least one product before completing the bill.', 'error');
      return;
    }
    setPaymentMethod('cash');
    setPaidAmountInput(String(grandTotal));
    setPaperWidth(settings.defaultPaperWidth);
    setPaymentModalOpen(true);
  }

  async function handleHoldBill() {
    if (items.length === 0) {
      onNotify('Add at least one product before putting a bill on hold.', 'error');
      return;
    }
    setSubmitting(true);
    try {
      const res = await submitBillOfflineSafe(
        {
          status: 'hold',
          holdBillId,
          customerId: selectedCustomer?.id ?? null,
          customerName: selectedCustomer?.name ?? 'Walking Customer',
          items,
          discount,
          labour,
          tax,
          paymentMethod: 'cash',
          paidAmount: 0,
          autoPrint: false,
        },
        { cashierId, cashierName }
      );
      resetBill();
      onHoldSaved();
      onNotify(
        res.offline
          ? 'Bill saved offline in local storage. It will sync when internet returns.'
          : 'Bill saved to Hold Bills.',
        'success'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to hold bill.', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCompletePayment(e: React.FormEvent) {
    e.preventDefault();
    if (creditAmount > 0 && !selectedCustomer) {
      onNotify('Select or create a named customer to record a Credit balance.', 'error');
      return;
    }
    setSubmitting(true);
    try {
      const res = await submitBillOfflineSafe(
        {
          status: 'completed',
          holdBillId,
          customerId: selectedCustomer?.id ?? null,
          customerName: selectedCustomer?.name ?? 'Walking Customer',
          items,
          discount,
          labour,
          tax,
          paymentMethod,
          paidAmount: parsedPaidAmount,
          autoPrint,
          paperWidth,
        },
        { cashierId, cashierName }
      );
      setPaymentModalOpen(false);
      resetBill();
      onSaleCompleted(res.bill, res.printJob, res.offline, autoPrint, paperWidth);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not complete bill.', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCreateCustomer(e: React.FormEvent) {
    e.preventDefault();
    if (!newCustName.trim()) return;
    try {
      const res = await createCustomerOfflineSafe({
        name: newCustName.trim(),
        phone: newCustPhone.trim(),
        address: newCustAddress.trim(),
        customerType: canViewWholesale ? newCustType : 'retail',
      });
      onCustomerCreated(res.customer);
      setSelectedCustomer(res.customer);
      setAddingCustomer(false);
      setCustomerModalOpen(false);
      setNewCustName('');
      setNewCustPhone('');
      setNewCustAddress('');
      onNotify(
        res.offline
          ? `Customer ${res.customer.name} saved offline (will sync when online).`
          : `Customer ${res.customer.name} selected.`,
        'success'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to create customer.', 'error');
    }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
      {/* LEFT: Catalog Quick-Pick */}
      <div className="lg:col-span-7 bg-white border border-[#E9DFD9] rounded-xl overflow-hidden">
        <div className="p-4 border-b border-[#E9DFD9] space-y-3">
          {/* Owner-Only Quick Toggle for Barcode Scanner */}
          {isOwner && (
            <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#E9DFD9]">
              <div className="inline-flex items-center gap-2 text-xs font-medium text-[#2B1D1B]">
                <ScanBarcode className="w-4 h-4 text-[#6B1E33]" />
                <span>Barcode Scanner Read</span>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={settings.barcodeScannerEnabled}
                disabled={togglingScanner}
                onClick={() => void handleToggleBarcodeScanner()}
                className={`inline-flex items-center gap-2 h-8 px-2.5 rounded-lg border text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60 ${
                  settings.barcodeScannerEnabled
                    ? 'bg-[#F8EFF1] border-[#6B1E33] text-[#6B1E33]'
                    : 'bg-[#FAF7F4] border-[#E9DFD9] text-[#6E5A56] hover:text-[#2B1D1B]'
                }`}
              >
                <span
                  className={`w-7 h-4 rounded-full relative transition-colors inline-block ${
                    settings.barcodeScannerEnabled ? 'bg-[#6B1E33]' : 'bg-[#D6C7C0]'
                  }`}
                >
                  <span
                    className={`w-3 h-3 rounded-full bg-white absolute top-0.5 transition-transform ${
                      settings.barcodeScannerEnabled ? 'translate-x-3.5' : 'translate-x-0.5'
                    }`}
                  />
                </span>
                <span>{settings.barcodeScannerEnabled ? 'ON' : 'OFF'}</span>
              </button>
            </div>
          )}

          {/* Barcode / SKU Scanner Auto-Add Input (shown only when Owner toggles ON) */}
          {settings.barcodeScannerEnabled && (
            <div className="p-3 rounded-lg bg-[#F8EFF1]/70 border border-[#C98A97]/60 space-y-2">
              <form onSubmit={handleBarcodeScanSubmit} className="flex flex-col sm:flex-row gap-2">
                <div className="relative flex-1">
                  <ScanBarcode className="w-4 h-4 text-[#6B1E33] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    ref={barcodeInputRef}
                    type="text"
                    value={barcodeInput}
                    onChange={(e) => setBarcodeInput(e.target.value)}
                    placeholder="Scan barcode or SKU & press Enter to auto-add..."
                    autoComplete="off"
                    className="w-full h-10 pl-9 pr-3 rounded-lg border border-[#C98A97] bg-white font-mono text-xs sm:text-sm text-[#2B1D1B] focus:outline-none focus:border-[#6B1E33]"
                  />
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {canViewWholesale && (
                    <div className="inline-flex items-center p-0.5 bg-white border border-[#E9DFD9] rounded-lg h-10">
                      {(['retail', 'wholesale'] as const).map((t) => (
                        <button
                          key={t}
                          type="button"
                          onClick={() => setScanTier(t)}
                          className={`px-2.5 h-8 rounded-md text-[11px] font-semibold capitalize cursor-pointer ${
                            scanTier === t ? 'bg-[#6B1E33] text-white' : 'text-[#6E5A56] hover:text-[#2B1D1B]'
                          }`}
                        >
                          {t === 'retail' ? 'RT' : 'WS'}
                        </button>
                      ))}
                    </div>
                  )}
                  <button
                    type="submit"
                    className="h-10 px-3.5 rounded-lg bg-[#6B1E33] hover:bg-[#541627] text-white text-xs font-semibold whitespace-nowrap cursor-pointer"
                  >
                    Scan Add
                  </button>
                </div>
              </form>
              {scanFeedback && (
                <div
                  className={`text-xs font-medium ${
                    scanFeedback.tone === 'error' ? 'text-[#B91C1C]' : 'text-[#2E7D5B]'
                  }`}
                >
                  {scanFeedback.msg}
                </div>
              )}
            </div>
          )}

          <div className="flex flex-col sm:flex-row gap-2.5">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-[#6E5A56] absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search product, SKU, size, or color..."
                className="w-full h-11 pl-10 pr-3.5 rounded-lg border border-[#E9DFD9] bg-[#FAF7F4]/70 text-sm text-[#2B1D1B] focus:outline-none focus:border-[#6B1E33] focus:bg-white transition-colors"
              />
            </div>
            <button
              type="button"
              onClick={() => setCustomerModalOpen(true)}
              className="h-11 px-3.5 rounded-lg border border-[#E9DFD9] bg-[#FAF7F4] hover:bg-[#F8EFF1] text-xs font-medium text-[#2B1D1B] inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Users className="w-4 h-4 text-[#6B1E33]" />
              <span className="max-w-[150px] truncate">
                {selectedCustomer ? selectedCustomer.name : 'Walking Customer'}
              </span>
            </button>
          </div>

          {/* Category Filter Tabs */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
            {categories.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setSelectedCategory(cat)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  selectedCategory === cat
                    ? 'bg-[#6B1E33] text-white'
                    : 'bg-[#FAF7F4] text-[#6E5A56] hover:text-[#2B1D1B]'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>
        </div>

        {/* Product List */}
        <div className="divide-y divide-[#E9DFD9] max-h-[560px] overflow-y-auto">
          {filteredProducts.length === 0 ? (
            <div className="p-10 text-center text-sm text-[#6E5A56]">
              No products matched "{searchQuery}". Try searching by product name, SKU, or size.
            </div>
          ) : (
            filteredProducts.map((p) => {
              const outOfStock = p.stock <= 0;
              const lowStock = p.stock > 0 && p.stock <= p.lowStockThreshold;
              return (
                <button
                  key={p.id}
                  type="button"
                  disabled={outOfStock}
                  onClick={() => openAddToBill(p)}
                  className="w-full text-left px-4 py-3.5 hover:bg-[#FAF7F4] transition-colors flex items-center justify-between gap-3 disabled:opacity-45 cursor-pointer"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-[#2B1D1B] truncate">
                      {p.name}
                    </div>
                    <div className="mt-0.5 text-xs text-[#6E5A56] flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="font-mono font-medium text-[#6B1E33]">{p.sku}</span>
                      <span aria-hidden="true">·</span>
                      <span>{p.size}</span>
                      <span aria-hidden="true">·</span>
                      <span>{p.color}</span>
                      <span aria-hidden="true">·</span>
                      <span
                        className={
                          outOfStock
                            ? 'text-[#B91C1C] font-medium'
                            : lowStock
                              ? 'text-[#B45309] font-medium'
                              : 'text-[#2E7D5B]'
                        }
                      >
                        Stock: {p.stock}
                      </span>
                    </div>
                  </div>
                  <div className="text-right shrink-0 font-mono tabular-nums">
                    <div className="text-sm font-semibold text-[#2B1D1B]">
                      {cur} {p.retailPrice.toLocaleString()}
                    </div>
                    {canViewWholesale && (
                      <div className="text-[11px] text-[#6E5A56]">
                        WS {cur} {p.wholesalePrice.toLocaleString()}
                      </div>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* RIGHT: Active Bill & Checkout */}
      <div className="lg:col-span-5 bg-white border border-[#E9DFD9] rounded-xl overflow-hidden flex flex-col">
        <div className="px-4 py-3.5 border-b border-[#E9DFD9] flex items-center justify-between gap-2 bg-[#FAF7F4]/60">
          <div className="min-w-0">
            <div className="text-xs text-[#6E5A56]">
              {holdBillId ? 'Resumed Hold Bill' : 'Active Customer'}
            </div>
            <button
              type="button"
              onClick={() => setCustomerModalOpen(true)}
              className="text-sm font-semibold text-[#2B1D1B] hover:text-[#6B1E33] truncate block cursor-pointer"
            >
              {selectedCustomer ? selectedCustomer.name : 'Walking Customer'}
              {canViewWholesale && selectedCustomer?.customerType === 'wholesale' ? ' · Wholesale' : ''}
            </button>
          </div>
          {items.length > 0 && (
            <button
              type="button"
              onClick={resetBill}
              className="text-xs text-[#6E5A56] hover:text-[#B91C1C] whitespace-nowrap cursor-pointer"
            >
              Clear Bill
            </button>
          )}
        </div>

        {/* Cart Items Table */}
        <div className="min-h-[220px] max-h-[340px] overflow-y-auto divide-y divide-[#E9DFD9]">
          {items.length === 0 ? (
            <div className="py-12 px-4 text-center">
              <p className="text-sm font-medium text-[#2B1D1B]">Bill is empty</p>
              <p className="text-xs text-[#6E5A56] mt-1">
                {canViewWholesale
                  ? 'Tap any product on the left to choose Retail or Wholesale rate and add it here.'
                  : 'Tap any product on the left to add it to the bill.'}
              </p>
            </div>
          ) : (
            items.map((item, idx) => (
              <div key={`${item.productId}-${item.priceTier}-${idx}`} className="px-4 py-3 flex items-start gap-2.5">
                <button
                  type="button"
                  onClick={() => togglePacked(idx)}
                  aria-label={item.packed ? 'Item packed' : 'Mark item packed'}
                  className={`mt-0.5 w-5 h-5 rounded border flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
                    item.packed
                      ? 'bg-[#6B1E33] border-[#6B1E33] text-white'
                      : 'border-[#C98A97] bg-white text-transparent'
                  }`}
                >
                  <Check className="w-3.5 h-3.5" />
                </button>
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-medium text-[#2B1D1B] leading-snug">
                    {item.productName}
                  </div>
                  <div className="text-xs text-[#6E5A56] font-mono mt-0.5">
                    {item.sku} · {item.size} · {item.priceTier === 'wholesale' ? 'Wholesale' : 'Retail'} · {cur}{' '}
                    {item.unitPrice.toLocaleString()}
                  </div>
                  <div className="mt-2 flex items-center justify-between gap-2">
                    <div className="inline-flex items-center border border-[#E9DFD9] rounded-md">
                      <button
                        type="button"
                        onClick={() => updateItemQty(idx, -1)}
                        className="w-7 h-7 flex items-center justify-center text-[#6E5A56] hover:text-[#2B1D1B] cursor-pointer"
                      >
                        <Minus className="w-3.5 h-3.5" />
                      </button>
                      <span className="w-8 text-center text-xs font-mono tabular-nums font-semibold">
                        {item.qty}
                      </span>
                      <button
                        type="button"
                        onClick={() => updateItemQty(idx, 1)}
                        className="w-7 h-7 flex items-center justify-center text-[#6E5A56] hover:text-[#2B1D1B] cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="flex items-center gap-2.5">
                      <span className="font-mono tabular-nums text-sm font-semibold text-[#2B1D1B]">
                        {cur} {item.lineTotal.toLocaleString()}
                      </span>
                      <button
                        type="button"
                        onClick={() => removeItem(idx)}
                        aria-label="Remove item"
                        className="text-[#6E5A56] hover:text-[#B91C1C] cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>

        {/* Totals & Adjustments */}
        <div className="p-4 border-t border-[#E9DFD9] bg-[#FAF7F4]/60 space-y-2.5 text-sm">
          <div className="flex items-center justify-between">
            <span className="text-[#6E5A56]">Sub Total</span>
            <span className="font-mono tabular-nums font-medium">
              {cur} {subTotal.toLocaleString()}
            </span>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <label className="block">
              <span className="text-[11px] text-[#6E5A56]">Discount</span>
              <input
                type="number"
                min={0}
                value={discount || ''}
                onChange={(e) => setDiscount(Math.max(0, Number(e.target.value) || 0))}
                placeholder="0"
                className="mt-0.5 w-full h-9 px-2.5 rounded-md border border-[#E9DFD9] bg-white font-mono tabular-nums text-xs text-right focus:outline-none focus:border-[#6B1E33]"
              />
            </label>
            <label className="block">
              <span className="text-[11px] text-[#6E5A56]">Labour / Delivery</span>
              <input
                type="number"
                min={0}
                value={labour || ''}
                onChange={(e) => setLabour(Math.max(0, Number(e.target.value) || 0))}
                placeholder="0"
                className="mt-0.5 w-full h-9 px-2.5 rounded-md border border-[#E9DFD9] bg-white font-mono tabular-nums text-xs text-right focus:outline-none focus:border-[#6B1E33]"
              />
            </label>
            <label className="block">
              <span className="text-[11px] text-[#6E5A56]">Tax</span>
              <input
                type="number"
                min={0}
                value={tax || ''}
                onChange={(e) => setTax(Math.max(0, Number(e.target.value) || 0))}
                placeholder="0"
                className="mt-0.5 w-full h-9 px-2.5 rounded-md border border-[#E9DFD9] bg-white font-mono tabular-nums text-xs text-right focus:outline-none focus:border-[#6B1E33]"
              />
            </label>
          </div>

          <div className="pt-2.5 border-t border-[#E9DFD9] flex items-center justify-between">
            <span className="font-semibold text-[#2B1D1B]">Grand Total</span>
            <span className="font-mono tabular-nums text-xl font-bold text-[#6B1E33]">
              {cur} {grandTotal.toLocaleString()}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2.5 pt-1">
            <button
              type="button"
              disabled={submitting || items.length === 0}
              onClick={() => void handleHoldBill()}
              className="h-11 rounded-lg border border-[#E9DFD9] bg-white hover:bg-[#FAF7F4] text-[#2B1D1B] text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              <PauseCircle className="w-4 h-4 text-[#B45309]" />
              <span>Hold Bill</span>
            </button>
            <button
              type="button"
              disabled={submitting || items.length === 0}
              onClick={openPaymentModal}
              className="h-11 rounded-lg bg-[#6B1E33] hover:bg-[#541627] text-white text-sm font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              <span>DONE · Pay</span>
            </button>
          </div>
        </div>
      </div>

      {/* MODAL 1: Add To Bill (Retail / Wholesale Toggle) */}
      {pickingProduct && (
        <div className="fixed inset-0 z-50 bg-[#2B1D1B]/45 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="w-full sm:max-w-md bg-white rounded-t-2xl sm:rounded-2xl border border-[#E9DFD9] overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E9DFD9] flex items-center justify-between">
              <h3 className="font-display text-2xl font-semibold text-[#2B1D1B]">Add To Bill</h3>
              <button
                type="button"
                onClick={() => setPickingProduct(null)}
                className="w-9 h-9 flex items-center justify-center text-[#6E5A56] hover:text-[#2B1D1B] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={confirmAddToBill} className="p-5 space-y-4">
              <div>
                <div className="text-base font-semibold text-[#2B1D1B]">{pickingProduct.name}</div>
                <div className="text-xs text-[#6E5A56] mt-1 font-mono">
                  <span className="text-[#6B1E33] font-semibold">{pickingProduct.sku}</span> ·{' '}
                  {pickingProduct.size} · {pickingProduct.color} · Stock: {pickingProduct.stock}
                </div>
              </div>

              {/* Retail / Wholesale Segmented Control (Wholesale only for Manager & Owner) */}
              {canViewWholesale ? (
                <div className="grid grid-cols-2 gap-1.5 p-1 bg-[#FAF7F4] border border-[#E9DFD9] rounded-lg">
                  <button
                    type="button"
                    onClick={() => handleTierChange('retail')}
                    className={`h-10 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                      pickTier === 'retail'
                        ? 'bg-[#6B1E33] text-white'
                        : 'text-[#6E5A56] hover:text-[#2B1D1B]'
                    }`}
                  >
                    Retail ({cur} {pickingProduct.retailPrice.toLocaleString()})
                  </button>
                  <button
                    type="button"
                    onClick={() => handleTierChange('wholesale')}
                    className={`h-10 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                      pickTier === 'wholesale'
                        ? 'bg-[#6B1E33] text-white'
                        : 'text-[#6E5A56] hover:text-[#2B1D1B]'
                    }`}
                  >
                    Wholesale ({cur} {pickingProduct.wholesalePrice.toLocaleString()})
                  </button>
                </div>
              ) : (
                <div className="px-3.5 py-2.5 rounded-lg bg-[#FAF7F4] border border-[#E9DFD9] flex items-center justify-between text-xs">
                  <span className="font-medium text-[#6E5A56]">Retail Rate</span>
                  <span className="font-mono tabular-nums font-semibold text-[#2B1D1B]">
                    {cur} {pickingProduct.retailPrice.toLocaleString()}
                  </span>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="text-xs font-medium text-[#6E5A56]">Item Price ({cur})</span>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    required
                    value={pickPrice}
                    onChange={(e) => setPickPrice(e.target.value)}
                    className="mt-1 w-full h-11 px-3 rounded-lg border border-[#E9DFD9] font-mono tabular-nums text-sm focus:outline-none focus:border-[#6B1E33]"
                  />
                </label>
                <label className="block">
                  <span className="text-xs font-medium text-[#6E5A56]">Quantity</span>
                  <input
                    type="number"
                    min={1}
                    max={pickingProduct.stock}
                    required
                    value={pickQty}
                    onChange={(e) => setPickQty(e.target.value)}
                    className="mt-1 w-full h-11 px-3 rounded-lg border border-[#E9DFD9] font-mono tabular-nums text-sm focus:outline-none focus:border-[#6B1E33]"
                  />
                </label>
              </div>

              <div className="pt-2 border-t border-[#E9DFD9] flex items-center justify-between">
                <span className="text-sm text-[#6E5A56]">Line Total</span>
                <span className="font-mono tabular-nums text-xl font-bold text-[#6B1E33]">
                  {cur} {((Number(pickPrice) || 0) * Math.max(1, Number(pickQty) || 1)).toLocaleString()}
                </span>
              </div>

              <button
                type="submit"
                className="w-full h-11 rounded-lg bg-[#6B1E33] hover:bg-[#541627] text-white text-sm font-semibold cursor-pointer"
              >
                Add To Bill
              </button>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: Select or Add Customer */}
      {customerModalOpen && (
        <div className="fixed inset-0 z-50 bg-[#2B1D1B]/45 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="w-full sm:max-w-md bg-white rounded-t-2xl sm:rounded-2xl border border-[#E9DFD9] overflow-hidden max-h-[85vh] flex flex-col">
            <div className="px-5 py-4 border-b border-[#E9DFD9] flex items-center justify-between">
              <h3 className="font-display text-2xl font-semibold text-[#2B1D1B]">
                {addingCustomer ? 'Add New Customer' : 'Select Customer'}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setCustomerModalOpen(false);
                  setAddingCustomer(false);
                }}
                className="w-9 h-9 flex items-center justify-center text-[#6E5A56] hover:text-[#2B1D1B] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {addingCustomer ? (
              <form onSubmit={handleCreateCustomer} className="p-5 space-y-3.5">
                <label className="block">
                  <span className="text-xs font-medium text-[#6E5A56]">Customer / Shop Name</span>
                  <input
                    type="text"
                    required
                    value={newCustName}
                    onChange={(e) => setNewCustName(e.target.value)}
                    placeholder="e.g. Ayesha Boutique"
                    className="mt-1 w-full h-11 px-3 rounded-lg border border-[#E9DFD9] text-sm focus:outline-none focus:border-[#6B1E33]"
                  />
                </label>
                <label className="block">
                  <span className="text-xs font-medium text-[#6E5A56]">Phone Number</span>
                  <input
                    type="text"
                    value={newCustPhone}
                    onChange={(e) => setNewCustPhone(e.target.value)}
                    placeholder="+92 300 ..."
                    className="mt-1 w-full h-11 px-3 rounded-lg border border-[#E9DFD9] font-mono text-sm focus:outline-none focus:border-[#6B1E33]"
                  />
                </label>
                <label className="block">
                  <span className="text-xs font-medium text-[#6E5A56]">Address</span>
                  <input
                    type="text"
                    value={newCustAddress}
                    onChange={(e) => setNewCustAddress(e.target.value)}
                    placeholder="Market / City"
                    className="mt-1 w-full h-11 px-3 rounded-lg border border-[#E9DFD9] text-sm focus:outline-none focus:border-[#6B1E33]"
                  />
                </label>
                {canViewWholesale && (
                  <div className="grid grid-cols-2 gap-2">
                    {(['retail', 'wholesale'] as const).map((t) => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => setNewCustType(t)}
                        className={`h-10 rounded-lg border text-xs font-semibold capitalize cursor-pointer ${
                          newCustType === t
                            ? 'bg-[#6B1E33] text-white border-[#6B1E33]'
                            : 'bg-[#FAF7F4] text-[#6E5A56] border-[#E9DFD9]'
                        }`}
                      >
                        {t} Customer
                      </button>
                    ))}
                  </div>
                )}
                <div className="flex gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setAddingCustomer(false)}
                    className="flex-1 h-11 rounded-lg border border-[#E9DFD9] text-xs font-semibold text-[#6E5A56] cursor-pointer"
                  >
                    Back
                  </button>
                  <button
                    type="submit"
                    className="flex-1 h-11 rounded-lg bg-[#6B1E33] text-white text-xs font-semibold cursor-pointer"
                  >
                    Save & Select
                  </button>
                </div>
              </form>
            ) : (
              <div className="p-4 flex flex-col gap-3 overflow-hidden">
                <button
                  type="button"
                  onClick={() => setAddingCustomer(true)}
                  className="w-full h-10 rounded-lg bg-[#6B1E33] hover:bg-[#541627] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <UserPlus className="w-4 h-4" />
                  <span>Add New Customer</span>
                </button>
                <input
                  type="text"
                  value={customerSearch}
                  onChange={(e) => setCustomerSearch(e.target.value)}
                  placeholder="Search customer by name or phone..."
                  className="w-full h-10 px-3 rounded-lg border border-[#E9DFD9] bg-[#FAF7F4]/60 text-sm focus:outline-none focus:border-[#6B1E33]"
                />
                <div className="overflow-y-auto divide-y divide-[#E9DFD9] max-h-72">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedCustomer(null);
                      setCustomerModalOpen(false);
                    }}
                    className="w-full text-left py-3 px-2 hover:bg-[#FAF7F4] flex items-center justify-between cursor-pointer"
                  >
                    <div>
                      <div className="text-sm font-semibold text-[#2B1D1B]">Walking Customer</div>
                      <div className="text-xs text-[#6E5A56]">Default retail cash/bank counter sale</div>
                    </div>
                    <Plus className="w-4 h-4 text-[#6B1E33]" />
                  </button>
                  {filteredCustomers.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => {
                        setSelectedCustomer(c);
                        setCustomerModalOpen(false);
                      }}
                      className="w-full text-left py-3 px-2 hover:bg-[#FAF7F4] flex items-center justify-between gap-2 cursor-pointer"
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-[#2B1D1B] truncate">{c.name}</div>
                        <div className="text-xs text-[#6E5A56]">
                          {canViewWholesale
                            ? c.customerType === 'wholesale'
                              ? 'Wholesale'
                              : 'Retail'
                            : 'Customer'}
                          {c.phone ? ` · ${c.phone}` : ''}
                          {c.creditBalance > 0
                            ? ` · Due ${cur} ${c.creditBalance.toLocaleString()}`
                            : ''}
                        </div>
                      </div>
                      <Plus className="w-4 h-4 text-[#6B1E33] shrink-0" />
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* MODAL 3: Bill Payment & Print */}
      {paymentModalOpen && (
        <div className="fixed inset-0 z-50 bg-[#2B1D1B]/45 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="w-full sm:max-w-md bg-white rounded-t-2xl sm:rounded-2xl border border-[#E9DFD9] overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E9DFD9] flex items-center justify-between">
              <h3 className="font-display text-2xl font-semibold text-[#2B1D1B]">Bill Payment</h3>
              <button
                type="button"
                onClick={() => setPaymentModalOpen(false)}
                className="w-9 h-9 flex items-center justify-center text-[#6E5A56] hover:text-[#2B1D1B] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCompletePayment} className="p-5 space-y-4">
              <div className="text-center pb-3 border-b border-[#E9DFD9]">
                <div className="text-xs text-[#6E5A56]">
                  {selectedCustomer ? selectedCustomer.name : 'Walking Customer'}
                </div>
                <div className="mt-1 font-mono tabular-nums text-2xl font-bold text-[#2B1D1B]">
                  Total Bill: {cur} {grandTotal.toLocaleString()}
                </div>
              </div>

              <div>
                <span className="text-xs font-medium text-[#6E5A56] block mb-1.5">Payment Method</span>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      { id: 'cash', label: 'Cash' },
                      { id: 'bank', label: 'Bank' },
                      { id: 'credit', label: 'Credit' },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => {
                        setPaymentMethod(m.id);
                        if (m.id === 'credit') {
                          setPaidAmountInput('0');
                        } else {
                          setPaidAmountInput(String(grandTotal));
                        }
                      }}
                      className={`h-10 rounded-lg border text-xs font-semibold cursor-pointer ${
                        paymentMethod === m.id
                          ? 'bg-[#6B1E33] text-white border-[#6B1E33]'
                          : 'bg-[#FAF7F4] text-[#6E5A56] border-[#E9DFD9]'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="text-xs font-medium text-[#6E5A56]">Paid Amount ({cur})</span>
                  <input
                    type="number"
                    min={0}
                    max={grandTotal}
                    step="0.01"
                    value={paidAmountInput}
                    onChange={(e) => setPaidAmountInput(e.target.value)}
                    className="mt-1 w-full h-11 px-3 rounded-lg border border-[#E9DFD9] font-mono tabular-nums text-sm focus:outline-none focus:border-[#6B1E33]"
                  />
                </label>
                <label className="block">
                  <span className="text-xs font-medium text-[#6E5A56]">Credit Amount ({cur})</span>
                  <input
                    type="text"
                    readOnly
                    value={creditAmount.toLocaleString()}
                    className="mt-1 w-full h-11 px-3 rounded-lg border border-[#E9DFD9] bg-[#FAF7F4] font-mono tabular-nums text-sm text-[#B91C1C]"
                  />
                </label>
              </div>

              {creditAmount > 0 && !selectedCustomer && (
                <div className="text-xs text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded-lg px-3 py-2">
                  Please close and select a named customer to put {cur} {creditAmount.toLocaleString()} on credit.
                </div>
              )}

              <div className="pt-2 border-t border-[#E9DFD9] flex items-center justify-between gap-3">
                <label className="inline-flex items-center gap-2 text-xs text-[#2B1D1B] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoPrint}
                    onChange={(e) => setAutoPrint(e.target.checked)}
                    className="accent-[#6B1E33] w-4 h-4"
                  />
                  <span>Print Thermal Receipt</span>
                </label>
                <div className="inline-flex items-center gap-1 bg-[#FAF7F4] border border-[#E9DFD9] rounded-md p-0.5">
                  {(['58mm', '80mm'] as const).map((w) => (
                    <button
                      key={w}
                      type="button"
                      onClick={() => {
                        setPaperWidth(w);
                        saveDevicePrinterConfig({ paperWidthOverride: w });
                      }}
                      className={`px-2 py-1 text-[11px] font-mono rounded cursor-pointer ${
                        paperWidth === w ? 'bg-[#6B1E33] text-white' : 'text-[#6E5A56]'
                      }`}
                    >
                      {w}
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full h-11 rounded-lg bg-[#6B1E33] hover:bg-[#541627] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
              >
                <Printer className="w-4 h-4" />
                <span>{submitting ? 'Saving Bill...' : autoPrint ? 'Complete & Print Bill' : 'Complete Bill'}</span>
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
