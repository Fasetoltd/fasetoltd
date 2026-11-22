import { ApiHttpError, apiRequest, isNetworkOfflineError } from './api.ts';
import type {
  Bill,
  BillItem,
  BillStatus,
  Customer,
  PaperWidth,
  PaymentMethod,
  PriceTier,
  PrintJob,
  Product,
  StoreSettings,
} from '../types/pos.ts';

const WORKSPACE_CACHE_KEY = 'velvora_pos_workspace_cache_v1';
const SYNC_QUEUE_KEY = 'velvora_pos_sync_queue_v1';
const ID_MAP_KEY = 'velvora_pos_sync_id_map_v1';

export interface WorkspaceCacheSnapshot {
  settings: StoreSettings;
  products: Product[];
  customers: Customer[];
  bills: Bill[];
  printJobs: PrintJob[];
  updatedAt: string;
}

export interface BillCreatePayload {
  status: BillStatus;
  holdBillId?: number | null;
  customerId?: number | null;
  customerName: string;
  items: BillItem[];
  discount: number;
  labour: number;
  tax: number;
  paymentMethod: PaymentMethod;
  paidAmount: number;
  autoPrint?: boolean;
  paperWidth?: PaperWidth;
  notes?: string;
}

export interface CustomerCreatePayload {
  name: string;
  phone: string;
  address: string;
  customerType: PriceTier;
}

export interface ProductUpsertPayload {
  name: string;
  sku: string;
  category: string;
  size: string;
  color: string;
  rack?: string;
  retailPrice: number;
  wholesalePrice: number;
  costPrice: number;
  stock: number;
  lowStockThreshold: number;
}

type OfflineSyncItem =
  | {
      id: string;
      type: 'create_customer';
      createdAt: string;
      tempCustomerId: number;
      payload: CustomerCreatePayload;
    }
  | {
      id: string;
      type: 'pay_customer_credit';
      createdAt: string;
      customerId: number;
      amount: number;
    }
  | {
      id: string;
      type: 'create_bill';
      createdAt: string;
      tempBillId: number;
      payload: BillCreatePayload;
    }
  | {
      id: string;
      type: 'delete_hold_bill';
      createdAt: string;
      billId: number;
    }
  | {
      id: string;
      type: 'settle_bill_credit';
      createdAt: string;
      billId: number;
      amount: number;
    }
  | {
      id: string;
      type: 'record_bill_print';
      createdAt: string;
      billId: number;
    }
  | {
      id: string;
      type: 'create_product';
      createdAt: string;
      tempProductId: number;
      payload: ProductUpsertPayload;
    }
  | {
      id: string;
      type: 'update_product';
      createdAt: string;
      productId: number;
      payload: ProductUpsertPayload;
    }
  | {
      id: string;
      type: 'adjust_product_stock';
      createdAt: string;
      productId: number;
      delta: number;
    };

interface PersistedIdMaps {
  customers: Record<string, number>;
  bills: Record<string, number>;
  products: Record<string, number>;
}

export interface OfflineSyncState {
  pendingCount: number;
  syncing: boolean;
  lastSyncedAt: string | null;
}

export interface SyncRunResult {
  syncedCount: number;
  remainingCount: number;
  failedMessages: string[];
  stoppedByNetwork: boolean;
  stoppedByAuth: boolean;
}

type SyncListener = () => void;

const syncListeners = new Set<SyncListener>();
const cacheListeners = new Set<(snapshot: WorkspaceCacheSnapshot) => void>();

let syncingInFlight = false;
let lastSyncedAt: string | null = null;
let tempIdCounter = 0;

function generateTempNegativeId(): number {
  tempIdCounter = (tempIdCounter + 1) % 1000;
  return -(Date.now() * 1000 + tempIdCounter);
}

function generateQueueId(): string {
  return `q_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function safeReadStorage<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function safeWriteStorage(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors gracefully
  }
}

function notifySyncListeners(): void {
  for (const listener of syncListeners) {
    try {
      listener();
    } catch {
      // ignore listener errors
    }
  }
}

function notifyCacheListeners(snapshot: WorkspaceCacheSnapshot): void {
  for (const listener of cacheListeners) {
    try {
      listener(snapshot);
    } catch {
      // ignore listener errors
    }
  }
}

export function subscribeOfflineSync(listener: SyncListener): () => void {
  syncListeners.add(listener);
  return () => {
    syncListeners.delete(listener);
  };
}

export function subscribeWorkspaceCache(listener: (snapshot: WorkspaceCacheSnapshot) => void): () => void {
  cacheListeners.add(listener);
  return () => {
    cacheListeners.delete(listener);
  };
}

export function loadWorkspaceCache(): WorkspaceCacheSnapshot | null {
  const data = safeReadStorage<WorkspaceCacheSnapshot | null>(WORKSPACE_CACHE_KEY, null);
  if (!data || !Array.isArray(data.products) || !Array.isArray(data.customers) || !Array.isArray(data.bills)) {
    return null;
  }
  return data;
}

export function saveWorkspaceCache(
  data: Omit<WorkspaceCacheSnapshot, 'updatedAt'> & { updatedAt?: string }
): WorkspaceCacheSnapshot {
  const snapshot: WorkspaceCacheSnapshot = {
    settings: data.settings,
    products: data.products,
    customers: data.customers,
    bills: data.bills,
    printJobs: data.printJobs,
    updatedAt: data.updatedAt || new Date().toISOString(),
  };
  safeWriteStorage(WORKSPACE_CACHE_KEY, snapshot);
  return snapshot;
}

function mutateWorkspaceCache(mutator: (draft: WorkspaceCacheSnapshot) => void): WorkspaceCacheSnapshot | null {
  const current = loadWorkspaceCache();
  if (!current) return null;
  const draft: WorkspaceCacheSnapshot = {
    settings: { ...current.settings },
    products: current.products.map((p) => ({ ...p })),
    customers: current.customers.map((c) => ({ ...c })),
    bills: current.bills.map((b) => ({ ...b, items: b.items.map((it) => ({ ...it })) })),
    printJobs: current.printJobs.map((j) => ({ ...j })),
    updatedAt: new Date().toISOString(),
  };
  mutator(draft);
  safeWriteStorage(WORKSPACE_CACHE_KEY, draft);
  notifyCacheListeners(draft);
  return draft;
}

function readQueue(): OfflineSyncItem[] {
  const items = safeReadStorage<OfflineSyncItem[]>(SYNC_QUEUE_KEY, []);
  return Array.isArray(items) ? items : [];
}

function writeQueue(items: OfflineSyncItem[]): void {
  safeWriteStorage(SYNC_QUEUE_KEY, items);
  notifySyncListeners();
}

function enqueueItem(item: OfflineSyncItem): void {
  const queue = readQueue();
  queue.push(item);
  writeQueue(queue);
}

function readIdMaps(): PersistedIdMaps {
  const raw = safeReadStorage<Partial<PersistedIdMaps>>(ID_MAP_KEY, {});
  return {
    customers: raw.customers && typeof raw.customers === 'object' ? raw.customers : {},
    bills: raw.bills && typeof raw.bills === 'object' ? raw.bills : {},
    products: raw.products && typeof raw.products === 'object' ? raw.products : {},
  };
}

function writeIdMaps(maps: PersistedIdMaps): void {
  safeWriteStorage(ID_MAP_KEY, maps);
}

function clearIdMaps(): void {
  try {
    window.localStorage.removeItem(ID_MAP_KEY);
  } catch {
    // ignore
  }
}

export function getPendingOfflineCount(): number {
  return readQueue().length;
}

export function hasPendingOfflineMutations(): boolean {
  return readQueue().length > 0;
}

export function getOfflineSyncState(): OfflineSyncState {
  return {
    pendingCount: readQueue().length,
    syncing: syncingInFlight,
    lastSyncedAt,
  };
}

function generateOfflineBillNumber(): string {
  const now = new Date();
  const y = now.getFullYear().toString().slice(-2);
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const seq = String(Math.floor(100 + Math.random() * 900));
  return `OFF-${y}${m}${d}-${seq}`;
}

// ============================================================================
// OFFLINE-RESILIENT POS MUTATIONS
// ============================================================================

export async function createCustomerOfflineSafe(
  payload: CustomerCreatePayload
): Promise<{ customer: Customer; offline: boolean }> {
  try {
    const res = await apiRequest<{ customer: Customer }>('/api/customers', {
      method: 'POST',
      body: payload,
    });
    return { customer: res.customer, offline: false };
  } catch (err) {
    if (!isNetworkOfflineError(err)) throw err;

    const tempCustomerId = generateTempNegativeId();
    const offlineCustomer: Customer = {
      id: tempCustomerId,
      name: payload.name.trim(),
      phone: payload.phone.trim(),
      address: payload.address.trim(),
      customerType: payload.customerType,
      creditBalance: 0,
      createdAt: new Date().toISOString(),
    };

    mutateWorkspaceCache((draft) => {
      draft.customers.push(offlineCustomer);
      draft.customers.sort((a, b) => a.name.localeCompare(b.name));
    });

    enqueueItem({
      id: generateQueueId(),
      type: 'create_customer',
      createdAt: new Date().toISOString(),
      tempCustomerId,
      payload: {
        name: offlineCustomer.name,
        phone: offlineCustomer.phone,
        address: offlineCustomer.address,
        customerType: offlineCustomer.customerType,
      },
    });

    return { customer: offlineCustomer, offline: true };
  }
}

export async function payCustomerCreditOfflineSafe(
  customerId: number,
  amount: number
): Promise<{ offline: boolean }> {
  const applyLocal = () => {
    mutateWorkspaceCache((draft) => {
      const target = draft.customers.find((c) => c.id === customerId);
      if (target) {
        target.creditBalance = Math.max(0, Number((target.creditBalance - amount).toFixed(2)));
      }
    });
    enqueueItem({
      id: generateQueueId(),
      type: 'pay_customer_credit',
      createdAt: new Date().toISOString(),
      customerId,
      amount,
    });
  };

  if (customerId < 0) {
    applyLocal();
    return { offline: true };
  }

  try {
    await apiRequest(`/api/customers/${customerId}/pay-credit`, {
      method: 'POST',
      body: { amount },
    });
    return { offline: false };
  } catch (err) {
    if (!isNetworkOfflineError(err)) throw err;
    applyLocal();
    return { offline: true };
  }
}

export async function submitBillOfflineSafe(
  payload: BillCreatePayload,
  context: { cashierId: number; cashierName: string }
): Promise<{ bill: Bill; printJob: PrintJob | null; offline: boolean }> {
  const hasOfflineDependency =
    (payload.customerId != null && payload.customerId < 0) ||
    (payload.holdBillId != null && payload.holdBillId < 0) ||
    payload.items.some((it) => it.productId < 0);

  const applyLocal = (): Bill => {
    const tempBillId = generateTempNegativeId();
    const subTotal = Number(payload.items.reduce((sum, it) => sum + it.lineTotal, 0).toFixed(2));
    const grandTotal = Number(Math.max(0, subTotal - payload.discount + payload.labour + payload.tax).toFixed(2));
    const paidAmount =
      payload.status === 'completed' ? Math.min(grandTotal, Math.max(0, payload.paidAmount)) : 0;
    const creditAmount =
      payload.status === 'completed' ? Number(Math.max(0, grandTotal - paidAmount).toFixed(2)) : 0;

    const offlineBill: Bill = {
      id: tempBillId,
      billNumber: generateOfflineBillNumber(),
      status: payload.status,
      customerId: payload.customerId ?? null,
      customerName: payload.customerName || 'Walking Customer',
      subTotal,
      discount: payload.discount,
      labour: payload.labour,
      tax: payload.tax,
      grandTotal,
      paymentMethod: payload.paymentMethod,
      paidAmount,
      creditAmount,
      notes: payload.notes || '',
      createdById: context.cashierId,
      createdByName: context.cashierName,
      createdAt: new Date().toISOString(),
      printCount: 0,
      items: payload.items.map((it, idx) => ({
        ...it,
        id: -(idx + 1),
      })),
    };

    mutateWorkspaceCache((draft) => {
      if (payload.holdBillId) {
        draft.bills = draft.bills.filter((b) => b.id !== payload.holdBillId);
      }
      draft.bills = [offlineBill, ...draft.bills];

      if (payload.status === 'completed') {
        for (const item of payload.items) {
          const prod = draft.products.find((p) => p.id === item.productId);
          if (prod) {
            prod.stock = Math.max(0, prod.stock - item.qty);
          }
        }
        if (payload.customerId && creditAmount > 0) {
          const cust = draft.customers.find((c) => c.id === payload.customerId);
          if (cust) {
            cust.creditBalance = Number((cust.creditBalance + creditAmount).toFixed(2));
          }
        }
      }
    });

    // If resuming an offline hold bill that has not synced yet, remove the old queued hold entry
    if (payload.holdBillId && payload.holdBillId < 0) {
      const filtered = readQueue().filter(
        (q) => !(q.type === 'create_bill' && q.tempBillId === payload.holdBillId)
      );
      writeQueue(filtered);
    }

    enqueueItem({
      id: generateQueueId(),
      type: 'create_bill',
      createdAt: new Date().toISOString(),
      tempBillId,
      payload: {
        ...payload,
        holdBillId: payload.holdBillId && payload.holdBillId > 0 ? payload.holdBillId : null,
        autoPrint: false,
      },
    });

    return offlineBill;
  };

  if (hasOfflineDependency) {
    return { bill: applyLocal(), printJob: null, offline: true };
  }

  try {
    const res = await apiRequest<{ bill: Bill; printJob: PrintJob | null }>('/api/bills', {
      method: 'POST',
      body: payload,
    });
    return { bill: res.bill, printJob: res.printJob, offline: false };
  } catch (err) {
    if (!isNetworkOfflineError(err)) throw err;
    return { bill: applyLocal(), printJob: null, offline: true };
  }
}

export async function deleteHoldBillOfflineSafe(billId: number): Promise<{ offline: boolean }> {
  if (billId < 0) {
    mutateWorkspaceCache((draft) => {
      draft.bills = draft.bills.filter((b) => b.id !== billId);
    });
    const nextQueue = readQueue().filter((q) => !(q.type === 'create_bill' && q.tempBillId === billId));
    writeQueue(nextQueue);
    return { offline: true };
  }

  try {
    await apiRequest(`/api/bills/${billId}`, { method: 'DELETE' });
    return { offline: false };
  } catch (err) {
    if (!isNetworkOfflineError(err)) throw err;
    mutateWorkspaceCache((draft) => {
      draft.bills = draft.bills.filter((b) => b.id !== billId);
    });
    enqueueItem({
      id: generateQueueId(),
      type: 'delete_hold_bill',
      createdAt: new Date().toISOString(),
      billId,
    });
    return { offline: true };
  }
}

export async function settleBillCreditOfflineSafe(
  billId: number,
  amount: number
): Promise<{ offline: boolean }> {
  const applyLocal = () => {
    mutateWorkspaceCache((draft) => {
      const bill = draft.bills.find((b) => b.id === billId);
      if (bill) {
        const applied = Math.min(amount, bill.creditAmount);
        bill.paidAmount = Number((bill.paidAmount + applied).toFixed(2));
        bill.creditAmount = Math.max(0, Number((bill.creditAmount - applied).toFixed(2)));
        if (bill.customerId) {
          const cust = draft.customers.find((c) => c.id === bill.customerId);
          if (cust) {
            cust.creditBalance = Math.max(0, Number((cust.creditBalance - applied).toFixed(2)));
          }
        }
      }
    });
    enqueueItem({
      id: generateQueueId(),
      type: 'settle_bill_credit',
      createdAt: new Date().toISOString(),
      billId,
      amount,
    });
  };

  if (billId < 0) {
    applyLocal();
    return { offline: true };
  }

  try {
    await apiRequest(`/api/bills/${billId}/settle`, {
      method: 'POST',
      body: { amount },
    });
    return { offline: false };
  } catch (err) {
    if (!isNetworkOfflineError(err)) throw err;
    applyLocal();
    return { offline: true };
  }
}

export async function recordBillPrintOfflineSafe(
  billId: number
): Promise<{ printCount: number; isDuplicate: boolean; offline: boolean }> {
  const applyLocal = (): { printCount: number; isDuplicate: boolean; offline: boolean } => {
    let prevCount = 0;
    let nextCount = 1;
    mutateWorkspaceCache((draft) => {
      const bill = draft.bills.find((b) => b.id === billId);
      if (bill) {
        prevCount = Number(bill.printCount ?? 0);
        nextCount = prevCount + 1;
        bill.printCount = nextCount;
      }
    });
    enqueueItem({
      id: generateQueueId(),
      type: 'record_bill_print',
      createdAt: new Date().toISOString(),
      billId,
    });
    return { printCount: nextCount, isDuplicate: prevCount > 0, offline: true };
  };

  if (billId < 0) {
    return applyLocal();
  }

  try {
    const res = await apiRequest<{ printCount: number; isDuplicate: boolean }>(
      `/api/bills/${billId}/record-print`,
      { method: 'POST' }
    );
    return { ...res, offline: false };
  } catch (err) {
    if (!isNetworkOfflineError(err)) throw err;
    return applyLocal();
  }
}

export async function saveProductOfflineSafe(
  editingProductId: number | null,
  payload: ProductUpsertPayload
): Promise<{ offline: boolean }> {
  const applyLocal = () => {
    const now = new Date().toISOString();
    if (editingProductId !== null) {
      mutateWorkspaceCache((draft) => {
        const target = draft.products.find((p) => p.id === editingProductId);
        if (target) {
          Object.assign(target, {
            ...payload,
            rack: payload.rack ?? target.rack ?? '',
            updatedAt: now,
          });
        }
      });
      enqueueItem({
        id: generateQueueId(),
        type: 'update_product',
        createdAt: now,
        productId: editingProductId,
        payload,
      });
    } else {
      const tempProductId = generateTempNegativeId();
      const newProd: Product = {
        id: tempProductId,
        sku: payload.sku,
        name: payload.name,
        category: payload.category,
        size: payload.size,
        color: payload.color,
        rack: payload.rack ?? '',
        retailPrice: payload.retailPrice,
        wholesalePrice: payload.wholesalePrice,
        costPrice: payload.costPrice,
        stock: payload.stock,
        lowStockThreshold: payload.lowStockThreshold,
        createdAt: now,
        updatedAt: now,
      };
      mutateWorkspaceCache((draft) => {
        draft.products.push(newProd);
        draft.products.sort((a, b) => a.name.localeCompare(b.name));
      });
      enqueueItem({
        id: generateQueueId(),
        type: 'create_product',
        createdAt: now,
        tempProductId,
        payload,
      });
    }
  };

  if (editingProductId !== null && editingProductId < 0) {
    applyLocal();
    return { offline: true };
  }

  try {
    if (editingProductId !== null) {
      await apiRequest(`/api/products/${editingProductId}`, {
        method: 'PUT',
        body: payload,
      });
    } else {
      await apiRequest('/api/products', {
        method: 'POST',
        body: payload,
      });
    }
    return { offline: false };
  } catch (err) {
    if (!isNetworkOfflineError(err)) throw err;
    applyLocal();
    return { offline: true };
  }
}

export async function adjustProductStockOfflineSafe(
  productId: number,
  delta: number
): Promise<{ offline: boolean }> {
  const applyLocal = () => {
    mutateWorkspaceCache((draft) => {
      const target = draft.products.find((p) => p.id === productId);
      if (target) {
        target.stock = Math.max(0, target.stock + delta);
      }
    });
    enqueueItem({
      id: generateQueueId(),
      type: 'adjust_product_stock',
      createdAt: new Date().toISOString(),
      productId,
      delta,
    });
  };

  if (productId < 0) {
    applyLocal();
    return { offline: true };
  }

  try {
    await apiRequest(`/api/products/${productId}/stock`, {
      method: 'PATCH',
      body: { delta },
    });
    return { offline: false };
  } catch (err) {
    if (!isNetworkOfflineError(err)) throw err;
    applyLocal();
    return { offline: true };
  }
}

// ============================================================================
// AUTOMATIC DATABASE SYNC ENGINE
// ============================================================================

export async function syncOfflineQueue(): Promise<SyncRunResult> {
  if (syncingInFlight) {
    return {
      syncedCount: 0,
      remainingCount: readQueue().length,
      failedMessages: [],
      stoppedByNetwork: false,
      stoppedByAuth: false,
    };
  }

  const initialQueue = readQueue();
  if (initialQueue.length === 0) {
    return {
      syncedCount: 0,
      remainingCount: 0,
      failedMessages: [],
      stoppedByNetwork: false,
      stoppedByAuth: false,
    };
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return {
      syncedCount: 0,
      remainingCount: initialQueue.length,
      failedMessages: [],
      stoppedByNetwork: true,
      stoppedByAuth: false,
    };
  }

  syncingInFlight = true;
  notifySyncListeners();

  const idMaps = readIdMaps();
  const failedMessages: string[] = [];
  let syncedCount = 0;
  let stoppedByNetwork = false;
  let stoppedByAuth = false;

  const resolveCustomerId = (id: number | null | undefined): number | null => {
    if (id == null) return null;
    if (id < 0) return idMaps.customers[String(id)] ?? null;
    return id;
  };

  const resolveBillId = (id: number): number | null => {
    if (id < 0) return idMaps.bills[String(id)] ?? null;
    return id;
  };

  const resolveProductId = (id: number): number | null => {
    if (id < 0) return idMaps.products[String(id)] ?? null;
    return id;
  };

  try {
    let idx = 0;
    while (idx < initialQueue.length) {
      const item = initialQueue[idx];

      try {
        switch (item.type) {
          case 'create_customer': {
            const res = await apiRequest<{ customer: Customer }>('/api/customers', {
              method: 'POST',
              body: item.payload,
            });
            idMaps.customers[String(item.tempCustomerId)] = res.customer.id;
            writeIdMaps(idMaps);
            break;
          }

          case 'pay_customer_credit': {
            const targetId = resolveCustomerId(item.customerId);
            if (targetId && targetId > 0) {
              await apiRequest(`/api/customers/${targetId}/pay-credit`, {
                method: 'POST',
                body: { amount: item.amount },
              });
            }
            break;
          }

          case 'create_product': {
            const res = await apiRequest<{ product: Product }>('/api/products', {
              method: 'POST',
              body: item.payload,
            });
            idMaps.products[String(item.tempProductId)] = res.product.id;
            writeIdMaps(idMaps);
            break;
          }

          case 'update_product': {
            const targetId = resolveProductId(item.productId);
            if (targetId && targetId > 0) {
              await apiRequest(`/api/products/${targetId}`, {
                method: 'PUT',
                body: item.payload,
              });
            }
            break;
          }

          case 'adjust_product_stock': {
            const targetId = resolveProductId(item.productId);
            if (targetId && targetId > 0) {
              await apiRequest(`/api/products/${targetId}/stock`, {
                method: 'PATCH',
                body: { delta: item.delta },
              });
            }
            break;
          }

          case 'create_bill': {
            const mappedCustomerId = resolveCustomerId(item.payload.customerId);
            const mappedItems = item.payload.items.map((it) => ({
              ...it,
              productId: resolveProductId(it.productId) ?? it.productId,
            }));
            const res = await apiRequest<{ bill: Bill }>('/api/bills', {
              method: 'POST',
              body: {
                ...item.payload,
                customerId: mappedCustomerId,
                items: mappedItems,
                autoPrint: false,
              },
            });
            idMaps.bills[String(item.tempBillId)] = res.bill.id;
            writeIdMaps(idMaps);
            break;
          }

          case 'delete_hold_bill': {
            const targetId = resolveBillId(item.billId);
            if (targetId && targetId > 0) {
              await apiRequest(`/api/bills/${targetId}`, { method: 'DELETE' });
            }
            break;
          }

          case 'settle_bill_credit': {
            const targetId = resolveBillId(item.billId);
            if (targetId && targetId > 0) {
              await apiRequest(`/api/bills/${targetId}/settle`, {
                method: 'POST',
                body: { amount: item.amount },
              });
            }
            break;
          }

          case 'record_bill_print': {
            const targetId = resolveBillId(item.billId);
            if (targetId && targetId > 0) {
              await apiRequest(`/api/bills/${targetId}/record-print`, { method: 'POST' });
            }
            break;
          }
        }

        syncedCount += 1;
        // Remove the just-synced item from persisted queue immediately so crashes never duplicate it
        const currentStored = readQueue();
        writeQueue(currentStored.filter((q) => q.id !== item.id));
        idx += 1;
      } catch (err) {
        if (isNetworkOfflineError(err)) {
          stoppedByNetwork = true;
          break;
        }
        if (err instanceof ApiHttpError && err.status === 401) {
          stoppedByAuth = true;
          break;
        }
        // Unrecoverable 4xx conflict/validation error: report and remove this entry so remaining valid records can sync
        failedMessages.push(err instanceof Error ? err.message : 'Sync validation conflict.');
        const currentStored = readQueue();
        writeQueue(currentStored.filter((q) => q.id !== item.id));
        idx += 1;
      }
    }

    const remainingCount = readQueue().length;
    if (remainingCount === 0) {
      clearIdMaps();
      if (syncedCount > 0) {
        lastSyncedAt = new Date().toISOString();
      }
    }

    return {
      syncedCount,
      remainingCount,
      failedMessages,
      stoppedByNetwork,
      stoppedByAuth,
    };
  } finally {
    syncingInFlight = false;
    notifySyncListeners();
  }
}
