import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  Bluetooth,
  BluetoothConnected,
  Clock,
  History,
  LogOut,
  Menu,
  Package,
  Printer,
  RotateCcw,
  Share2,
  ShieldCheck,
  ShoppingBag,
  Smartphone,
  UserCog,
  Users,
  X,
} from 'lucide-react';
import {
  apiRequest,
  buildApiUrl,
  getAuthToken,
  isNetworkOfflineError,
  setAuthToken,
  setUnauthorizedHandler,
} from './lib/api.ts';
import {
  hasPendingOfflineMutations,
  loadWorkspaceCache,
  recordBillPrintOfflineSafe,
  saveWorkspaceCache,
  subscribeWorkspaceCache,
  syncOfflineQueue,
} from './lib/offlineSync.ts';
import {
  detectPlatformCapabilities,
  dispatchThermalPrint,
  getBluetoothPrinterState,
  loadDevicePrinterConfig,
  resolveEffectivePaperWidth,
  saveDevicePrinterConfig,
  subscribeBluetoothPrinterState,
  subscribeDevicePrinterConfig,
} from './lib/thermalPrinter.ts';
import type {
  BluetoothPrinterState,
  DevicePrintMode,
  DevicePrinterConfig,
} from './lib/thermalPrinter.ts';
import { AuthScreen } from './components/AuthScreen.tsx';
import { DashboardView } from './components/DashboardView.tsx';
import { NewBillView } from './components/NewBillView.tsx';
import { ProductsView } from './components/ProductsView.tsx';
import { BillsView } from './components/BillsView.tsx';
import { ReturnsView } from './components/ReturnsView.tsx';
import { CustomersView } from './components/CustomersView.tsx';
import { StaffView } from './components/StaffView.tsx';
import { AuditLogView } from './components/AuditLogView.tsx';
import { PrinterAndHostingView } from './components/PrinterAndHostingView.tsx';
import { ThermalReceipt } from './components/ThermalReceipt.tsx';
import { PWAInstallButton } from './components/PWAInstallButton.tsx';
import { OfflineIndicator } from './components/OfflineIndicator.tsx';
import { VELVORA_LOGO_PATH } from './types/pos.ts';
import type {
  AuthUser,
  Bill,
  Customer,
  PagePermission,
  PaperWidth,
  PrintJob,
  Product,
  ReceiptPayload,
  StoreSettings,
} from './types/pos.ts';

type NavTab =
  | 'dashboard'
  | 'new-sale'
  | 'products'
  | 'returns'
  | 'hold'
  | 'history'
  | 'customers'
  | 'staff'
  | 'audit-log'
  | 'printer';

function hasPerm(user: AuthUser | null, perm: PagePermission): boolean {
  if (!user) return false;
  if (user.role === 'admin') return true;
  return Array.isArray(user.permissions) && user.permissions.includes(perm);
}

const TAB_ORDER: NavTab[] = [
  'dashboard',
  'new-sale',
  'products',
  'returns',
  'hold',
  'history',
  'customers',
  'staff',
  'audit-log',
  'printer',
];

function resolveDefaultTab(u: AuthUser): NavTab {
  if (hasPerm(u, 'dashboard') && u.role === 'admin') return 'dashboard';
  if (hasPerm(u, 'new-sale')) return 'new-sale';
  for (const tab of TAB_ORDER) {
    if (hasPerm(u, tab)) return tab;
  }
  return 'new-sale';
}

const DEFAULT_SETTINGS: StoreSettings = {
  storeName: 'VelVora',
  tagline: 'Ladies Undergarments Boutique',
  address: 'Shop# 04 Rasheed Market, Quaid-e-Azam Road, Mailsi',
  phone: '+92 326 966 9432',
  currencySymbol: 'Rs.',
  defaultPaperWidth: '80mm',
  receiptFooter: 'Thank you for shopping at VelVora. Exchange within 3 days with receipt.',
  printerName: 'Counter Thermal 80mm',
  hasBridgeToken: false,
  barcodeScannerEnabled: false,
};

export default function App() {
  const [booting, setBooting] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [envPasscodeActive, setEnvPasscodeActive] = useState(false);
  const [storePublicInfo, setStorePublicInfo] = useState({
    storeName: DEFAULT_SETTINGS.storeName,
    tagline: DEFAULT_SETTINGS.tagline,
    address: DEFAULT_SETTINGS.address,
    phone: DEFAULT_SETTINGS.phone,
  });

  const [user, setUser] = useState<AuthUser | null>(null);
  const [activeTab, setActiveTab] = useState<NavTab>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Core App Data
  const [settings, setSettings] = useState<StoreSettings>(DEFAULT_SETTINGS);
  const [products, setProducts] = useState<Product[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [bills, setBills] = useState<Bill[]>([]);
  const [printJobs, setPrintJobs] = useState<PrintJob[]>([]);

  // Resumed Hold Bill & Return Lookup Seed
  const [resumedHoldBill, setResumedHoldBill] = useState<Bill | null>(null);
  const [returnQuerySeed, setReturnQuerySeed] = useState('');

  // Receipt Modal & Multi-Mode Thermal Print State (RawBT, BLE Bluetooth, iOS Share, Browser)
  const [receiptModal, setReceiptModal] = useState<{
    payload: ReceiptPayload;
    paperWidth: PaperWidth;
    billId: number | null;
  } | null>(null);
  const [printingBusy, setPrintingBusy] = useState(false);
  const printingRef = useRef(false);
  const [counterAutoPrint, setCounterAutoPrint] = useState(false);
  const counterAutoPrintRef = useRef(false);
  counterAutoPrintRef.current = counterAutoPrint;

  const platformCaps = useMemo(() => detectPlatformCapabilities(), []);
  const [devicePrinterConfig, setDevicePrinterConfig] = useState<DevicePrinterConfig>(() =>
    loadDevicePrinterConfig()
  );
  const devicePrinterConfigRef = useRef(devicePrinterConfig);
  devicePrinterConfigRef.current = devicePrinterConfig;
  const [blePrinterState, setBlePrinterState] = useState<BluetoothPrinterState>(() =>
    getBluetoothPrinterState()
  );

  useEffect(() => {
    const unsubCfg = subscribeDevicePrinterConfig(setDevicePrinterConfig);
    const unsubBle = subscribeBluetoothPrinterState(setBlePrinterState);
    return () => {
      unsubCfg();
      unsubBle();
    };
  }, []);

  // Toast Notifications
  const [toast, setToast] = useState<{ msg: string; tone: 'success' | 'error' } | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const notify = useCallback((msg: string, tone: 'success' | 'error' = 'success') => {
    setToast({ msg, tone });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3800);
  }, []);

  // Boot: Check server auth setup state
  useEffect(() => {
    async function boot() {
      try {
        const status = await apiRequest<{
          needsSetup: boolean;
          envPasscodeActive: boolean;
          store: typeof storePublicInfo;
        }>('/api/auth/status');
        setNeedsSetup(status.needsSetup);
        setEnvPasscodeActive(status.envPasscodeActive);
        if (status.store) setStorePublicInfo(status.store);
      } catch {
        // fallback defaults
      } finally {
        setBooting(false);
      }
    }
    void boot();
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setUser(null);
      setResumedHoldBill(null);
      setMobileMenuOpen(false);
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  const hydrateFromLocalCache = useCallback(() => {
    const cached = loadWorkspaceCache();
    if (!cached) return false;
    setSettings(cached.settings);
    setProducts(cached.products);
    setCustomers(cached.customers);
    setBills(cached.bills);
    setPrintJobs(cached.printJobs);
    return true;
  }, []);

  useEffect(() => {
    return subscribeWorkspaceCache((snapshot) => {
      setSettings(snapshot.settings);
      setProducts(snapshot.products);
      setCustomers(snapshot.customers);
      setBills(snapshot.bills);
      setPrintJobs(snapshot.printJobs);
    });
  }, []);

  const loadWorkspaceData = useCallback(
    async (forceNetwork = false) => {
      if (!navigator.onLine || (!forceNetwork && hasPendingOfflineMutations())) {
        hydrateFromLocalCache();
        return;
      }
      try {
        const [meRes, settingsRes, prodRes, custRes, billsRes, jobsRes] = await Promise.all([
          apiRequest<{ user: AuthUser }>('/api/auth/me'),
          apiRequest<{ settings: StoreSettings }>('/api/settings'),
          apiRequest<{ products: Product[] }>('/api/products'),
          apiRequest<{ customers: Customer[] }>('/api/customers'),
          apiRequest<{ bills: Bill[] }>('/api/bills'),
          apiRequest<{ jobs: PrintJob[] }>('/api/print-jobs'),
        ]);
        setUser(meRes.user);
        setSettings(settingsRes.settings);
        setProducts(prodRes.products);
        setCustomers(custRes.customers);
        setBills(billsRes.bills);
        setPrintJobs(jobsRes.jobs);
        saveWorkspaceCache({
          settings: settingsRes.settings,
          products: prodRes.products,
          customers: custRes.customers,
          bills: billsRes.bills,
          printJobs: jobsRes.jobs,
        });
      } catch (err) {
        if (isNetworkOfflineError(err)) {
          hydrateFromLocalCache();
          return;
        }
        notify(err instanceof Error ? err.message : 'Failed to sync store data.', 'error');
      }
    },
    [hydrateFromLocalCache, notify]
  );

  const runOfflineSync = useCallback(
    async (silentIfEmpty = false) => {
      if (!navigator.onLine) {
        if (!silentIfEmpty) {
          notify('Internet is offline. Pending data is saved safely in local storage.', 'error');
        }
        return;
      }
      const res = await syncOfflineQueue();
      if (res.syncedCount > 0) {
        if (res.remainingCount === 0) {
          await loadWorkspaceData(true);
        }
        notify(
          `Synced ${res.syncedCount} offline record${res.syncedCount === 1 ? '' : 's'} to database.`,
          'success'
        );
      } else if (!silentIfEmpty && res.remainingCount === 0 && res.failedMessages.length === 0) {
        await loadWorkspaceData(true);
        notify('All records are already synced with database.', 'success');
      }
      if (res.failedMessages.length > 0) {
        notify(res.failedMessages[0], 'error');
      }
    },
    [loadWorkspaceData, notify]
  );

  const runBrowserPrintAfterPaint = useCallback(() => {
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        window.print();
      });
    });
  }, []);

  const triggerBrowserPrint = useCallback(
    (payload: ReceiptPayload, paperWidth: PaperWidth, billId: number | null) => {
      if (printingRef.current) return;
      const cfg = devicePrinterConfigRef.current;
      const effectiveWidth = resolveEffectivePaperWidth(paperWidth, cfg);

      // If this device is configured for RawBT, Bluetooth BLE, or Share Image, dispatch directly
      if (cfg.mode !== 'browser') {
        printingRef.current = true;
        setPrintingBusy(true);
        void dispatchThermalPrint(payload, effectiveWidth, cfg.mode)
          .then((res) => {
            notify(res.message, 'success');
          })
          .catch((err) => {
            notify(err instanceof Error ? err.message : 'Thermal print failed.', 'error');
          })
          .finally(() => {
            printingRef.current = false;
            setPrintingBusy(false);
          });
        return;
      }

      printingRef.current = true;
      setPrintingBusy(true);
      setReceiptModal({ payload, paperWidth: effectiveWidth, billId });

      const finish = () => {
        printingRef.current = false;
        setPrintingBusy(false);
        window.removeEventListener('afterprint', finish);
      };
      window.addEventListener('afterprint', finish, { once: true });

      window.setTimeout(() => {
        runBrowserPrintAfterPaint();
        window.setTimeout(finish, 1200);
      }, 120);
    },
    [notify, runBrowserPrintAfterPaint]
  );

  const printedBillIdsRef = useRef<Set<number>>(new Set());

  const handlePrintReceiptModal = useCallback(
    async (modeOverride?: DevicePrintMode) => {
      if (!receiptModal || printingRef.current) return;
      printingRef.current = true;
      setPrintingBusy(true);

      const activeMode = modeOverride ?? devicePrinterConfigRef.current.mode;
      const billId = receiptModal.billId;
      const isSalesBill = Boolean(billId) && !receiptModal.payload.isReturnSlip;
      let resolvedDuplicate =
        Boolean(receiptModal.payload.isDuplicate) ||
        (isSalesBill && billId !== null && printedBillIdsRef.current.has(billId));

      if (isSalesBill && billId) {
        try {
          const res = await recordBillPrintOfflineSafe(billId);
          resolvedDuplicate = res.isDuplicate;
          setBills((prev) =>
            prev.map((b) => (b.id === billId ? { ...b, printCount: res.printCount } : b))
          );
        } catch {
          // Offline or network hiccup: rely on local duplicate tracker so counter printing is never blocked
        }
        printedBillIdsRef.current.add(billId);
        setReceiptModal((prev) =>
          prev ? { ...prev, payload: { ...prev.payload, isDuplicate: resolvedDuplicate } } : null
        );
      }

      const payloadToPrint: ReceiptPayload = {
        ...receiptModal.payload,
        isDuplicate: resolvedDuplicate,
      };

      // Non-browser direct modes: RawBT (Android), Web Bluetooth BLE, or iOS/Mobile Share PNG
      if (activeMode !== 'browser') {
        try {
          const res = await dispatchThermalPrint(
            payloadToPrint,
            receiptModal.paperWidth,
            activeMode
          );
          notify(res.message, 'success');
          if (isSalesBill && billId) {
            setReceiptModal((prev) =>
              prev && prev.billId === billId
                ? { ...prev, payload: { ...prev.payload, isDuplicate: true } }
                : prev
            );
          }
        } catch (err) {
          notify(
            err instanceof Error ? err.message : 'Could not print to thermal printer.',
            'error'
          );
        } finally {
          printingRef.current = false;
          setPrintingBusy(false);
        }
        return;
      }

      // Standard Browser / System Print (USB, AirPrint, Android Print Service)
      let unlocked = false;
      const unlock = () => {
        if (unlocked) return;
        unlocked = true;
        printingRef.current = false;
        setPrintingBusy(false);
      };

      const handleAfterPrint = () => {
        unlock();
        if (isSalesBill && billId) {
          setReceiptModal((prev) =>
            prev && prev.billId === billId
              ? { ...prev, payload: { ...prev.payload, isDuplicate: true } }
              : prev
          );
        }
      };

      window.addEventListener('afterprint', handleAfterPrint, { once: true });

      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          window.print();
          window.setTimeout(unlock, 1500);
        });
      });
    },
    [notify, receiptModal]
  );

  // Subscribe to SSE Print Queue & Offline-to-Online Auto-Sync when signed in
  const signedInUserId = user?.id ?? null;
  useEffect(() => {
    if (!signedInUserId) return;

    hydrateFromLocalCache();

    if (hasPendingOfflineMutations() && navigator.onLine) {
      void runOfflineSync(true);
    } else {
      void loadWorkspaceData();
    }

    const handleOnline = () => {
      if (hasPendingOfflineMutations()) {
        void runOfflineSync(true);
      } else {
        void loadWorkspaceData();
      }
    };
    window.addEventListener('online', handleOnline);

    const syncInterval = window.setInterval(() => {
      if (navigator.onLine && hasPendingOfflineMutations()) {
        void runOfflineSync(true);
      }
    }, 15000);

    const token = getAuthToken();
    let es: EventSource | null = null;
    if (token) {
      es = new EventSource(buildApiUrl(`/api/print-jobs/stream?token=${encodeURIComponent(token)}`));

      es.addEventListener('new_job', (ev) => {
        try {
          const job = JSON.parse((ev as MessageEvent).data) as PrintJob;
          setPrintJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)]);
          if (counterAutoPrintRef.current) {
            triggerBrowserPrint(job.payload, job.paperWidth, job.billId);
            void apiRequest(`/api/print-jobs/${job.id}`, {
              method: 'PATCH',
              body: { status: 'printed' },
            });
          }
        } catch {
          // ignore parse issue
        }
      });

      es.addEventListener('job_updated', (ev) => {
        try {
          const job = JSON.parse((ev as MessageEvent).data) as PrintJob;
          setPrintJobs((prev) => prev.map((j) => (j.id === job.id ? job : j)));
        } catch {
          // ignore
        }
      });
    }

    return () => {
      window.removeEventListener('online', handleOnline);
      window.clearInterval(syncInterval);
      if (es) es.close();
    };
  }, [signedInUserId, hydrateFromLocalCache, loadWorkspaceData, runOfflineSync, triggerBrowserPrint]);

  function handleAuthenticated(loggedInUser: AuthUser) {
    setUser(loggedInUser);
    setNeedsSetup(false);
    setActiveTab(resolveDefaultTab(loggedInUser));
  }

  function handleLogout() {
    setAuthToken(null);
    setUser(null);
    setResumedHoldBill(null);
    setMobileMenuOpen(false);
  }

  function billToReceiptPayload(bill: Bill): ReceiptPayload {
    return {
      isDuplicate: (bill.printCount ?? 0) > 0,
      storeName: settings.storeName,
      tagline: settings.tagline,
      address: settings.address,
      phone: settings.phone,
      currencySymbol: settings.currencySymbol,
      receiptFooter: settings.receiptFooter,
      billNumber: bill.billNumber,
      createdAt: bill.createdAt,
      customerName: bill.customerName,
      cashierName: bill.createdByName,
      paymentMethod: bill.paymentMethod,
      subTotal: bill.subTotal,
      discount: bill.discount,
      labour: bill.labour,
      tax: bill.tax,
      grandTotal: bill.grandTotal,
      paidAmount: bill.paidAmount,
      creditAmount: bill.creditAmount,
      items: bill.items.map((it) => ({
        name: it.productName,
        sku: it.sku,
        size: it.size,
        color: it.color,
        priceTier: it.priceTier,
        unitPrice: it.unitPrice,
        qty: it.qty,
        lineTotal: it.lineTotal,
      })),
    };
  }

  async function handleQueuePrintForBill(bill: Bill) {
    try {
      const res = await apiRequest<{ job: PrintJob }>('/api/print-jobs', {
        method: 'POST',
        body: { billId: bill.id, paperWidth: settings.defaultPaperWidth },
      });
      setPrintJobs((prev) => [res.job, ...prev.filter((j) => j.id !== res.job.id)]);
      notify(`Bill ${bill.billNumber} sent to Cloud Print Queue.`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to queue print job.', 'error');
    }
  }

  if (booting) {
    return (
      <div className="min-h-screen bg-[#FAF7F4] flex flex-col items-center justify-center gap-3">
        <img src={VELVORA_LOGO_PATH} alt="VelVora mark" className="w-14 h-14 animate-pulse" />
        <div className="font-display text-2xl font-semibold text-[#2B1D1B]">VelVora</div>
      </div>
    );
  }

  if (!user) {
    return (
      <>
        <AuthScreen
          needsSetup={needsSetup}
          envPasscodeActive={envPasscodeActive}
          storeInfo={storePublicInfo}
          onAuthenticated={handleAuthenticated}
        />
        <OfflineIndicator />
      </>
    );
  }

  const canDashboard = hasPerm(user, 'dashboard');
  const canNewSale = hasPerm(user, 'new-sale');
  const canProducts = hasPerm(user, 'products');
  const canManageProducts = hasPerm(user, 'manage-products');
  const canReturns = hasPerm(user, 'returns');
  const canHold = hasPerm(user, 'hold');
  const canHistory = hasPerm(user, 'history');
  const canManageBills = hasPerm(user, 'manage-bills');
  const canCustomers = hasPerm(user, 'customers');
  const canStaff = hasPerm(user, 'staff');
  const canAuditLog = hasPerm(user, 'audit-log');
  const canPrinter = hasPerm(user, 'printer');

  const holdCount = bills.filter((b) => b.status === 'hold').length;
  const pendingPrintCount = printJobs.filter((j) => j.status === 'pending' || j.status === 'printing').length;

  const allNavItems: Array<{
    id: NavTab;
    label: string;
    shortLabel: string;
    icon: typeof ShoppingBag;
    allowed: boolean;
    count?: number;
  }> = [
    { id: 'dashboard', label: 'Sales & Reports', shortLabel: 'Home', icon: BarChart3, allowed: canDashboard },
    { id: 'new-sale', label: 'New Bill', shortLabel: 'New Sale', icon: ShoppingBag, allowed: canNewSale },
    { id: 'products', label: 'Products', shortLabel: 'Products', icon: Package, allowed: canProducts },
    { id: 'returns', label: 'Returns (7-Day)', shortLabel: 'Returns', icon: RotateCcw, allowed: canReturns },
    { id: 'hold', label: 'Hold Bills', shortLabel: 'Hold', icon: Clock, allowed: canHold, count: holdCount },
    { id: 'history', label: 'Bill History', shortLabel: 'History', icon: History, allowed: canHistory },
    { id: 'customers', label: 'Customers & Credit', shortLabel: 'Clients', icon: Users, allowed: canCustomers },
    { id: 'staff', label: 'Staff Accounts', shortLabel: 'Staff', icon: UserCog, allowed: canStaff },
    { id: 'audit-log', label: 'Audit Log', shortLabel: 'Audit', icon: ShieldCheck, allowed: canAuditLog },
    {
      id: 'printer',
      label: 'Printers & Bluetooth',
      shortLabel: 'Printer',
      icon: Printer,
      allowed: canPrinter,
      count: pendingPrintCount,
    },
  ];
  const navItems = allNavItems.filter((item) => item.allowed);

  const effectiveTab: NavTab = navItems.some((item) => item.id === activeTab)
    ? activeTab
    : (navItems[0]?.id ?? 'new-sale');

  const mobilePrimaryTabs = navItems.slice(0, 4).map((item) => item.id);

  const currentTabMeta = navItems.find((n) => n.id === effectiveTab) ?? navItems[0];

  return (
    <>
    <div className="velvora-app-shell min-h-screen bg-[#FAF7F4] text-[#2B1D1B] flex">
      {/* DESKTOP SIDEBAR (256px) */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:fixed lg:inset-y-0 bg-white border-r border-[#E9DFD9]">
        {/* Persistent VelVora Logo & Brand Wordmark */}
        <div className="px-5 py-5 border-b border-[#E9DFD9] flex items-center gap-3">
          <img
            src={VELVORA_LOGO_PATH}
            alt="VelVora mark"
            className="w-9 h-9 shrink-0"
          />
          <div className="min-w-0">
            <div className="font-display text-2xl font-semibold leading-none text-[#2B1D1B] truncate">
              {settings.storeName}
            </div>
            <div className="text-[11px] text-[#6E5A56] mt-1 truncate">
              {user.roleLabel || (user.role === 'admin' ? 'Admin Console' : 'Salesperson POS')}
            </div>
          </div>
        </div>

        {/* Navigation Links */}
        <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = effectiveTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full h-11 px-3.5 rounded-lg flex items-center justify-between gap-2 text-sm font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#F8EFF1] text-[#6B1E33] font-semibold'
                    : 'text-[#6E5A56] hover:bg-[#FAF7F4] hover:text-[#2B1D1B]'
                }`}
              >
                <span className="flex items-center gap-3 min-w-0">
                  <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-[#6B1E33]' : ''}`} />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.count !== undefined && item.count > 0 && (
                  <span className="font-mono tabular-nums text-xs font-semibold text-[#6B1E33]">
                    {item.count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Store Contact & Staff Sign Out */}
        <div className="p-4 border-t border-[#E9DFD9] space-y-3">
          <div className="text-[11px] text-[#6E5A56] leading-relaxed">
            <div className="font-semibold text-[#2B1D1B]">{user.displayName}</div>
            <div>
              @{user.username} · {user.roleLabel || user.role}
            </div>
            <div className="mt-1.5 pt-1.5 border-t border-[#E9DFD9] text-[10.5px]">
              {settings.address}
              <div className="font-mono text-[#2B1D1B] mt-0.5">{settings.phone}</div>
            </div>
          </div>
          <PWAInstallButton variant="sidebar" />
          <button
            type="button"
            onClick={handleLogout}
            className="w-full h-10 px-3 rounded-lg border border-[#E9DFD9] hover:bg-[#FAF7F4] text-xs font-semibold text-[#6E5A56] hover:text-[#B91C1C] inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      {/* MAIN WORKSPACE */}
      <div className="flex-1 flex flex-col lg:pl-64 min-w-0">
        {/* Top Bar (Compact 52px on mobile, 64px on desktop — always shows VelVora Logo!) */}
        <header className="sticky top-0 z-30 h-[52px] lg:h-16 bg-white/95 backdrop-blur-sm border-b border-[#E9DFD9] px-4 lg:px-7 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src={VELVORA_LOGO_PATH}
              alt="VelVora mark"
              className="w-7 h-7 shrink-0 lg:hidden"
            />
            <div className="min-w-0">
              <h1 className="font-display text-xl lg:text-2xl font-semibold text-[#2B1D1B] truncate leading-tight">
                {currentTabMeta?.label}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <PWAInstallButton variant="header" />
            {canNewSale && effectiveTab !== 'new-sale' && (
              <button
                type="button"
                onClick={() => setActiveTab('new-sale')}
                className="h-9 lg:h-10 px-3.5 lg:px-4 rounded-lg bg-[#6B1E33] hover:bg-[#541627] text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <ShoppingBag className="w-3.5 h-3.5" />
                <span>New Bill</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open menu"
              className="lg:hidden w-10 h-10 rounded-lg border border-[#E9DFD9] flex items-center justify-center text-[#2B1D1B] cursor-pointer"
            >
              <Menu className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* Active View Content */}
        <main className="flex-1 p-4 lg:p-7 pb-24 lg:pb-8 max-w-[1440px] w-full mx-auto">
          {effectiveTab === 'dashboard' && canDashboard && (
            <DashboardView
              settings={settings}
              canCreateBill={canNewSale}
              onStartNewSale={() => setActiveTab('new-sale')}
              onInspectBill={(bill) =>
                setReceiptModal({
                  payload: billToReceiptPayload(bill),
                  paperWidth: resolveEffectivePaperWidth(
                    settings.defaultPaperWidth,
                    devicePrinterConfig
                  ),
                  billId: bill.id,
                })
              }
              onNotify={notify}
            />
          )}

          {effectiveTab === 'new-sale' && canNewSale && (
            <NewBillView
              key={resumedHoldBill ? `hold-${resumedHoldBill.id}` : 'fresh-bill'}
              products={products}
              customers={customers}
              settings={settings}
              isOwner={user.role === 'admin'}
              cashierId={user.id}
              cashierName={user.displayName}
              resumedHoldBill={resumedHoldBill}
              onClearResumedHold={() => setResumedHoldBill(null)}
              onSettingsUpdated={setSettings}
              onCustomerCreated={(cust) =>
                setCustomers((prev) =>
                  prev.some((c) => c.id === cust.id) ? prev : [...prev, cust]
                )
              }
              onSaleCompleted={(bill, printJob, offline) => {
                if (!offline) {
                  void loadWorkspaceData();
                }
                setReceiptModal({
                  payload: printJob ? printJob.payload : billToReceiptPayload(bill),
                  paperWidth: resolveEffectivePaperWidth(
                    printJob ? printJob.paperWidth : settings.defaultPaperWidth,
                    devicePrinterConfig
                  ),
                  billId: bill.id,
                });
                notify(
                  offline
                    ? `Bill ${bill.billNumber} saved offline in local storage. Will sync automatically when online.`
                    : printJob
                      ? `Bill ${bill.billNumber} completed & queued for thermal printing.`
                      : `Bill ${bill.billNumber} completed.`,
                  'success'
                );
              }}
              onHoldSaved={() => {
                if (navigator.onLine && !hasPendingOfflineMutations()) {
                  void loadWorkspaceData();
                }
              }}
              onNotify={notify}
            />
          )}

          {effectiveTab === 'products' && canProducts && (
            <ProductsView
              products={products}
              canManageProducts={canManageProducts}
              settings={settings}
              onRefresh={loadWorkspaceData}
              onNotify={notify}
            />
          )}

          {effectiveTab === 'returns' && canReturns && (
            <ReturnsView
              settings={settings}
              initialQuery={returnQuerySeed}
              onClearInitialQuery={() => setReturnQuerySeed('')}
              onReturnCompleted={(record, printJob) => {
                void loadWorkspaceData();
                if (printJob) {
                  setReceiptModal({
                    payload: printJob.payload,
                    paperWidth: resolveEffectivePaperWidth(
                      printJob.paperWidth,
                      devicePrinterConfig
                    ),
                    billId: null,
                  });
                }
                notify(
                  `Return ${record.returnNumber} processed (${settings.currencySymbol} ${record.refundAmount.toLocaleString()} refunded${record.restockItems ? ', restocked to inventory' : ''}).`,
                  'success'
                );
              }}
              onInspectReturnSlip={(payload, paperWidth) =>
                setReceiptModal({
                  payload,
                  paperWidth: resolveEffectivePaperWidth(paperWidth, devicePrinterConfig),
                  billId: null,
                })
              }
              onNotify={notify}
            />
          )}

          {((effectiveTab === 'hold' && canHold) || (effectiveTab === 'history' && canHistory)) && (
            <BillsView
              mode={effectiveTab}
              bills={bills}
              canManageBills={canManageBills}
              canProcessReturns={canReturns}
              settings={settings}
              onResumeHold={(bill) => {
                setResumedHoldBill(bill);
                setActiveTab('new-sale');
              }}
              onStartReturn={(billNumber) => {
                setReturnQuerySeed(billNumber);
                setActiveTab('returns');
              }}
              onInspectBill={(bill) =>
                setReceiptModal({
                  payload: billToReceiptPayload(bill),
                  paperWidth: resolveEffectivePaperWidth(
                    settings.defaultPaperWidth,
                    devicePrinterConfig
                  ),
                  billId: bill.id,
                })
              }
              onQueuePrint={handleQueuePrintForBill}
              onRefresh={loadWorkspaceData}
              onNotify={notify}
            />
          )}

          {effectiveTab === 'customers' && canCustomers && (
            <CustomersView
              customers={customers}
              settings={settings}
              onRefresh={loadWorkspaceData}
              onNotify={notify}
            />
          )}

          {effectiveTab === 'staff' && canStaff && (
            <StaffView
              currentUser={user}
              onCurrentUserUpdated={setUser}
              onNotify={notify}
            />
          )}

          {effectiveTab === 'audit-log' && canAuditLog && (
            <AuditLogView onNotify={notify} />
          )}

          {effectiveTab === 'printer' && canPrinter && (
            <PrinterAndHostingView
              settings={settings}
              isOwner={user.role === 'admin'}
              printJobs={printJobs}
              counterAutoPrint={counterAutoPrint}
              onToggleCounterAutoPrint={() => {
                setCounterAutoPrint((prev) => {
                  const next = !prev;
                  notify(
                    next
                      ? 'Counter Auto-Print Station enabled on this device.'
                      : 'Counter Auto-Print Station paused.',
                    'success'
                  );
                  return next;
                });
              }}
              onSettingsUpdated={setSettings}
              onRefreshJobs={loadWorkspaceData}
              onBrowserPrintJob={(job) =>
                triggerBrowserPrint(job.payload, job.paperWidth, job.billId)
              }
              onNotify={notify}
            />
          )}
        </main>
      </div>

      {/* MOBILE BOTTOM THUMB-ZONE TAB BAR (60px — obeys <= 15% sticky height cap) */}
      <nav className="lg:hidden fixed bottom-0 left-0 right-0 z-30 bg-white/95 backdrop-blur-md border-t border-[#E9DFD9] pb-safe">
        <div className="flex h-[58px] items-center">
          {mobilePrimaryTabs.map((tabId) => {
            const meta = navItems.find((n) => n.id === tabId);
            if (!meta) return null;
            const Icon = meta.icon;
            const active = effectiveTab === tabId;
            return (
              <button
                key={tabId}
                type="button"
                onClick={() => setActiveTab(tabId)}
                className={`flex-1 h-full flex flex-col items-center justify-center gap-0.5 cursor-pointer ${
                  active ? 'text-[#6B1E33]' : 'text-[#6E5A56]'
                }`}
              >
                <Icon className="w-[20px] h-[20px]" />
                <span className="text-[10px] font-medium tracking-tight">{meta.shortLabel}</span>
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            className="flex-1 h-full flex flex-col items-center justify-center gap-0.5 text-[#6E5A56] cursor-pointer"
          >
            <Menu className="w-[20px] h-[20px]" />
            <span className="text-[10px] font-medium tracking-tight">More</span>
          </button>
        </div>
      </nav>

      {/* MOBILE DRAWER SHEET */}
      {mobileMenuOpen && (
        <div className="lg:hidden fixed inset-0 z-50 bg-[#2B1D1B]/45 backdrop-blur-[2px] flex justify-end">
          <div className="w-72 max-w-[85vw] bg-white h-full flex flex-col border-l border-[#E9DFD9]">
            <div className="px-4 py-4 border-b border-[#E9DFD9] flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <img src={VELVORA_LOGO_PATH} alt="VelVora mark" className="w-8 h-8" />
                <div>
                  <div className="font-display text-xl font-semibold leading-none">{settings.storeName}</div>
                  <div className="text-[11px] text-[#6E5A56] mt-0.5">{user.roleLabel || user.role}</div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="w-9 h-9 flex items-center justify-center text-[#6E5A56] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 p-3 space-y-1 overflow-y-auto">
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = effectiveTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full h-11 px-3 rounded-lg flex items-center justify-between text-sm font-medium cursor-pointer ${
                      active ? 'bg-[#F8EFF1] text-[#6B1E33] font-semibold' : 'text-[#2B1D1B]'
                    }`}
                  >
                    <span className="flex items-center gap-3">
                      <Icon className="w-4 h-4" />
                      <span>{item.label}</span>
                    </span>
                    {item.count !== undefined && item.count > 0 && (
                      <span className="font-mono text-xs font-semibold text-[#6B1E33]">{item.count}</span>
                    )}
                  </button>
                );
              })}
            </div>

            <div className="p-4 border-t border-[#E9DFD9] space-y-3 text-xs text-[#6E5A56]">
              <div>
                <div className="font-semibold text-[#2B1D1B]">{settings.storeName}</div>
                <div>{settings.address}</div>
                <div className="font-mono text-[#2B1D1B] mt-0.5">{settings.phone}</div>
              </div>
              <PWAInstallButton variant="sidebar" />
              <button
                type="button"
                onClick={handleLogout}
                className="w-full h-10 rounded-lg border border-[#E9DFD9] text-[#B91C1C] font-semibold inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
                <span>Sign Out ({user.username})</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* BRANDED THERMAL RECEIPT MODAL */}
      {receiptModal && (
        <div className="fixed inset-0 z-50 bg-[#2B1D1B]/50 backdrop-blur-[2px] flex items-center justify-center p-4 overflow-y-auto">
          <div className="w-full max-w-md bg-white rounded-2xl border border-[#E9DFD9] overflow-hidden my-auto">
            <div className="px-5 py-3.5 border-b border-[#E9DFD9] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <img src={VELVORA_LOGO_PATH} alt="VelVora mark" className="w-6 h-6" />
                <div>
                  <h3 className="font-display text-xl font-semibold text-[#2B1D1B] leading-tight">
                    Thermal Bill Receipt
                  </h3>
                  {receiptModal.payload.isDuplicate && !receiptModal.payload.isReturnSlip && (
                    <div className="text-[10.5px] font-mono font-semibold uppercase tracking-wider text-[#6B1E33]">
                      Duplicate Copy
                    </div>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setReceiptModal(null)}
                className="w-9 h-9 flex items-center justify-center text-[#6E5A56] hover:text-[#2B1D1B] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 bg-[#FAF7F4] max-h-[68vh] overflow-y-auto">
              <ThermalReceipt
                payload={receiptModal.payload}
                paperWidth={receiptModal.paperWidth}
              />
            </div>

            <div className="p-4 border-t border-[#E9DFD9] space-y-3 bg-white">
              {/* Device Print Method Selector (Available to all cashiers on Android, iOS & Desktop) */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px] text-[#6E5A56]">
                  <span className="font-semibold uppercase tracking-wider">Print Via (This Device)</span>
                  {devicePrinterConfig.mode === 'bluetooth' && blePrinterState.connected && (
                    <span className="font-mono text-[#2E7D5B] font-semibold truncate max-w-[170px]">
                      {blePrinterState.deviceName}
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-4 gap-1 p-1 bg-[#FAF7F4] border border-[#E9DFD9] rounded-lg">
                  {(
                    [
                      { id: 'rawbt', label: 'RawBT', icon: Smartphone },
                      {
                        id: 'bluetooth',
                        label: 'Bluetooth',
                        icon: blePrinterState.connected ? BluetoothConnected : Bluetooth,
                      },
                      { id: 'share-image', label: 'Share/iOS', icon: Share2 },
                      { id: 'browser', label: 'Browser', icon: Printer },
                    ] as const
                  ).map((opt) => {
                    const Icon = opt.icon;
                    const active = devicePrinterConfig.mode === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          saveDevicePrinterConfig({ mode: opt.id });
                        }}
                        className={`h-8 px-1.5 rounded-md text-[11px] font-semibold inline-flex items-center justify-center gap-1 transition-colors cursor-pointer ${
                          active
                            ? 'bg-[#6B1E33] text-white'
                            : 'text-[#6E5A56] hover:text-[#2B1D1B] hover:bg-white'
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">{opt.label}</span>
                      </button>
                    );
                  })}
                </div>
                {devicePrinterConfig.mode === 'browser' && platformCaps.isAndroid && (
                  <p className="text-[11px] text-[#6E5A56]">
                    Using RawBT on Android? Tap <strong className="text-[#6B1E33]">RawBT</strong> above for 1-tap Bluetooth thermal printing.
                  </p>
                )}
                {devicePrinterConfig.mode === 'browser' && platformCaps.isIOS && (
                  <p className="text-[11px] text-[#6E5A56]">
                    On iPhone/iPad? Tap <strong className="text-[#6B1E33]">Share/iOS</strong> to send this receipt to your Bluetooth printer app.
                  </p>
                )}
                {devicePrinterConfig.mode === 'bluetooth' && !blePrinterState.supported && (
                  <p className="text-[11px] text-[#B45309]">
                    {platformCaps.isIOS
                      ? 'iOS Safari blocks Web Bluetooth. Use Share/iOS above, or open VelVora POS in Bluefy Browser.'
                      : 'Web Bluetooth requires Chrome/Edge. On Android, tap RawBT above.'}
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex items-center p-0.5 bg-[#FAF7F4] border border-[#E9DFD9] rounded-md">
                  {(['58mm', '80mm'] as const).map((w) => (
                    <button
                      key={w}
                      type="button"
                      onClick={() => {
                        setReceiptModal((prev) => (prev ? { ...prev, paperWidth: w } : null));
                        saveDevicePrinterConfig({ paperWidthOverride: w });
                      }}
                      className={`px-2.5 py-1 text-xs font-mono rounded cursor-pointer ${
                        receiptModal.paperWidth === w ? 'bg-[#6B1E33] text-white' : 'text-[#6E5A56]'
                      }`}
                    >
                      {w}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-2">
                  {receiptModal.billId && receiptModal.billId > 0 && (
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await apiRequest('/api/print-jobs', {
                            method: 'POST',
                            body: {
                              billId: receiptModal.billId,
                              paperWidth: receiptModal.paperWidth,
                            },
                          });
                          notify('Sent to Cloud Print Queue for counter printer.', 'success');
                        } catch (err) {
                          notify(err instanceof Error ? err.message : 'Print queue failed.', 'error');
                        }
                      }}
                      className="h-10 px-3 rounded-lg border border-[#E9DFD9] hover:bg-[#FAF7F4] text-xs font-semibold text-[#2B1D1B] cursor-pointer"
                    >
                      Queue Counter
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={printingBusy}
                    onClick={() => void handlePrintReceiptModal()}
                    className="h-10 px-4 rounded-lg bg-[#6B1E33] hover:bg-[#541627] text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60 cursor-pointer"
                  >
                    {devicePrinterConfig.mode === 'bluetooth' ? (
                      <Bluetooth className="w-4 h-4" />
                    ) : devicePrinterConfig.mode === 'share-image' ? (
                      <Share2 className="w-4 h-4" />
                    ) : (
                      <Printer className="w-4 h-4" />
                    )}
                    <span>
                      {printingBusy
                        ? 'Printing...'
                        : devicePrinterConfig.mode === 'rawbt'
                          ? 'Print via RawBT'
                          : devicePrinterConfig.mode === 'bluetooth'
                            ? blePrinterState.connected
                              ? 'Print Bluetooth'
                              : 'Connect & Print'
                            : devicePrinterConfig.mode === 'share-image'
                              ? 'Share to Printer'
                              : 'Print Now'}
                    </span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TOAST BANNER */}
      {toast && (
        <div
          role="status"
          className={`fixed top-4 right-4 z-[60] max-w-sm px-4 py-3 rounded-xl border text-sm font-medium shadow-lg transition-all ${
            toast.tone === 'error'
              ? 'bg-[#FEF2F2] border-[#FECACA] text-[#B91C1C]'
              : 'bg-[#2B1D1B] border-[#2B1D1B] text-white'
          }`}
        >
          {toast.msg}
        </div>
      )}

      {/* OFFLINE CONNECTIVITY & SYNC INDICATOR */}
      <OfflineIndicator onManualSync={() => void runOfflineSync(false)} />
    </div>

    {/* DEDICATED PRINT-ONLY STAGE (SINGLE CENTERED RECEIPT, EXACT HEIGHT) */}
    <div id="velvora-print-stage" className="hidden print:block">
      {receiptModal && (
        <ThermalReceipt
          payload={receiptModal.payload}
          paperWidth={receiptModal.paperWidth}
          printRoot
        />
      )}
    </div>
    </>
  );
}
