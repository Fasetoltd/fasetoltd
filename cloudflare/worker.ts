import {
  generateBridgeToken,
  generateRandomHex,
  hashBridgeToken,
  hashPassword,
  safeEqualString,
  signSessionToken,
  verifyPassword,
  verifySessionToken,
} from './security.ts';
import { generateBridgeScript } from '../server/bridgeTemplate.ts';
import {
  ALL_PAGE_PERMISSIONS,
  SALESPERSON_DEFAULT_PERMISSIONS,
  canViewWholesalePrice,
  getAccountTier,
} from '../src/types/pos.ts';
import type {
  AnalyticsReport,
  AuditLogAction,
  AuditLogEntry,
  AuthUser,
  Bill,
  BillItem,
  BillStatus,
  Customer,
  EmploymentStatus,
  PagePermission,
  PaperWidth,
  PaymentMethod,
  PayrollEmployeeOption,
  PayrollEmployeeSummary,
  PriceTier,
  PrintJob,
  PrintJobStatus,
  Product,
  ProfitLossBucket,
  ReceiptPayload,
  RefundMethod,
  ReturnItem,
  ReturnLookupBill,
  ReturnLookupItem,
  ReturnRecord,
  SalaryPaymentMethod,
  SalaryRecord,
  SalespersonOption,
  StoreSettings,
  SwitchableAccount,
  UserRole,
} from '../src/types/pos.ts';

// Minimal Cloudflare Workers runtime interfaces (zero extra @types dependency required)
interface D1ResultMeta {
  changes?: number;
  last_row_id?: number;
}

interface D1Result<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta: D1ResultMeta;
}

interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}

interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>;
}

interface AssetsFetcher {
  fetch(request: Request): Promise<Response>;
}

export interface Env {
  DB: D1Database;
  ASSETS?: AssetsFetcher;
  SESSION_SECRET?: string;
  ADMIN_PASSCODE?: string;
  ECORZO_SETUP_PIN?: string;
  ALLOWED_ORIGINS?: string;
  APP_URL?: string;
}

const VALID_PERMISSION_SET = new Set<string>(ALL_PAGE_PERMISSIONS);
const RETURN_WINDOW_DAYS = 7;

function cleanStr(val: unknown, maxLen: number): string {
  return String(val ?? '').trim().slice(0, maxLen);
}

function cleanNum(val: unknown, min = 0): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, n);
}

function sanitizePermissions(raw: unknown): PagePermission[] {
  if (!Array.isArray(raw)) return [];
  const unique = new Set<PagePermission>();
  for (const item of raw) {
    if (typeof item === 'string' && VALID_PERMISSION_SET.has(item)) {
      unique.add(item as PagePermission);
    }
  }
  return Array.from(unique);
}

function parseStoredPermissions(role: UserRole, rawJson: unknown): PagePermission[] {
  if (role === 'admin') return [...ALL_PAGE_PERMISSIONS];
  const str = String(rawJson ?? '').trim();
  if (!str) return [...SALESPERSON_DEFAULT_PERMISSIONS];
  try {
    const parsed = JSON.parse(str);
    if (Array.isArray(parsed)) return sanitizePermissions(parsed);
  } catch {
    // fallback
  }
  return [...SALESPERSON_DEFAULT_PERMISSIONS];
}

function json(data: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  };
  return new Response(JSON.stringify(data), { status, headers });
}

function getCorsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get('Origin');
  if (!origin) return {};
  const allowed = (env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!allowed.includes(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    Vary: 'Origin',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Bridge-Token',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  };
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const text = await request.text();
    if (!text) return {};
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const USER_SELECT_COLS =
  'id, username, display_name, role, role_label, permissions_json, active, base_salary, commission_rate, employment_status, resigned_at, created_at';

let payrollSchemaChecked = false;

async function ensurePayrollSchema(db: D1Database): Promise<void> {
  if (payrollSchemaChecked) return;
  try {
    const info = await db.prepare('PRAGMA table_info(users)').all<{ name: string }>();
    const existing = new Set(info.results.map((c) => c.name));
    if (!existing.has('base_salary')) {
      await db.prepare('ALTER TABLE users ADD COLUMN base_salary REAL NOT NULL DEFAULT 0').run();
    }
    if (!existing.has('commission_rate')) {
      await db.prepare('ALTER TABLE users ADD COLUMN commission_rate REAL NOT NULL DEFAULT 0').run();
    }
    if (!existing.has('employment_status')) {
      await db.prepare("ALTER TABLE users ADD COLUMN employment_status TEXT NOT NULL DEFAULT 'active'").run();
    }
    if (!existing.has('resigned_at')) {
      await db.prepare('ALTER TABLE users ADD COLUMN resigned_at TEXT').run();
    }
    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS salary_records (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          slip_number TEXT NOT NULL UNIQUE,
          user_id INTEGER,
          employee_name TEXT NOT NULL,
          employee_username TEXT NOT NULL,
          employee_role_label TEXT NOT NULL DEFAULT 'Salesperson',
          employee_status TEXT NOT NULL DEFAULT 'active',
          pay_period_label TEXT NOT NULL,
          period_from TEXT NOT NULL,
          period_to TEXT NOT NULL,
          base_salary REAL NOT NULL DEFAULT 0,
          bills_count INTEGER NOT NULL DEFAULT 0,
          gross_sales REAL NOT NULL DEFAULT 0,
          returns_amount REAL NOT NULL DEFAULT 0,
          net_sales REAL NOT NULL DEFAULT 0,
          commission_rate REAL NOT NULL DEFAULT 0,
          commission_earned REAL NOT NULL DEFAULT 0,
          bonus REAL NOT NULL DEFAULT 0,
          deductions REAL NOT NULL DEFAULT 0,
          net_payable REAL NOT NULL DEFAULT 0,
          payment_method TEXT NOT NULL DEFAULT 'cash' CHECK (payment_method IN ('cash', 'bank')),
          notes TEXT NOT NULL DEFAULT '',
          released_by_id INTEGER,
          released_by_name TEXT NOT NULL,
          released_at TEXT NOT NULL DEFAULT (datetime('now')),
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
        )`
      )
      .run();
    payrollSchemaChecked = true;
  } catch {
    // Allow retry on next request if transient
  }
}

function roundMoney(val: number): number {
  return Math.round((Number.isFinite(val) ? val : 0) * 100) / 100;
}

function normalizeIsoTimestamp(raw: unknown): string {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  return !s.includes('T') && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(s)
    ? `${s.replace(' ', 'T')}Z`
    : s;
}

// ---- Row Mappers ----
function mapUser(row: Record<string, unknown>): AuthUser {
  const role: UserRole = row.role === 'admin' ? 'admin' : 'salesperson';
  const storedLabel = String(row.role_label ?? '').trim();
  const roleLabel = storedLabel || (role === 'admin' ? 'Admin' : 'Salesperson');
  const permissions = parseStoredPermissions(role, row.permissions_json);
  const employmentStatus: EmploymentStatus =
    String(row.employment_status ?? 'active') === 'resigned' ? 'resigned' : 'active';
  const resignedAtRaw = row.resigned_at ? normalizeIsoTimestamp(row.resigned_at) : null;
  return {
    id: Number(row.id),
    username: String(row.username),
    displayName: String(row.display_name),
    role,
    roleLabel,
    permissions,
    active: Number(row.active) === 1 && employmentStatus !== 'resigned',
    baseSalary: roundMoney(Number(row.base_salary ?? 0)),
    commissionRate: roundMoney(Number(row.commission_rate ?? 0)),
    employmentStatus,
    resignedAt: resignedAtRaw,
    createdAt: String(row.created_at),
  };
}

function mapSalaryRecord(row: Record<string, unknown>): SalaryRecord {
  const status: EmploymentStatus =
    String(row.employee_status ?? 'active') === 'resigned' ? 'resigned' : 'active';
  const method: SalaryPaymentMethod =
    String(row.payment_method ?? 'cash') === 'bank' ? 'bank' : 'cash';
  return {
    id: Number(row.id),
    slipNumber: String(row.slip_number),
    userId: row.user_id != null ? Number(row.user_id) : null,
    employeeName: String(row.employee_name),
    employeeUsername: String(row.employee_username),
    employeeRoleLabel: String(row.employee_role_label ?? 'Salesperson'),
    employeeStatus: status,
    payPeriodLabel: String(row.pay_period_label),
    periodFrom: String(row.period_from),
    periodTo: String(row.period_to),
    baseSalary: roundMoney(Number(row.base_salary ?? 0)),
    billsCount: Number(row.bills_count ?? 0),
    grossSales: roundMoney(Number(row.gross_sales ?? 0)),
    returnsAmount: roundMoney(Number(row.returns_amount ?? 0)),
    netSales: roundMoney(Number(row.net_sales ?? 0)),
    commissionRate: roundMoney(Number(row.commission_rate ?? 0)),
    commissionEarned: roundMoney(Number(row.commission_earned ?? 0)),
    bonus: roundMoney(Number(row.bonus ?? 0)),
    deductions: roundMoney(Number(row.deductions ?? 0)),
    netPayable: roundMoney(Number(row.net_payable ?? 0)),
    paymentMethod: method,
    notes: String(row.notes ?? ''),
    releasedById: row.released_by_id != null ? Number(row.released_by_id) : null,
    releasedByName: String(row.released_by_name ?? ''),
    releasedAt: normalizeIsoTimestamp(row.released_at),
  };
}

async function generateSalarySlipNumber(db: D1Database): Promise<string> {
  const now = new Date();
  const yy = String(now.getFullYear()).slice(-2);
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const prefix = `SAL-${yy}${mm}${dd}`;
  const countRow = await db
    .prepare('SELECT COUNT(*) as c FROM salary_records WHERE slip_number LIKE ?')
    .bind(`${prefix}-%`)
    .first<{ c: number }>();
  let seqNum = Number(countRow?.c ?? 0) + 1;
  while (true) {
    const candidate = `${prefix}-${String(seqNum).padStart(3, '0')}`;
    const exists = await db
      .prepare('SELECT id FROM salary_records WHERE slip_number = ?')
      .bind(candidate)
      .first();
    if (!exists) return candidate;
    seqNum += 1;
  }
}

function getDefaultPayPeriodRange(): { from: string; to: string } {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return { from: `${yyyy}-${mm}-01`, to: `${yyyy}-${mm}-${dd}` };
}

async function computeEmployeePeriodSales(
  db: D1Database,
  userId: number,
  from: string,
  to: string
): Promise<{ billsCount: number; grossSales: number; returnsAmount: number; netSales: number }> {
  const salesRow = await db
    .prepare(
      `SELECT COUNT(*) as bills_count, COALESCE(SUM(grand_total), 0) as gross_sales
       FROM bills
       WHERE created_by_id = ? AND status = 'completed'
         AND date(created_at) >= date(?) AND date(created_at) <= date(?)`
    )
    .bind(userId, from, to)
    .first<{ bills_count: number; gross_sales: number }>();

  const returnRow = await db
    .prepare(
      `SELECT COALESCE(SUM(r.refund_amount), 0) as returns_amount
       FROM returns r
       JOIN bills b ON b.id = r.bill_id
       WHERE b.created_by_id = ?
         AND date(r.created_at) >= date(?) AND date(r.created_at) <= date(?)`
    )
    .bind(userId, from, to)
    .first<{ returns_amount: number }>();

  const billsCount = Number(salesRow?.bills_count ?? 0);
  const grossSales = roundMoney(Number(salesRow?.gross_sales ?? 0));
  const returnsAmount = roundMoney(Number(returnRow?.returns_amount ?? 0));
  const netSales = roundMoney(Math.max(0, grossSales - returnsAmount));
  return { billsCount, grossSales, returnsAmount, netSales };
}

function mapSettings(row: Record<string, unknown>): StoreSettings {
  return {
    storeName: String(row.store_name),
    tagline: String(row.tagline),
    address: String(row.address),
    phone: String(row.phone),
    currencySymbol: String(row.currency_symbol),
    defaultPaperWidth: (row.default_paper_width === '58mm' ? '58mm' : '80mm') as PaperWidth,
    receiptFooter: String(row.receipt_footer),
    printerName: String(row.printer_name),
    hasBridgeToken: Boolean(row.bridge_token_hash),
    barcodeScannerEnabled: Number(row.barcode_scanner_enabled) === 1,
  };
}

function mapProduct(row: Record<string, unknown>): Product {
  return {
    id: Number(row.id),
    sku: String(row.sku),
    name: String(row.name),
    category: String(row.category),
    size: String(row.size),
    color: String(row.color),
    rack: String(row.rack ?? ''),
    retailPrice: Number(row.retail_price),
    wholesalePrice: Number(row.wholesale_price),
    costPrice: Number(row.cost_price),
    stock: Number(row.stock),
    lowStockThreshold: Number(row.low_stock_threshold),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapCustomer(row: Record<string, unknown>): Customer {
  return {
    id: Number(row.id),
    name: String(row.name),
    phone: String(row.phone),
    address: String(row.address),
    customerType: (row.customer_type === 'wholesale' ? 'wholesale' : 'retail') as PriceTier,
    creditBalance: Number(row.credit_balance),
    createdAt: String(row.created_at),
  };
}

function mapBillItem(row: Record<string, unknown>): BillItem {
  return {
    id: Number(row.id),
    productId: Number(row.product_id || 0),
    productName: String(row.product_name),
    sku: String(row.sku),
    size: String(row.size),
    color: String(row.color),
    rack: String(row.rack ?? ''),
    priceTier: (row.price_tier === 'wholesale' ? 'wholesale' : 'retail') as PriceTier,
    unitPrice: Number(row.unit_price),
    qty: Number(row.qty),
    packed: Number(row.packed) === 1,
    lineTotal: Number(row.line_total),
  };
}

function mapPrintJob(row: Record<string, unknown>): PrintJob {
  return {
    id: Number(row.id),
    billId: row.bill_id != null ? Number(row.bill_id) : null,
    billNumber: String(row.bill_number),
    paperWidth: (row.paper_width === '58mm' ? '58mm' : '80mm') as PaperWidth,
    status: row.status as PrintJobStatus,
    payload: JSON.parse(String(row.payload_json)) as ReceiptPayload,
    requestedBy: String(row.requested_by),
    errorMessage: row.error_message != null ? String(row.error_message) : null,
    createdAt: String(row.created_at),
    printedAt: row.printed_at != null ? String(row.printed_at) : null,
  };
}

function mapAuditLog(row: Record<string, unknown>): AuditLogEntry {
  const rawCreated = String(row.created_at ?? '');
  const isoCreated = rawCreated && !rawCreated.includes('T')
    ? `${rawCreated.replace(' ', 'T')}Z`
    : rawCreated;
  return {
    id: Number(row.id),
    action: String(row.action),
    entityType: String(row.entity_type),
    entityId: String(row.entity_id ?? ''),
    entityLabel: String(row.entity_label ?? ''),
    details: String(row.details ?? ''),
    actorId: row.actor_id != null ? Number(row.actor_id) : null,
    actorUsername: String(row.actor_username ?? ''),
    actorName: String(row.actor_name ?? ''),
    actorRole: String(row.actor_role ?? ''),
    createdAt: isoCreated,
  };
}

function parseSqliteUtcMs(ts: string): number {
  if (!ts) return 0;
  const iso = ts.includes('T') ? ts : `${ts.replace(' ', 'T')}Z`;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

// ---- DB Helpers ----
async function getSettingsRow(db: D1Database): Promise<StoreSettings> {
  let row = await db.prepare('SELECT * FROM settings WHERE id = 1').first();
  if (!row) {
    await db
      .prepare(
        `INSERT OR IGNORE INTO settings (
          id, store_name, tagline, address, phone,
          currency_symbol, default_paper_width, receipt_footer,
          printer_name, bridge_token_hash, barcode_scanner_enabled
        ) VALUES (
          1, 'VelVora', 'Ladies Undergarments Boutique',
          'Shop# 04 Rasheed Market, Quaid-e-Azam Road, Mailsi',
          '+92 326 966 9432', 'Rs.', '80mm',
          'Thank you for shopping at VelVora. Return or exchange within 7 days with receipt.',
          'Counter Thermal 80mm', NULL, 0
        )`
      )
      .run();
    row = await db.prepare('SELECT * FROM settings WHERE id = 1').first();
  }
  return mapSettings(row || {
    store_name: 'VelVora',
    tagline: 'Ladies Undergarments Boutique',
    address: 'Shop# 04 Rasheed Market, Quaid-e-Azam Road, Mailsi',
    phone: '+92 326 966 9432',
    currency_symbol: 'Rs.',
    default_paper_width: '80mm',
    receipt_footer: 'Thank you for shopping at VelVora.',
    printer_name: 'Counter Thermal 80mm',
    bridge_token_hash: null,
    barcode_scanner_enabled: 0,
  });
}

async function recordAuditLog(
  db: D1Database,
  params: {
    action: AuditLogAction;
    entityType: string;
    entityId?: string | number | null;
    entityLabel: string;
    details: string;
    actor: AuthUser;
  }
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO audit_logs (
        action, entity_type, entity_id, entity_label, details,
        actor_id, actor_username, actor_name, actor_role
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      params.action,
      params.entityType,
      params.entityId != null ? String(params.entityId) : '',
      cleanStr(params.entityLabel, 160),
      cleanStr(params.details, 500),
      params.actor.id,
      params.actor.username,
      params.actor.displayName,
      params.actor.roleLabel || params.actor.role
    )
    .run();
}

async function loadBillWithItems(db: D1Database, billId: number): Promise<Bill | null> {
  const [bill] = await loadBillsWithItems(db, [billId]);
  return bill ?? null;
}

// Loads many bills with their items in ONE round trip (2 statements in a batch)
// instead of 2 sequential queries per bill. Result keeps the order of `billIds`.
async function loadBillsWithItems(db: D1Database, billIds: number[]): Promise<Bill[]> {
  if (billIds.length === 0) return [];
  const idsJson = JSON.stringify(billIds);
  const [billsRes, itemsRes] = await db.batch([
    db.prepare('SELECT * FROM bills WHERE id IN (SELECT value FROM json_each(?))').bind(idsJson),
    db
      .prepare('SELECT * FROM bill_items WHERE bill_id IN (SELECT value FROM json_each(?)) ORDER BY id ASC')
      .bind(idsJson),
  ]);
  const itemsByBill = new Map<number, Record<string, unknown>[]>();
  for (const it of itemsRes.results as Record<string, unknown>[]) {
    const key = Number(it.bill_id);
    const list = itemsByBill.get(key);
    if (list) list.push(it);
    else itemsByBill.set(key, [it]);
  }
  const rowById = new Map<number, Record<string, unknown>>();
  for (const row of billsRes.results as Record<string, unknown>[]) rowById.set(Number(row.id), row);
  const out: Bill[] = [];
  for (const id of billIds) {
    const row = rowById.get(Number(id));
    if (row) out.push(mapBillRow(row, itemsByBill.get(Number(id)) ?? []));
  }
  return out;
}

function mapBillRow(row: Record<string, unknown>, itemRows: Record<string, unknown>[]): Bill {
  return {
    id: Number(row.id),
    billNumber: String(row.bill_number),
    status: row.status as BillStatus,
    customerId: row.customer_id != null ? Number(row.customer_id) : null,
    customerName: String(row.customer_name),
    subTotal: Number(row.sub_total),
    discount: Number(row.discount),
    labour: Number(row.labour),
    tax: Number(row.tax),
    grandTotal: Number(row.grand_total),
    paymentMethod: row.payment_method as PaymentMethod,
    paidAmount: Number(row.paid_amount),
    creditAmount: Number(row.credit_amount),
    notes: String(row.notes || ''),
    createdById: Number(row.created_by_id),
    createdByName: String(row.created_by_name),
    createdAt: String(row.created_at),
    printCount: Number(row.print_count ?? 0),
    items: itemRows.map(mapBillItem),
  };
}

function buildReceiptPayload(bill: Bill, settings: StoreSettings, isDuplicateOverride?: boolean): ReceiptPayload {
  const isDuplicate = isDuplicateOverride !== undefined ? isDuplicateOverride : (bill.printCount ?? 0) > 0;
  return {
    isDuplicate,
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
    items: bill.items.map((item) => ({
      name: item.productName,
      sku: item.sku,
      size: item.size,
      color: item.color,
      rack: item.rack ?? '',
      priceTier: item.priceTier,
      unitPrice: item.unitPrice,
      qty: item.qty,
      lineTotal: item.lineTotal,
    })),
  };
}

async function generateBillNumber(db: D1Database): Promise<string> {
  const now = new Date();
  const y = now.getFullYear().toString().slice(-2);
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const prefix = `VLV-${y}${m}${d}`;
  const countRow = await db
    .prepare('SELECT COUNT(*) as c FROM bills WHERE bill_number LIKE ?')
    .bind(`${prefix}-%`)
    .first<{ c: number }>();
  const seq = String(Number(countRow?.c || 0) + 1).padStart(3, '0');
  return `${prefix}-${seq}`;
}

async function generateReturnNumber(db: D1Database): Promise<string> {
  const now = new Date();
  const y = now.getFullYear().toString().slice(-2);
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const prefix = `RET-${y}${m}${d}`;
  const countRow = await db
    .prepare('SELECT COUNT(*) as c FROM returns WHERE return_number LIKE ?')
    .bind(`${prefix}-%`)
    .first<{ c: number }>();
  const seq = String(Number(countRow?.c || 0) + 1).padStart(3, '0');
  return `${prefix}-${seq}`;
}

async function loadReturnRecord(db: D1Database, returnId: number): Promise<ReturnRecord | null> {
  const [rec] = await loadReturnRecords(db, [returnId]);
  return rec ?? null;
}

// Batched version: one round trip for any number of returns, order preserved.
async function loadReturnRecords(db: D1Database, returnIds: number[]): Promise<ReturnRecord[]> {
  if (returnIds.length === 0) return [];
  const idsJson = JSON.stringify(returnIds);
  const [retRes, itemsRes] = await db.batch([
    db.prepare('SELECT * FROM returns WHERE id IN (SELECT value FROM json_each(?))').bind(idsJson),
    db
      .prepare('SELECT * FROM return_items WHERE return_id IN (SELECT value FROM json_each(?)) ORDER BY id ASC')
      .bind(idsJson),
  ]);
  const itemsByReturn = new Map<number, Record<string, unknown>[]>();
  for (const it of itemsRes.results as Record<string, unknown>[]) {
    const key = Number(it.return_id);
    const list = itemsByReturn.get(key);
    if (list) list.push(it);
    else itemsByReturn.set(key, [it]);
  }
  const rowById = new Map<number, Record<string, unknown>>();
  for (const row of retRes.results as Record<string, unknown>[]) rowById.set(Number(row.id), row);
  const out: ReturnRecord[] = [];
  for (const id of returnIds) {
    const row = rowById.get(Number(id));
    if (row) out.push(mapReturnRow(row, itemsByReturn.get(Number(id)) ?? []));
  }
  return out;
}

function mapReturnRow(row: Record<string, unknown>, itemRows: Record<string, unknown>[]): ReturnRecord {
  return {
    id: Number(row.id),
    returnNumber: String(row.return_number),
    billId: Number(row.bill_id),
    billNumber: String(row.bill_number),
    customerId: row.customer_id != null ? Number(row.customer_id) : null,
    customerName: String(row.customer_name),
    refundMethod: row.refund_method as RefundMethod,
    refundAmount: Number(row.refund_amount),
    reason: String(row.reason || ''),
    restockItems: Number(row.restock_items) === 1,
    processedById: Number(row.processed_by_id),
    processedByName: String(row.processed_by_name),
    createdAt: String(row.created_at),
    items: itemRows.map((it) => ({
      id: Number(it.id),
      billItemId: Number(it.bill_item_id),
      productId: Number(it.product_id || 0),
      productName: String(it.product_name),
      sku: String(it.sku),
      size: String(it.size),
      color: String(it.color),
      rack: String(it.rack ?? ''),
      unitPrice: Number(it.unit_price),
      qty: Number(it.qty),
      lineTotal: Number(it.line_total),
    })),
  };
}

async function buildReturnLookupBill(db: D1Database, bill: Bill): Promise<ReturnLookupBill> {
  const billMs = parseSqliteUtcMs(bill.createdAt);
  const elapsedMs = Math.max(0, Date.now() - billMs);
  const daysSinceSale = Math.floor(elapsedMs / (1000 * 60 * 60 * 24));
  const withinReturnWindow = elapsedMs <= RETURN_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  const daysRemaining = withinReturnWindow ? Math.max(0, RETURN_WINDOW_DAYS - daysSinceSale) : 0;

  const retRows = await db
    .prepare(
      `SELECT ri.bill_item_id, COALESCE(SUM(ri.qty), 0) as returned_qty
       FROM return_items ri
       JOIN returns r ON r.id = ri.return_id
       WHERE r.bill_id = ?
       GROUP BY ri.bill_item_id`
    )
    .bind(bill.id)
    .all<{ bill_item_id: number; returned_qty: number }>();

  const returnedMap = new Map<number, number>();
  for (const r of retRows.results) {
    returnedMap.set(Number(r.bill_item_id), Number(r.returned_qty));
  }

  const discountRatio = bill.subTotal > 0 ? Math.min(1, Math.max(0, bill.discount / bill.subTotal)) : 0;

  let totalReturnableUnits = 0;
  const lookupItems: ReturnLookupItem[] = bill.items.map((item) => {
    const itemId = Number(item.id || 0);
    const alreadyReturnedQty = returnedMap.get(itemId) || 0;
    const returnableQty = Math.max(0, item.qty - alreadyReturnedQty);
    totalReturnableUnits += returnableQty;
    const effectiveUnitPrice = Number((item.unitPrice * (1 - discountRatio)).toFixed(2));
    return {
      ...item,
      id: itemId,
      alreadyReturnedQty,
      returnableQty,
      effectiveUnitPrice,
    };
  });

  return {
    ...bill,
    daysSinceSale,
    daysRemaining,
    withinReturnWindow,
    totalReturnableUnits,
    items: lookupItems,
  };
}

function buildReturnSlipPayload(ret: ReturnRecord, settings: StoreSettings): ReceiptPayload {
  return {
    isReturnSlip: true,
    originalBillNumber: ret.billNumber,
    returnReason: ret.reason,
    storeName: settings.storeName,
    tagline: settings.tagline,
    address: settings.address,
    phone: settings.phone,
    currencySymbol: settings.currencySymbol,
    receiptFooter: settings.receiptFooter,
    billNumber: ret.returnNumber,
    createdAt: ret.createdAt,
    customerName: ret.customerName,
    cashierName: ret.processedByName,
    paymentMethod: ret.refundMethod,
    subTotal: ret.refundAmount,
    discount: 0,
    labour: 0,
    tax: 0,
    grandTotal: ret.refundAmount,
    paidAmount: ret.refundAmount,
    creditAmount: 0,
    items: ret.items.map((it) => ({
      name: it.productName,
      sku: it.sku,
      size: it.size,
      color: it.color,
      rack: it.rack ?? '',
      priceTier: 'retail',
      unitPrice: it.unitPrice,
      qty: it.qty,
      lineTotal: it.lineTotal,
    })),
  };
}

// ---- Auth Helpers ----
let cachedDbSessionSecret: string | null = null;
let serverKeysTableReady = false;

async function resolveSessionSecret(env: Env): Promise<string> {
  if (env.SESSION_SECRET && env.SESSION_SECRET.trim().length >= 16) {
    return env.SESSION_SECRET.trim();
  }
  if (cachedDbSessionSecret) {
    return cachedDbSessionSecret;
  }
  if (!serverKeysTableReady) {
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS server_keys (
        key_name TEXT PRIMARY KEY,
        key_value TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`
    ).run();
    serverKeysTableReady = true;
  }
  const existing = await env.DB
    .prepare("SELECT key_value FROM server_keys WHERE key_name = 'session_secret'")
    .first<{ key_value: string }>();
  if (existing?.key_value && existing.key_value.length >= 32) {
    cachedDbSessionSecret = existing.key_value;
    return cachedDbSessionSecret;
  }
  const candidate = generateRandomHex(32);
  await env.DB
    .prepare("INSERT OR IGNORE INTO server_keys (key_name, key_value) VALUES ('session_secret', ?)")
    .bind(candidate)
    .run();
  const persisted = await env.DB
    .prepare("SELECT key_value FROM server_keys WHERE key_name = 'session_secret'")
    .first<{ key_value: string }>();
  cachedDbSessionSecret = persisted?.key_value || candidate;
  return cachedDbSessionSecret;
}

let billPrintCountReady = false;

async function ensureBillPrintCountColumn(db: D1Database): Promise<void> {
  if (billPrintCountReady) return;
  const info = await db.prepare('PRAGMA table_info(bills)').all<{ name: string }>();
  const hasCol = info.results.some((c) => c.name === 'print_count');
  if (!hasCol) {
    await db.prepare('ALTER TABLE bills ADD COLUMN print_count INTEGER NOT NULL DEFAULT 0').run();
  }
  billPrintCountReady = true;
}

function getEnvAdminPasscode(env: Env): string {
  return (env.ADMIN_PASSCODE || '').trim();
}

function getSetupPin(env: Env): string {
  return (env.ECORZO_SETUP_PIN || '').trim() || '2222';
}

async function hasAnyAdmin(db: D1Database): Promise<boolean> {
  const row = await db
    .prepare("SELECT COUNT(*) as c FROM users WHERE role = 'admin' AND active = 1")
    .first<{ c: number }>();
  return Number(row?.c || 0) > 0;
}

function extractBearerToken(request: Request): string | null {
  const header = request.headers.get('Authorization');
  if (header && header.startsWith('Bearer ')) {
    return header.slice(7).trim();
  }
  return null;
}

async function resolveUserFromToken(token: string | null, env: Env): Promise<AuthUser | null> {
  if (!token) return null;
  const secret = await resolveSessionSecret(env);
  const payload = await verifySessionToken(token, secret);
  if (!payload) return null;
  const row = await env.DB
    .prepare(`SELECT ${USER_SELECT_COLS} FROM users WHERE id = ?`)
    .bind(payload.uid)
    .first();
  if (!row || Number(row.active) !== 1 || String(row.employment_status ?? 'active') === 'resigned') return null;
  return mapUser(row);
}

function hasPermission(user: AuthUser | null, perm: PagePermission): boolean {
  if (!user) return false;
  if (user.role === 'admin') return true;
  return user.permissions.includes(perm);
}

function hasAnyPermission(user: AuthUser | null, perms: PagePermission[]): boolean {
  if (!user) return false;
  return perms.some((p) => hasPermission(user, p));
}

async function verifyBridgeTokenRequest(request: Request, db: D1Database): Promise<boolean> {
  const raw = (request.headers.get('X-Bridge-Token') || '').trim();
  if (!raw) return false;
  const row = await db
    .prepare('SELECT bridge_token_hash FROM settings WHERE id = 1')
    .first<{ bridge_token_hash: string | null }>();
  if (!row?.bridge_token_hash) return false;
  const incomingHash = await hashBridgeToken(raw);
  return safeEqualString(incomingHash, row.bridge_token_hash);
}

// ---- Route Handler ----
async function handleApi(request: Request, env: Env, corsHeaders: Record<string, string>): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();
  const db = env.DB;

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  await ensurePayrollSchema(db);
  const respond = (data: unknown, status = 200) => json(data, status, corsHeaders);

  // ==========================================================================
  // PUBLIC AUTH ROUTES
  // ==========================================================================
  if (method === 'GET' && path === '/api/auth/status') {
    const settings = await getSettingsRow(db);
    const envPasscodeSet = getEnvAdminPasscode(env).length > 0;
    const needsSetup = !envPasscodeSet && !(await hasAnyAdmin(db));
    return respond({
      needsSetup,
      envPasscodeActive: envPasscodeSet,
      store: {
        storeName: settings.storeName,
        tagline: settings.tagline,
        address: settings.address,
        phone: settings.phone,
      },
    });
  }

  if (method === 'POST' && path === '/api/auth/verify-setup-pin') {
    if (getEnvAdminPasscode(env).length > 0 || (await hasAnyAdmin(db))) {
      return respond({ error: 'Admin account is already configured. Please sign in.' }, 409);
    }
    const body = await readBody(request);
    const pin = cleanStr(body.pin, 32);
    if (!pin) {
      return respond({ error: 'Please enter the activation PIN provided by Ecorzo LLC.' }, 400);
    }
    if (!safeEqualString(pin, getSetupPin(env))) {
      return respond(
        { error: 'Invalid activation PIN. Please contact Ecorzo LLC for the correct PIN.' },
        403
      );
    }
    return respond({ verified: true });
  }

  if (method === 'POST' && path === '/api/auth/setup') {
    if (getEnvAdminPasscode(env).length > 0 || (await hasAnyAdmin(db))) {
      return respond({ error: 'Admin account is already configured. Please sign in.' }, 409);
    }
    const body = await readBody(request);
    const setupPin = cleanStr(body.setupPin, 32);
    if (!setupPin || !safeEqualString(setupPin, getSetupPin(env))) {
      return respond(
        { error: 'Valid Ecorzo LLC activation PIN is required before creating the Owner POS account.' },
        403
      );
    }
    const username = cleanStr(body.username, 40).toLowerCase();
    const displayName = cleanStr(body.displayName, 80) || 'VelVora Owner';
    const password = String(body.password ?? '');

    if (!/^[a-z0-9._-]{3,40}$/.test(username)) {
      return respond({ error: 'Username must be 3-40 lowercase letters, numbers, dots, or hyphens.' }, 400);
    }
    if (password.length < 6 || password.length > 128) {
      return respond({ error: 'Password must be at least 6 characters.' }, 400);
    }

    const passwordHash = await hashPassword(password);
    try {
      const info = await db
        .prepare(
          `INSERT INTO users (username, display_name, password_hash, role, role_label, permissions_json, active)
           VALUES (?, ?, ?, 'admin', 'Admin', ?, 1)`
        )
        .bind(username, displayName, passwordHash, JSON.stringify(ALL_PAGE_PERMISSIONS))
        .run();

      const row = await db
        .prepare(`SELECT ${USER_SELECT_COLS} FROM users WHERE id = ?`)
        .bind(info.meta.last_row_id)
        .first();
      if (!row) return respond({ error: 'Could not claim admin account.' }, 500);

      const user = mapUser(row);
      const token = await signSessionToken(
        { uid: user.id, username: user.username, role: user.role },
        await resolveSessionSecret(env)
      );
      return respond({ token, user }, 201);
    } catch {
      return respond({ error: 'Could not claim admin account.' }, 409);
    }
  }

  if (method === 'POST' && path === '/api/auth/login') {
    const body = await readBody(request);
    const username = cleanStr(body.username, 60).toLowerCase();
    const password = String(body.password ?? '');

    if (!username || !password) {
      return respond({ error: 'Username and password are required.' }, 400);
    }

    const envPasscode = getEnvAdminPasscode(env);
    if (envPasscode.length > 0 && username === 'admin') {
      if (!safeEqualString(password, envPasscode)) {
        return respond({ error: 'Invalid username or password.' }, 401);
      }
      let adminRow = await db
        .prepare(`SELECT ${USER_SELECT_COLS} FROM users WHERE username = 'admin'`)
        .first();
      if (!adminRow) {
        const info = await db
          .prepare(
            `INSERT INTO users (username, display_name, password_hash, role, role_label, permissions_json, active)
             VALUES ('admin', 'VelVora Admin', ?, 'admin', 'Admin', ?, 1)`
          )
          .bind(await hashPassword(envPasscode), JSON.stringify(ALL_PAGE_PERMISSIONS))
          .run();
        adminRow = await db
          .prepare(`SELECT ${USER_SELECT_COLS} FROM users WHERE id = ?`)
          .bind(info.meta.last_row_id)
          .first();
      }
      if (!adminRow) return respond({ error: 'Unable to initialize admin user.' }, 500);
      const user = mapUser(adminRow);
      const token = await signSessionToken(
        { uid: user.id, username: user.username, role: user.role },
        await resolveSessionSecret(env)
      );
      return respond({ token, user });
    }

    const row = await db
      .prepare(`SELECT ${USER_SELECT_COLS}, password_hash FROM users WHERE username = ?`)
      .bind(username)
      .first();
    if (
      !row ||
      Number(row.active) !== 1 ||
      String(row.employment_status ?? 'active') === 'resigned' ||
      !(await verifyPassword(password, String(row.password_hash)))
    ) {
      return respond({ error: 'Invalid username or password.' }, 401);
    }

    const user = mapUser(row);
    const token = await signSessionToken(
      { uid: user.id, username: user.username, role: user.role },
      await resolveSessionSecret(env)
    );
    return respond({ token, user });
  }

  // ==========================================================================
  // BRIDGE TOKEN AUTHENTICATED ROUTES
  // ==========================================================================
  if (method === 'GET' && path === '/api/print-jobs/bridge/next') {
    if (!(await verifyBridgeTokenRequest(request, db))) {
      return respond({ error: 'Invalid or missing X-Bridge-Token' }, 401);
    }
    const nextRow = await db
      .prepare("SELECT * FROM print_jobs WHERE status = 'pending' ORDER BY id ASC LIMIT 1")
      .first();
    if (!nextRow) {
      return respond({ job: null });
    }
    await db
      .prepare("UPDATE print_jobs SET status = 'printing', error_message = NULL WHERE id = ?")
      .bind(nextRow.id)
      .run();
    const updated = await db.prepare('SELECT * FROM print_jobs WHERE id = ?').bind(nextRow.id).first();
    return respond({ job: updated ? mapPrintJob(updated) : null });
  }

  const bridgeAckMatch = path.match(/^\/api\/print-jobs\/bridge\/(\d+)\/ack$/);
  if (method === 'POST' && bridgeAckMatch) {
    if (!(await verifyBridgeTokenRequest(request, db))) {
      return respond({ error: 'Invalid or missing X-Bridge-Token' }, 401);
    }
    const id = Number(bridgeAckMatch[1]);
    const existing = await db
      .prepare('SELECT id, bill_id, status, payload_json FROM print_jobs WHERE id = ?')
      .bind(id)
      .first<{ id: number; bill_id: number | null; status: string; payload_json: string }>();
    if (!existing) return respond({ error: 'Job not found.' }, 404);

    const body = await readBody(request);
    const status = body.status === 'failed' ? 'failed' : 'printed';
    const errorMessage = body.errorMessage ? cleanStr(body.errorMessage, 240) : null;
    const printedAt = status === 'printed' ? new Date().toISOString() : null;

    await db
      .prepare('UPDATE print_jobs SET status = ?, error_message = ?, printed_at = COALESCE(?, printed_at) WHERE id = ?')
      .bind(status, errorMessage, printedAt, id)
      .run();

    if (status === 'printed' && existing.status !== 'printed' && existing.bill_id) {
      let isReturnSlip = false;
      try {
        const parsed = JSON.parse(String(existing.payload_json || '{}')) as { isReturnSlip?: boolean };
        isReturnSlip = Boolean(parsed.isReturnSlip);
      } catch {
        // default false
      }
      if (!isReturnSlip) {
        await ensureBillPrintCountColumn(db);
        await db.prepare('UPDATE bills SET print_count = print_count + 1 WHERE id = ?').bind(existing.bill_id).run();
      }
    }

    const row = await db.prepare('SELECT * FROM print_jobs WHERE id = ?').bind(id).first();
    if (!row) return respond({ error: 'Job not found.' }, 404);
    return respond({ job: mapPrintJob(row) });
  }

  // SSE stream endpoint (supports Bearer header or ?token=)
  if (method === 'GET' && path === '/api/print-jobs/stream') {
    const token = extractBearerToken(request) || cleanStr(url.searchParams.get('token'), 500);
    const sseUser = await resolveUserFromToken(token, env);
    if (!sseUser) {
      return respond({ error: 'Authentication required' }, 401);
    }
    // Workers can't keep this stream open, so the browser reconnects after it closes.
    // `retry` stops it from reconnecting (and re-authenticating) every ~3 seconds.
    const body = `retry: 60000\nevent: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`;
    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        ...corsHeaders,
      },
    });
  }

  // ==========================================================================
  // ALL REMAINING ROUTES REQUIRE USER AUTHENTICATION
  // ==========================================================================
  const authUser = await resolveUserFromToken(extractBearerToken(request), env);
  if (!authUser) {
    return respond({ error: 'Authentication required' }, 401);
  }

  if (method === 'GET' && path === '/api/auth/me') {
    return respond({ user: authUser });
  }

  if (method === 'GET' && path === '/api/auth/switch-accounts') {
    const rows = await db
      .prepare("SELECT id, username, display_name, role, role_label FROM users WHERE active = 1 AND employment_status != 'resigned' ORDER BY id ASC")
      .all();

    const tierRank: Record<'owner' | 'manager' | 'staff', number> = {
      owner: 0,
      manager: 1,
      staff: 2,
    };

    const accounts: SwitchableAccount[] = rows.results
      .map((row) => {
        const role: UserRole = row.role === 'admin' ? 'admin' : 'salesperson';
        const roleLabel =
          String(row.role_label || '').trim() || (role === 'admin' ? 'Owner' : 'Staff');
        const accountTier = getAccountTier({ role, roleLabel });
        return {
          id: Number(row.id),
          username: String(row.username),
          displayName: String(row.display_name),
          role,
          roleLabel,
          accountTier,
        };
      })
      .sort(
        (a, b) =>
          tierRank[a.accountTier] - tierRank[b.accountTier] ||
          a.displayName.localeCompare(b.displayName)
      );

    return respond({ accounts });
  }

  if (method === 'POST' && path === '/api/auth/switch') {
    const body = await readBody(request);
    const username = cleanStr(body.username, 60).toLowerCase();
    const password = String(body.password ?? '');

    if (!username || !password) {
      return respond({ error: 'Account username and password are required.' }, 400);
    }

    const envPasscode = getEnvAdminPasscode(env);
    if (envPasscode.length > 0 && username === 'admin') {
      if (!safeEqualString(password, envPasscode)) {
        return respond({ error: 'Incorrect password for selected account.' }, 403);
      }
      const adminRow = await db
        .prepare(`SELECT ${USER_SELECT_COLS} FROM users WHERE username = 'admin'`)
        .first();
      if (!adminRow) return respond({ error: 'Account not found.' }, 404);
      const targetUser = mapUser(adminRow);
      const token = await signSessionToken(
        { uid: targetUser.id, username: targetUser.username, role: targetUser.role },
        await resolveSessionSecret(env)
      );
      return respond({ token, user: targetUser });
    }

    const row = await db
      .prepare(`SELECT ${USER_SELECT_COLS}, password_hash FROM users WHERE username = ?`)
      .bind(username)
      .first();

    if (
      !row ||
      Number(row.active) !== 1 ||
      String(row.employment_status ?? 'active') === 'resigned' ||
      !(await verifyPassword(password, String(row.password_hash)))
    ) {
      return respond({ error: 'Incorrect password for selected account.' }, 403);
    }

    const targetUser = mapUser(row);
    const token = await signSessionToken(
      { uid: targetUser.id, username: targetUser.username, role: targetUser.role },
      await resolveSessionSecret(env)
    );
    return respond({ token, user: targetUser });
  }

  // ==========================================================================
  // STAFF / USERS ROUTES
  // ==========================================================================
  if (path === '/api/users' && method === 'GET') {
    if (!hasPermission(authUser, 'staff')) {
      return respond({ error: 'You do not have permission for this action.' }, 403);
    }
    const rows = await db
      .prepare(`SELECT ${USER_SELECT_COLS} FROM users ORDER BY CASE WHEN employment_status = 'resigned' THEN 1 ELSE 0 END ASC, id ASC`)
      .all();
    return respond({ users: rows.results.map(mapUser) });
  }

  if (path === '/api/users' && method === 'POST') {
    if (!hasPermission(authUser, 'staff')) {
      return respond({ error: 'You do not have permission for this action.' }, 403);
    }
    const body = await readBody(request);
    const username = cleanStr(body.username, 40).toLowerCase();
    const displayName = cleanStr(body.displayName, 80);
    const password = String(body.password ?? '');
    const requestedRole: UserRole = body.role === 'admin' ? 'admin' : 'salesperson';
    const requestedLabel = cleanStr(body.roleLabel, 40);
    const baseSalary = roundMoney(cleanNum(body.baseSalary, 0));
    const commissionRate = roundMoney(Math.min(100, cleanNum(body.commissionRate, 0)));

    if (requestedRole === 'admin' && authUser.role !== 'admin') {
      return respond({ error: 'Only an Admin can create another Admin account.' }, 403);
    }

    let permissions: PagePermission[] =
      requestedRole === 'admin'
        ? [...ALL_PAGE_PERMISSIONS]
        : Array.isArray(body.permissions)
          ? sanitizePermissions(body.permissions)
          : [...SALESPERSON_DEFAULT_PERMISSIONS];

    if (authUser.role !== 'admin') {
      permissions = permissions.filter(
        (p) => p !== 'staff' && p !== 'audit-log' && authUser.permissions.includes(p)
      );
    }

    const roleLabel = requestedRole === 'admin' ? 'Admin' : requestedLabel || 'Salesperson';

    if (!/^[a-z0-9._-]{3,40}$/.test(username)) {
      return respond({ error: 'Username must be 3-40 lowercase letters, numbers, dots, or hyphens.' }, 400);
    }
    if (!displayName) return respond({ error: 'Display name is required.' }, 400);
    if (password.length < 6 || password.length > 128) {
      return respond({ error: 'Password must be at least 6 characters.' }, 400);
    }
    if (requestedRole !== 'admin' && permissions.length === 0) {
      return respond({ error: 'Select at least one page permission for this staff account.' }, 400);
    }

    try {
      const info = await db
        .prepare(
          `INSERT INTO users (
            username, display_name, password_hash, role, role_label, permissions_json,
            active, base_salary, commission_rate, employment_status, resigned_at
           ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, 'active', NULL)`
        )
        .bind(
          username,
          displayName,
          await hashPassword(password),
          requestedRole,
          roleLabel,
          JSON.stringify(permissions),
          baseSalary,
          commissionRate
        )
        .run();

      const row = await db
        .prepare(`SELECT ${USER_SELECT_COLS} FROM users WHERE id = ?`)
        .bind(info.meta.last_row_id)
        .first();
      if (!row) return respond({ error: 'Failed to create staff account.' }, 500);
      const createdUser = mapUser(row);

      await recordAuditLog(db, {
        action: 'staff_created',
        entityType: 'user',
        entityId: createdUser.id,
        entityLabel: `${createdUser.displayName} (@${createdUser.username})`,
        details: `Created ${createdUser.roleLabel} account (Salary: ${createdUser.baseSalary}, Commission: ${createdUser.commissionRate}%, ${createdUser.permissions.length} permission(s)).`,
        actor: authUser,
      });

      return respond({ user: createdUser }, 201);
    } catch {
      return respond({ error: 'Username already exists.' }, 409);
    }
  }

  const userIdMatch = path.match(/^\/api\/users\/(\d+)$/);
  if (userIdMatch && method === 'PATCH') {
    if (!hasPermission(authUser, 'staff')) {
      return respond({ error: 'You do not have permission for this action.' }, 403);
    }
    const id = Number(userIdMatch[1]);
    const existing = await db
      .prepare(`SELECT ${USER_SELECT_COLS} FROM users WHERE id = ?`)
      .bind(id)
      .first();
    if (!existing) return respond({ error: 'User not found.' }, 404);
    if (existing.role === 'admin' && authUser.role !== 'admin') {
      return respond({ error: 'Only an Admin can modify an Admin account.' }, 403);
    }

    const body = await readBody(request);
    const displayName =
      body.displayName !== undefined ? cleanStr(body.displayName, 80) : String(existing.display_name);
    const role: UserRole =
      body.role === 'admin' || body.role === 'salesperson' ? body.role : (existing.role as UserRole);
    if (role === 'admin' && authUser.role !== 'admin') {
      return respond({ error: 'Only an Admin can promote a user to Admin.' }, 403);
    }

    const existingEmpStatus: EmploymentStatus =
      String(existing.employment_status ?? 'active') === 'resigned' ? 'resigned' : 'active';
    let nextEmpStatus: EmploymentStatus =
      body.employmentStatus === 'resigned'
        ? 'resigned'
        : body.employmentStatus === 'active'
          ? 'active'
          : existingEmpStatus;

    let active = body.active !== undefined ? (body.active ? 1 : 0) : Number(existing.active);
    if (nextEmpStatus === 'resigned') {
      if (authUser.id === id) {
        return respond({ error: 'You cannot mark your own active session account as resigned.' }, 400);
      }
      active = 0;
    } else if (body.employmentStatus === 'active' && body.active === undefined) {
      active = 1;
    } else if (existingEmpStatus === 'resigned' && body.active === true) {
      nextEmpStatus = 'active';
    }

    const resignedAt =
      nextEmpStatus === 'resigned'
        ? existingEmpStatus === 'resigned' && existing.resigned_at
          ? String(existing.resigned_at)
          : new Date().toISOString()
        : null;

    const baseSalary =
      body.baseSalary !== undefined
        ? roundMoney(cleanNum(body.baseSalary, 0))
        : roundMoney(Number(existing.base_salary ?? 0));
    const commissionRate =
      body.commissionRate !== undefined
        ? roundMoney(Math.min(100, cleanNum(body.commissionRate, 0)))
        : roundMoney(Number(existing.commission_rate ?? 0));

    const newPassword = body.password ? String(body.password) : '';

    const currentPermissions = parseStoredPermissions(existing.role as UserRole, existing.permissions_json);
    let nextPermissions: PagePermission[] =
      role === 'admin'
        ? [...ALL_PAGE_PERMISSIONS]
        : Array.isArray(body.permissions)
          ? sanitizePermissions(body.permissions)
          : currentPermissions;

    if (authUser.role !== 'admin' && Array.isArray(body.permissions)) {
      nextPermissions = nextPermissions.filter(
        (p) => p !== 'staff' && p !== 'audit-log' && authUser.permissions.includes(p)
      );
    }
    if (role !== 'admin' && nextPermissions.length === 0) {
      return respond({ error: 'Select at least one page permission for this staff account.' }, 400);
    }

    const nextRoleLabel =
      role === 'admin'
        ? 'Admin'
        : body.roleLabel !== undefined
          ? cleanStr(body.roleLabel, 40) || 'Salesperson'
          : String(existing.role_label || '').trim() || 'Salesperson';

    if (existing.role === 'admin' && (active === 0 || nextEmpStatus === 'resigned')) {
      return respond({ error: 'VelVora Owner / Admin accounts cannot be disabled.' }, 400);
    }

    if (existing.role === 'admin' && role !== 'admin') {
      const cnt = await db
        .prepare("SELECT COUNT(*) as c FROM users WHERE role = 'admin' AND active = 1 AND employment_status != 'resigned'")
        .first<{ c: number }>();
      if (Number(cnt?.c || 0) <= 1) {
        return respond({ error: 'Cannot demote the last active admin.' }, 400);
      }
    }

    if (newPassword) {
      if (newPassword.length < 6 || newPassword.length > 128) {
        return respond({ error: 'Password must be at least 6 characters.' }, 400);
      }
      await db
        .prepare(
          `UPDATE users
           SET display_name = ?, role = ?, role_label = ?, permissions_json = ?, active = ?,
               base_salary = ?, commission_rate = ?, employment_status = ?, resigned_at = ?, password_hash = ?
           WHERE id = ?`
        )
        .bind(
          displayName,
          role,
          nextRoleLabel,
          JSON.stringify(nextPermissions),
          active,
          baseSalary,
          commissionRate,
          nextEmpStatus,
          resignedAt,
          await hashPassword(newPassword),
          id
        )
        .run();
    } else {
      await db
        .prepare(
          `UPDATE users
           SET display_name = ?, role = ?, role_label = ?, permissions_json = ?, active = ?,
               base_salary = ?, commission_rate = ?, employment_status = ?, resigned_at = ?
           WHERE id = ?`
        )
        .bind(
          displayName,
          role,
          nextRoleLabel,
          JSON.stringify(nextPermissions),
          active,
          baseSalary,
          commissionRate,
          nextEmpStatus,
          resignedAt,
          id
        )
        .run();
    }

    if (existingEmpStatus !== nextEmpStatus) {
      await db
        .prepare('UPDATE salary_records SET employee_status = ? WHERE user_id = ?')
        .bind(nextEmpStatus, id)
        .run();
    }

    const updated = await db
      .prepare(`SELECT ${USER_SELECT_COLS} FROM users WHERE id = ?`)
      .bind(id)
      .first();
    if (!updated) return respond({ error: 'User not found.' }, 404);
    const updatedUser = mapUser(updated);

    const changes: string[] = [];
    if (String(existing.role_label || '') !== updatedUser.roleLabel || existing.role !== updatedUser.role) {
      changes.push(`role -> ${updatedUser.roleLabel}`);
    }
    if (roundMoney(Number(existing.base_salary ?? 0)) !== updatedUser.baseSalary) {
      changes.push(`salary -> ${updatedUser.baseSalary}`);
    }
    if (roundMoney(Number(existing.commission_rate ?? 0)) !== updatedUser.commissionRate) {
      changes.push(`commission -> ${updatedUser.commissionRate}%`);
    }
    if (existingEmpStatus !== updatedUser.employmentStatus) {
      changes.push(updatedUser.employmentStatus === 'resigned' ? 'marked resigned (payroll preserved)' : 'reinstated active');
    } else if (Number(existing.active) !== (updatedUser.active ? 1 : 0)) {
      changes.push(updatedUser.active ? 'reactivated' : 'disabled');
    }
    if (newPassword) changes.push('password reset');
    if (Array.isArray(body.permissions)) changes.push(`${updatedUser.permissions.length} permission(s)`);

    await recordAuditLog(db, {
      action: existingEmpStatus !== 'resigned' && updatedUser.employmentStatus === 'resigned' ? 'staff_resigned' : 'staff_updated',
      entityType: 'user',
      entityId: updatedUser.id,
      entityLabel: `${updatedUser.displayName} (@${updatedUser.username})`,
      details: changes.length > 0 ? `Updated staff account: ${changes.join(', ')}.` : 'Updated staff account details.',
      actor: authUser,
    });

    return respond({ user: updatedUser });
  }

  if (userIdMatch && method === 'DELETE') {
    if (!hasPermission(authUser, 'staff')) {
      return respond({ error: 'You do not have permission for this action.' }, 403);
    }
    const id = Number(userIdMatch[1]);
    if (authUser.id === id) {
      return respond({ error: 'You cannot delete your own active session account.' }, 400);
    }
    const existing = await db
      .prepare('SELECT username, display_name, role, role_label, active FROM users WHERE id = ?')
      .bind(id)
      .first<{ username: string; display_name: string; role: string; role_label: string; active: number }>();
    if (!existing) return respond({ error: 'User not found.' }, 404);
    if (existing.role === 'admin' && authUser.role !== 'admin') {
      return respond({ error: 'Only an Admin can delete an Admin account.' }, 403);
    }
    if (existing.role === 'admin' && Number(existing.active) === 1) {
      const cnt = await db
        .prepare("SELECT COUNT(*) as c FROM users WHERE role = 'admin' AND active = 1 AND employment_status != 'resigned'")
        .first<{ c: number }>();
      if (Number(cnt?.c || 0) <= 1) {
        return respond({ error: 'Cannot delete the last active admin.' }, 400);
      }
    }
    await db
      .prepare("UPDATE salary_records SET employee_status = 'resigned' WHERE user_id = ?")
      .bind(id)
      .run();
    await db.prepare('DELETE FROM users WHERE id = ?').bind(id).run();
    await recordAuditLog(db, {
      action: 'staff_deleted',
      entityType: 'user',
      entityId: id,
      entityLabel: `${existing.display_name} (@${existing.username})`,
      details: `Deleted ${existing.role_label || existing.role} login account (salary records preserved).`,
      actor: authUser,
    });
    return respond({ deleted: true });
  }

  // ==========================================================================
  // PAYROLL, SALARY & COMMISSION ROUTES
  // ==========================================================================
  if (path === '/api/payroll/summary' && method === 'GET') {
    if (!hasPermission(authUser, 'staff')) {
      return respond({ error: 'You do not have permission for this action.' }, 403);
    }
    const defaults = getDefaultPayPeriodRange();
    const rawFrom = cleanStr(url.searchParams.get('from'), 20);
    const rawTo = cleanStr(url.searchParams.get('to'), 20);
    const from = /^\d{4}-\d{2}-\d{2}$/.test(rawFrom) ? rawFrom : defaults.from;
    const to = /^\d{4}-\d{2}-\d{2}$/.test(rawTo) ? rawTo : defaults.to;

    const userRows = await db
      .prepare(
        `SELECT ${USER_SELECT_COLS} FROM users
         ORDER BY CASE WHEN employment_status = 'resigned' THEN 1 ELSE 0 END ASC, id ASC`
      )
      .all();

    const employees: PayrollEmployeeSummary[] = [];
    for (const row of userRows.results) {
      const u = mapUser(row);
      const sales = await computeEmployeePeriodSales(db, u.id, from, to);
      const commissionEarned = roundMoney((sales.netSales * u.commissionRate) / 100);
      const estimatedTotalPayable = roundMoney(u.baseSalary + commissionEarned);

      const relRow = await db
        .prepare(
          `SELECT COUNT(*) as c, MAX(released_at) as last_released_at
           FROM salary_records
           WHERE (user_id = ? OR LOWER(employee_username) = LOWER(?))
             AND period_from <= ? AND period_to >= ?`
        )
        .bind(u.id, u.username, to, from)
        .first<{ c: number; last_released_at: string | null }>();

      employees.push({
        userId: u.id,
        username: u.username,
        displayName: u.displayName,
        role: u.role,
        roleLabel: u.roleLabel,
        active: u.active,
        employmentStatus: u.employmentStatus,
        resignedAt: u.resignedAt,
        baseSalary: u.baseSalary,
        commissionRate: u.commissionRate,
        periodFrom: from,
        periodTo: to,
        billsCount: sales.billsCount,
        grossSales: sales.grossSales,
        returnsAmount: sales.returnsAmount,
        netSales: sales.netSales,
        commissionEarned,
        estimatedTotalPayable,
        releasedCountInPeriod: Number(relRow?.c ?? 0),
        lastReleasedAt: relRow?.last_released_at ? normalizeIsoTimestamp(relRow.last_released_at) : null,
      });
    }

    return respond({ from, to, employees });
  }

  if (path === '/api/payroll/records' && method === 'GET') {
    if (!hasPermission(authUser, 'staff')) {
      return respond({ error: 'You do not have permission for this action.' }, 403);
    }
    const search = cleanStr(url.searchParams.get('search'), 100);
    const employeeKey = cleanStr(url.searchParams.get('employeeKey'), 80).toLowerCase();

    const optionMap = new Map<string, PayrollEmployeeOption>();
    const userRows = await db.prepare(`SELECT ${USER_SELECT_COLS} FROM users ORDER BY id ASC`).all();
    for (const row of userRows.results) {
      const u = mapUser(row);
      const key = u.username.toLowerCase();
      optionMap.set(key, {
        key,
        userId: u.id,
        employeeName: u.displayName,
        employeeUsername: u.username,
        employeeRoleLabel: u.roleLabel,
        employeeStatus: u.employmentStatus,
        recordCount: 0,
      });
    }

    const recordSummaryRows = await db
      .prepare(
        `SELECT LOWER(employee_username) as uname_key,
                employee_username,
                employee_name,
                employee_role_label,
                employee_status,
                user_id,
                COUNT(*) as rec_count
         FROM salary_records
         GROUP BY LOWER(employee_username)
         ORDER BY MAX(id) DESC`
      )
      .all<{
        uname_key: string;
        employee_username: string;
        employee_name: string;
        employee_role_label: string;
        employee_status: string;
        user_id: number | null;
        rec_count: number;
      }>();

    for (const r of recordSummaryRows.results) {
      const existing = optionMap.get(r.uname_key);
      if (existing) {
        existing.recordCount = Number(r.rec_count ?? 0);
      } else {
        optionMap.set(r.uname_key, {
          key: r.uname_key,
          userId: r.user_id != null ? Number(r.user_id) : null,
          employeeName: r.employee_name,
          employeeUsername: r.employee_username,
          employeeRoleLabel: r.employee_role_label || 'Staff',
          employeeStatus: r.employee_status === 'active' ? 'active' : 'resigned',
          recordCount: Number(r.rec_count ?? 0),
        });
      }
    }

    const employees = Array.from(optionMap.values()).sort((a, b) => {
      if (a.employeeStatus !== b.employeeStatus) {
        return a.employeeStatus === 'active' ? -1 : 1;
      }
      return a.employeeName.localeCompare(b.employeeName);
    });

    const clauses: string[] = [];
    const params: unknown[] = [];
    if (employeeKey && employeeKey !== 'all') {
      clauses.push('LOWER(employee_username) = ?');
      params.push(employeeKey);
    }
    if (search) {
      const like = `%${search}%`;
      clauses.push(
        '(employee_name LIKE ? OR employee_username LIKE ? OR employee_role_label LIKE ? OR slip_number LIKE ? OR pay_period_label LIKE ?)'
      );
      params.push(like, like, like, like, like);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const recordRows = await db
      .prepare(`SELECT * FROM salary_records ${where} ORDER BY id DESC`)
      .bind(...params)
      .all();

    return respond({
      records: recordRows.results.map(mapSalaryRecord),
      employees,
    });
  }

  if (path === '/api/payroll/release' && method === 'POST') {
    if (!hasPermission(authUser, 'staff')) {
      return respond({ error: 'You do not have permission for this action.' }, 403);
    }
    const body = await readBody(request);
    const userId = Number(body.userId);
    if (!Number.isInteger(userId) || userId <= 0) {
      return respond({ error: 'Valid staff user ID is required.' }, 400);
    }

    const userRow = await db
      .prepare(`SELECT ${USER_SELECT_COLS} FROM users WHERE id = ?`)
      .bind(userId)
      .first();
    if (!userRow) return respond({ error: 'Staff employee not found.' }, 404);
    const employee = mapUser(userRow);

    const defaults = getDefaultPayPeriodRange();
    const rawFrom = cleanStr(body.periodFrom, 20);
    const rawTo = cleanStr(body.periodTo, 20);
    const periodFrom = /^\d{4}-\d{2}-\d{2}$/.test(rawFrom) ? rawFrom : defaults.from;
    const periodTo = /^\d{4}-\d{2}-\d{2}$/.test(rawTo) ? rawTo : defaults.to;
    if (periodFrom > periodTo) {
      return respond({ error: 'Pay period start date cannot be after end date.' }, 400);
    }

    const payPeriodLabel = cleanStr(body.payPeriodLabel, 80) || `${periodFrom} to ${periodTo}`;
    const baseSalary =
      body.baseSalary !== undefined && body.baseSalary !== ''
        ? roundMoney(cleanNum(body.baseSalary, 0))
        : employee.baseSalary;
    const commissionRate =
      body.commissionRate !== undefined && body.commissionRate !== ''
        ? roundMoney(Math.min(100, cleanNum(body.commissionRate, 0)))
        : employee.commissionRate;
    const bonus = roundMoney(cleanNum(body.bonus, 0));
    const deductions = roundMoney(cleanNum(body.deductions, 0));
    const paymentMethod: SalaryPaymentMethod = body.paymentMethod === 'bank' ? 'bank' : 'cash';
    const notes = cleanStr(body.notes, 300);

    const sales = await computeEmployeePeriodSales(db, employee.id, periodFrom, periodTo);
    const commissionEarned = roundMoney((sales.netSales * commissionRate) / 100);
    const netPayable = roundMoney(Math.max(0, baseSalary + commissionEarned + bonus - deductions));

    const slipNumber = await generateSalarySlipNumber(db);
    const info = await db
      .prepare(
        `INSERT INTO salary_records (
          slip_number, user_id, employee_name, employee_username, employee_role_label, employee_status,
          pay_period_label, period_from, period_to,
          base_salary, bills_count, gross_sales, returns_amount, net_sales,
          commission_rate, commission_earned, bonus, deductions, net_payable,
          payment_method, notes, released_by_id, released_by_name
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        slipNumber,
        employee.id,
        employee.displayName,
        employee.username,
        employee.roleLabel,
        employee.employmentStatus,
        payPeriodLabel,
        periodFrom,
        periodTo,
        baseSalary,
        sales.billsCount,
        sales.grossSales,
        sales.returnsAmount,
        sales.netSales,
        commissionRate,
        commissionEarned,
        bonus,
        deductions,
        netPayable,
        paymentMethod,
        notes,
        authUser.id,
        authUser.displayName
      )
      .run();

    const inserted = await db
      .prepare('SELECT * FROM salary_records WHERE id = ?')
      .bind(info.meta.last_row_id)
      .first();
    if (!inserted) return respond({ error: 'Failed to release salary record.' }, 500);
    const record = mapSalaryRecord(inserted);

    await recordAuditLog(db, {
      action: 'salary_released',
      entityType: 'salary',
      entityId: record.id,
      entityLabel: `${record.slipNumber} · ${record.employeeName}`,
      details: `Released salary for ${record.payPeriodLabel}: Base ${record.baseSalary}, Commission ${record.commissionEarned} (${record.commissionRate}% on ${record.netSales}), Net Paid ${record.netPayable} via ${record.paymentMethod.toUpperCase()}.`,
      actor: authUser,
    });

    return respond({ record }, 201);
  }

  // ==========================================================================
  // PRODUCTS INVENTORY ROUTES
  // ==========================================================================
  if (path === '/api/products' && method === 'GET') {
    const search = cleanStr(url.searchParams.get('search'), 100);
    const category = cleanStr(url.searchParams.get('category'), 60);
    const lowStockOnly = url.searchParams.get('lowStock') === 'true';

    const clauses: string[] = [];
    const params: unknown[] = [];

    if (search) {
      const like = `%${search}%`;
      clauses.push('(name LIKE ? OR sku LIKE ? OR size LIKE ? OR color LIKE ? OR category LIKE ?)');
      params.push(like, like, like, like, like);
    }
    if (category && category !== 'All') {
      clauses.push('category = ?');
      params.push(category);
    }
    if (lowStockOnly) {
      clauses.push('stock <= low_stock_threshold');
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = await db
      .prepare(`SELECT * FROM products ${where} ORDER BY name ASC`)
      .bind(...params)
      .all();

    const canSeeCost = hasPermission(authUser, 'manage-products') || hasPermission(authUser, 'dashboard');
    const canSeeWholesale = canViewWholesalePrice(authUser);
    const products = rows.results.map((row) => {
      const mapped = mapProduct(row);
      return {
        ...mapped,
        costPrice: canSeeCost ? mapped.costPrice : 0,
        wholesalePrice: canSeeWholesale ? mapped.wholesalePrice : 0,
      };
    });
    return respond({ products });
  }

  if (path === '/api/products' && method === 'POST') {
    if (!hasPermission(authUser, 'manage-products')) {
      return respond({ error: 'You do not have permission for this action.' }, 403);
    }
    const body = await readBody(request);
    const name = cleanStr(body.name, 120);
    const sku = cleanStr(body.sku, 40).toUpperCase() || `VLV-${Date.now().toString().slice(-5)}`;
    const category = cleanStr(body.category, 60) || 'Bras';
    const size = cleanStr(body.size, 30) || 'Free Size';
    const color = cleanStr(body.color, 40) || 'Classic';
    const rack = cleanStr(body.rack, 40);
    const retailPrice = cleanNum(body.retailPrice, 0);
    const wholesalePrice = cleanNum(body.wholesalePrice, 0);
    const costPrice = cleanNum(body.costPrice, 0);
    const stock = Math.floor(cleanNum(body.stock, 0));
    const lowStockThreshold = Math.floor(cleanNum(body.lowStockThreshold, 5));

    if (!name) return respond({ error: 'Product name is required.' }, 400);

    try {
      const info = await db
        .prepare(
          `INSERT INTO products (
            sku, name, category, size, color, rack,
            retail_price, wholesale_price, cost_price, stock, low_stock_threshold
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(sku, name, category, size, color, rack, retailPrice, wholesalePrice, costPrice, stock, lowStockThreshold)
        .run();

      const row = await db.prepare('SELECT * FROM products WHERE id = ?').bind(info.meta.last_row_id).first();
      if (!row) return respond({ error: 'Failed to create product.' }, 500);
      return respond({ product: mapProduct(row) }, 201);
    } catch {
      return respond({ error: `A product with SKU "${sku}" already exists.` }, 409);
    }
  }

  const productStockMatch = path.match(/^\/api\/products\/(\d+)\/stock$/);
  if (productStockMatch && method === 'PATCH') {
    if (!hasPermission(authUser, 'manage-products')) {
      return respond({ error: 'You do not have permission for this action.' }, 403);
    }
    const id = Number(productStockMatch[1]);
    const body = await readBody(request);
    const delta = Number(body.delta);
    if (!Number.isInteger(delta)) {
      return respond({ error: 'Invalid stock adjustment.' }, 400);
    }
    const existing = await db
      .prepare('SELECT name, sku, stock FROM products WHERE id = ?')
      .bind(id)
      .first<{ name: string; sku: string; stock: number }>();
    if (!existing) return respond({ error: 'Product not found.' }, 404);

    const nextStock = Math.max(0, Number(existing.stock) + delta);
    await db
      .prepare("UPDATE products SET stock = ?, updated_at = datetime('now') WHERE id = ?")
      .bind(nextStock, id)
      .run();

    const appliedDelta = nextStock - Number(existing.stock);
    if (appliedDelta !== 0) {
      const sign = appliedDelta > 0 ? `+${appliedDelta}` : String(appliedDelta);
      await recordAuditLog(db, {
        action: 'stock_adjusted',
        entityType: 'product',
        entityId: id,
        entityLabel: `${existing.name} (${existing.sku})`,
        details: `Quick stock adjustment: ${existing.stock} -> ${nextStock} (${sign} units).`,
        actor: authUser,
      });
    }

    const row = await db.prepare('SELECT * FROM products WHERE id = ?').bind(id).first();
    return respond({ product: row ? mapProduct(row) : null });
  }

  const productIdMatch = path.match(/^\/api\/products\/(\d+)$/);
  if (productIdMatch && method === 'PUT') {
    if (!hasPermission(authUser, 'manage-products')) {
      return respond({ error: 'You do not have permission for this action.' }, 403);
    }
    const id = Number(productIdMatch[1]);
    const existing = await db
      .prepare('SELECT id, name, sku, stock, retail_price, wholesale_price, cost_price FROM products WHERE id = ?')
      .bind(id)
      .first<{
        id: number;
        name: string;
        sku: string;
        stock: number;
        retail_price: number;
        wholesale_price: number;
        cost_price: number;
      }>();
    if (!existing) return respond({ error: 'Product not found.' }, 404);

    const body = await readBody(request);
    const name = cleanStr(body.name, 120);
    const sku = cleanStr(body.sku, 40).toUpperCase();
    const category = cleanStr(body.category, 60) || 'Bras';
    const size = cleanStr(body.size, 30) || 'Free Size';
    const color = cleanStr(body.color, 40) || 'Classic';
    const rack = cleanStr(body.rack, 40);
    const retailPrice = cleanNum(body.retailPrice, 0);
    const wholesalePrice = cleanNum(body.wholesalePrice, 0);
    const costPrice = cleanNum(body.costPrice, 0);
    const stock = Math.floor(cleanNum(body.stock, 0));
    const lowStockThreshold = Math.floor(cleanNum(body.lowStockThreshold, 5));

    if (!name || !sku) return respond({ error: 'Product name and SKU are required.' }, 400);

    try {
      await db
        .prepare(
          `UPDATE products
           SET sku = ?, name = ?, category = ?, size = ?, color = ?, rack = ?,
               retail_price = ?, wholesale_price = ?, cost_price = ?, stock = ?,
               low_stock_threshold = ?, updated_at = datetime('now')
           WHERE id = ?`
        )
        .bind(sku, name, category, size, color, rack, retailPrice, wholesalePrice, costPrice, stock, lowStockThreshold, id)
        .run();

      if (stock !== Number(existing.stock)) {
        const diff = stock - Number(existing.stock);
        const sign = diff > 0 ? `+${diff}` : String(diff);
        await recordAuditLog(db, {
          action: 'stock_adjusted',
          entityType: 'product',
          entityId: id,
          entityLabel: `${name} (${sku})`,
          details: `Stock edited from ${existing.stock} to ${stock} (${sign} units).`,
          actor: authUser,
        });
      }

      const priceNotes: string[] = [];
      if (retailPrice !== Number(existing.retail_price)) priceNotes.push(`Retail ${existing.retail_price} -> ${retailPrice}`);
      if (wholesalePrice !== Number(existing.wholesale_price)) priceNotes.push(`Wholesale ${existing.wholesale_price} -> ${wholesalePrice}`);
      if (costPrice !== Number(existing.cost_price)) priceNotes.push(`Cost ${existing.cost_price} -> ${costPrice}`);
      if (priceNotes.length > 0) {
        await recordAuditLog(db, {
          action: 'product_updated',
          entityType: 'product',
          entityId: id,
          entityLabel: `${name} (${sku})`,
          details: `Price updated: ${priceNotes.join(', ')}.`,
          actor: authUser,
        });
      }

      const row = await db.prepare('SELECT * FROM products WHERE id = ?').bind(id).first();
      return respond({ product: row ? mapProduct(row) : null });
    } catch {
      return respond({ error: `SKU "${sku}" is already used by another product.` }, 409);
    }
  }

  if (productIdMatch && method === 'DELETE') {
    if (!hasPermission(authUser, 'manage-products')) {
      return respond({ error: 'You do not have permission for this action.' }, 403);
    }
    const id = Number(productIdMatch[1]);
    const body = await readBody(request);
    const password = typeof body.password === 'string' ? body.password : '';
    if (!password) {
      return respond({ error: 'Account password is required to delete a product.' }, 400);
    }

    const envPasscode = getEnvAdminPasscode(env);
    let passwordValid = false;
    if (envPasscode.length > 0 && authUser.username === 'admin') {
      passwordValid = safeEqualString(password, envPasscode);
    } else {
      const userRow = await db
        .prepare('SELECT password_hash, active FROM users WHERE id = ?')
        .bind(authUser.id)
        .first<{ password_hash: string; active: number }>();
      if (userRow && Number(userRow.active) === 1) {
        passwordValid = await verifyPassword(password, String(userRow.password_hash));
      }
    }

    if (!passwordValid) {
      return respond({ error: 'Incorrect password. Product was not deleted.' }, 403);
    }

    const existing = await db
      .prepare('SELECT name, sku, category, size, color, stock FROM products WHERE id = ?')
      .bind(id)
      .first<{ name: string; sku: string; category: string; size: string; color: string; stock: number }>();
    if (!existing) return respond({ error: 'Product not found.' }, 404);

    await db.prepare('DELETE FROM products WHERE id = ?').bind(id).run();
    await recordAuditLog(db, {
      action: 'product_deleted',
      entityType: 'product',
      entityId: id,
      entityLabel: `${existing.name} (${existing.sku})`,
      details: `Deleted ${existing.category} · ${existing.size} · ${existing.color} (last stock: ${existing.stock}).`,
      actor: authUser,
    });
    return respond({ deleted: true });
  }

  // ==========================================================================
  // CUSTOMERS & CREDIT LEDGER ROUTES
  // ==========================================================================
  if (path === '/api/customers' && method === 'GET') {
    const search = cleanStr(url.searchParams.get('search'), 100);
    const res = search
      ? await db
          .prepare('SELECT * FROM customers WHERE name LIKE ? OR phone LIKE ? OR address LIKE ? ORDER BY name ASC')
          .bind(`%${search}%`, `%${search}%`, `%${search}%`)
          .all()
      : await db.prepare('SELECT * FROM customers ORDER BY name ASC').all();
    return respond({ customers: res.results.map(mapCustomer) });
  }

  if (path === '/api/customers' && method === 'POST') {
    if (!hasAnyPermission(authUser, ['customers', 'new-sale'])) {
      return respond({ error: 'You do not have permission for this action.' }, 403);
    }
    const body = await readBody(request);
    const name = cleanStr(body.name, 100);
    const phone = cleanStr(body.phone, 40);
    const address = cleanStr(body.address, 180);
    const allowWholesale = canViewWholesalePrice(authUser);
    const customerType: PriceTier =
      allowWholesale && body.customerType === 'wholesale' ? 'wholesale' : 'retail';
    if (!name) return respond({ error: 'Customer name is required.' }, 400);

    const info = await db
      .prepare('INSERT INTO customers (name, phone, address, customer_type, credit_balance) VALUES (?, ?, ?, ?, 0)')
      .bind(name, phone, address, customerType)
      .run();
    const row = await db.prepare('SELECT * FROM customers WHERE id = ?').bind(info.meta.last_row_id).first();
    return respond({ customer: row ? mapCustomer(row) : null }, 201);
  }

  const custPayMatch = path.match(/^\/api\/customers\/(\d+)\/pay-credit$/);
  if (custPayMatch && method === 'POST') {
    if (!hasAnyPermission(authUser, ['customers', 'history', 'manage-bills'])) {
      return respond({ error: 'You do not have permission for this action.' }, 403);
    }
    const id = Number(custPayMatch[1]);
    const body = await readBody(request);
    const amount = cleanNum(body.amount, 0);
    if (amount <= 0) return respond({ error: 'Enter a valid payment amount greater than 0.' }, 400);

    const existing = await db.prepare('SELECT * FROM customers WHERE id = ?').bind(id).first();
    if (!existing) return respond({ error: 'Customer not found.' }, 404);

    const nextCredit = Math.max(0, Number(existing.credit_balance) - amount);
    await db.prepare('UPDATE customers SET credit_balance = ? WHERE id = ?').bind(nextCredit, id).run();
    const row = await db.prepare('SELECT * FROM customers WHERE id = ?').bind(id).first();
    return respond({ customer: row ? mapCustomer(row) : null });
  }

  const custIdMatch = path.match(/^\/api\/customers\/(\d+)$/);
  if (custIdMatch && method === 'PUT') {
    if (!hasPermission(authUser, 'manage-bills')) {
      return respond({ error: 'You do not have permission for this action.' }, 403);
    }
    const id = Number(custIdMatch[1]);
    const body = await readBody(request);
    const name = cleanStr(body.name, 100);
    const phone = cleanStr(body.phone, 40);
    const address = cleanStr(body.address, 180);
    const customerType: PriceTier = body.customerType === 'wholesale' ? 'wholesale' : 'retail';
    if (!name) return respond({ error: 'Valid customer ID and name are required.' }, 400);

    const result = await db
      .prepare('UPDATE customers SET name = ?, phone = ?, address = ?, customer_type = ? WHERE id = ?')
      .bind(name, phone, address, customerType, id)
      .run();
    if ((result.meta.changes ?? 0) === 0) return respond({ error: 'Customer not found.' }, 404);
    const row = await db.prepare('SELECT * FROM customers WHERE id = ?').bind(id).first();
    return respond({ customer: row ? mapCustomer(row) : null });
  }

  // ==========================================================================
  // BILLS, HOLD BILLS & CHECKOUT ROUTES
  // ==========================================================================
  if (path === '/api/bills' && method === 'GET') {
    const status = cleanStr(url.searchParams.get('status'), 20);
    const from = cleanStr(url.searchParams.get('from'), 20);
    const to = cleanStr(url.searchParams.get('to'), 20);
    const search = cleanStr(url.searchParams.get('search'), 80);

    const clauses: string[] = [];
    const params: unknown[] = [];

    if (status && ['completed', 'hold', 'cancelled'].includes(status)) {
      clauses.push('status = ?');
      params.push(status);
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(from)) {
      clauses.push('date(created_at) >= date(?)');
      params.push(from);
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(to)) {
      clauses.push('date(created_at) <= date(?)');
      params.push(to);
    }
    if (search) {
      const like = `%${search}%`;
      clauses.push('(bill_number LIKE ? OR customer_name LIKE ? OR created_by_name LIKE ?)');
      params.push(like, like, like);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const billRows = await db
      .prepare(`SELECT id FROM bills ${where} ORDER BY datetime(created_at) DESC, id DESC LIMIT 200`)
      .bind(...params)
      .all<{ id: number }>();

    const bills = await loadBillsWithItems(db, billRows.results.map((r) => Number(r.id)));
    return respond({ bills });
  }

  if (path === '/api/bills' && method === 'POST') {
    const body = await readBody(request);
    const status: BillStatus = body.status === 'hold' ? 'hold' : 'completed';
    if (
      status === 'hold'
        ? !hasPermission(authUser, 'hold') && !hasPermission(authUser, 'new-sale')
        : !hasPermission(authUser, 'new-sale')
    ) {
      return respond({ error: 'You do not have permission to create bills.' }, 403);
    }

    const holdBillId = body.holdBillId ? Number(body.holdBillId) : null;
    const customerId = body.customerId ? Number(body.customerId) : null;
    let customerName = cleanStr(body.customerName, 100) || 'Walking Customer';
    const rawItems = Array.isArray(body.items) ? body.items : [];
    if (rawItems.length === 0) return respond({ error: 'Add at least one product to the bill.' }, 400);

    const settings = await getSettingsRow(db);
    const discount = cleanNum(body.discount, 0);
    const labour = cleanNum(body.labour, 0);
    const tax = cleanNum(body.tax, 0);
    const notes = cleanStr(body.notes, 240);
    const autoPrint = body.autoPrint !== false;
    const paperWidth: PaperWidth =
      body.paperWidth === '58mm' || body.paperWidth === '80mm'
        ? body.paperWidth
        : settings.defaultPaperWidth;

    const paymentMethodInput = cleanStr(body.paymentMethod, 20);
    const paymentMethod: PaymentMethod = ['cash', 'bank', 'credit', 'split'].includes(paymentMethodInput)
      ? (paymentMethodInput as PaymentMethod)
      : 'cash';

    if (customerId) {
      const cust = await db
        .prepare('SELECT name FROM customers WHERE id = ?')
        .bind(customerId)
        .first<{ name: string }>();
      if (cust) customerName = cust.name;
    }

    const normalizedItems: Array<Omit<BillItem, 'id'> & { costPrice: number }> = [];
    let subTotal = 0;

    const allowWholesale = canViewWholesalePrice(authUser);
    for (const raw of rawItems) {
      const rec = raw as Record<string, unknown>;
      const productId = Number(rec?.productId);
      const qty = Math.floor(cleanNum(rec?.qty, 0));
      const unitPrice = cleanNum(rec?.unitPrice, 0);
      const priceTier: PriceTier =
        allowWholesale && rec?.priceTier === 'wholesale' ? 'wholesale' : 'retail';
      const packed = Boolean(rec?.packed);

      if (!Number.isInteger(productId) || productId <= 0 || qty <= 0) {
        return respond({ error: 'Each bill item must have a valid product and quantity >= 1.' }, 400);
      }

      const prod = await db.prepare('SELECT * FROM products WHERE id = ?').bind(productId).first();
      if (!prod) return respond({ error: `Product #${productId} no longer exists.` }, 404);
      if (status === 'completed' && Number(prod.stock) < qty) {
        return respond(
          { error: `Insufficient stock for ${String(prod.name)}. Available: ${Number(prod.stock)}.` },
          400
        );
      }

      const lineTotal = Number((unitPrice * qty).toFixed(2));
      const costPrice = Number(prod.cost_price || 0);
      subTotal += lineTotal;
      normalizedItems.push({
        productId,
        productName: String(prod.name),
        sku: String(prod.sku),
        size: String(prod.size),
        color: String(prod.color),
        rack: String(prod.rack ?? ''),
        priceTier,
        unitPrice,
        costPrice,
        qty,
        packed,
        lineTotal,
      });
    }

    subTotal = Number(subTotal.toFixed(2));
    const grandTotal = Number(Math.max(0, subTotal - discount + labour + tax).toFixed(2));
    const paidAmount = status === 'completed' ? Math.min(cleanNum(body.paidAmount, 0), grandTotal) : 0;
    const creditAmount = status === 'completed' ? Number(Math.max(0, grandTotal - paidAmount).toFixed(2)) : 0;

    if (holdBillId) {
      await db.prepare("DELETE FROM bills WHERE id = ? AND status = 'hold'").bind(holdBillId).run();
    }

    const billNumber = await generateBillNumber(db);
    const billRes = await db
      .prepare(
        `INSERT INTO bills (
          bill_number, status, customer_id, customer_name,
          sub_total, discount, labour, tax, grand_total,
          payment_method, paid_amount, credit_amount, notes,
          created_by_id, created_by_name
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        billNumber,
        status,
        customerId,
        customerName,
        subTotal,
        discount,
        labour,
        tax,
        grandTotal,
        paymentMethod,
        paidAmount,
        creditAmount,
        notes,
        authUser.id,
        authUser.displayName
      )
      .run();

    const createdBillId = Number(billRes.meta.last_row_id);
    const batchStmts: D1PreparedStatement[] = [];

    for (const item of normalizedItems) {
      batchStmts.push(
        db
          .prepare(
            `INSERT INTO bill_items (
              bill_id, product_id, product_name, sku, size, color, rack,
              price_tier, unit_price, cost_price, qty, packed, line_total
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .bind(
            createdBillId,
            item.productId,
            item.productName,
            item.sku,
            item.size,
            item.color,
            item.rack ?? '',
            item.priceTier,
            item.unitPrice,
            item.costPrice,
            item.qty,
            item.packed ? 1 : 0,
            item.lineTotal
          )
      );
      if (status === 'completed') {
        batchStmts.push(
          db
            .prepare("UPDATE products SET stock = MAX(0, stock - ?), updated_at = datetime('now') WHERE id = ?")
            .bind(item.qty, item.productId)
        );
      }
    }

    if (status === 'completed' && customerId && creditAmount > 0) {
      batchStmts.push(
        db
          .prepare('UPDATE customers SET credit_balance = credit_balance + ? WHERE id = ?')
          .bind(creditAmount, customerId)
      );
    }

    if (batchStmts.length > 0) {
      await db.batch(batchStmts);
    }

    const bill = (await loadBillWithItems(db, createdBillId))!;
    let printJob: PrintJob | null = null;

    if (status === 'completed' && autoPrint) {
      const payload = buildReceiptPayload(bill, settings);
      const printRes = await db
        .prepare(
          `INSERT INTO print_jobs (bill_id, bill_number, paper_width, status, payload_json, requested_by)
           VALUES (?, ?, ?, 'pending', ?, ?)`
        )
        .bind(createdBillId, billNumber, paperWidth, JSON.stringify(payload), authUser.displayName)
        .run();
      const jobRow = await db
        .prepare('SELECT * FROM print_jobs WHERE id = ?')
        .bind(printRes.meta.last_row_id)
        .first();
      if (jobRow) printJob = mapPrintJob(jobRow);
    }

    return respond({ bill, printJob }, 201);
  }

  const billCancelMatch = path.match(/^\/api\/bills\/(\d+)\/cancel$/);
  if (billCancelMatch && method === 'POST') {
    if (!hasPermission(authUser, 'manage-bills')) {
      return respond({ error: 'You do not have permission for this action.' }, 403);
    }
    const id = Number(billCancelMatch[1]);
    const bill = await loadBillWithItems(db, id);
    if (!bill) return respond({ error: 'Bill not found.' }, 404);
    if (bill.status !== 'completed') return respond({ error: 'Only completed bills can be cancelled.' }, 400);

    const stmts: D1PreparedStatement[] = [
      db.prepare("UPDATE bills SET status = 'cancelled' WHERE id = ?").bind(id),
    ];
    for (const item of bill.items) {
      if (item.productId) {
        stmts.push(
          db
            .prepare("UPDATE products SET stock = stock + ?, updated_at = datetime('now') WHERE id = ?")
            .bind(item.qty, item.productId)
        );
      }
    }
    if (bill.customerId && bill.creditAmount > 0) {
      stmts.push(
        db
          .prepare('UPDATE customers SET credit_balance = MAX(0, credit_balance - ?) WHERE id = ?')
          .bind(bill.creditAmount, bill.customerId)
      );
    }
    await db.batch(stmts);

    const cur = (await getSettingsRow(db)).currencySymbol || 'Rs.';
    await recordAuditLog(db, {
      action: 'bill_cancelled',
      entityType: 'bill',
      entityId: bill.id,
      entityLabel: bill.billNumber,
      details: `Cancelled bill for ${bill.customerName} (${cur} ${bill.grandTotal.toLocaleString()}, ${bill.items.length} line item(s) restored to stock).`,
      actor: authUser,
    });

    return respond({ bill: await loadBillWithItems(db, id) });
  }

  const billSettleMatch = path.match(/^\/api\/bills\/(\d+)\/settle$/);
  if (billSettleMatch && method === 'POST') {
    if (!hasAnyPermission(authUser, ['history', 'customers', 'manage-bills'])) {
      return respond({ error: 'You do not have permission for this action.' }, 403);
    }
    const id = Number(billSettleMatch[1]);
    const body = await readBody(request);
    const amount = cleanNum(body.amount, 0);
    if (amount <= 0) return respond({ error: 'Valid bill ID and payment amount required.' }, 400);

    const bill = await loadBillWithItems(db, id);
    if (!bill || bill.status !== 'completed') return respond({ error: 'Completed bill not found.' }, 404);
    if (bill.creditAmount <= 0) return respond({ error: 'This bill has no outstanding credit balance.' }, 400);

    const applied = Math.min(amount, bill.creditAmount);
    const stmts: D1PreparedStatement[] = [
      db
        .prepare('UPDATE bills SET paid_amount = paid_amount + ?, credit_amount = MAX(0, credit_amount - ?) WHERE id = ?')
        .bind(applied, applied, id),
    ];
    if (bill.customerId) {
      stmts.push(
        db
          .prepare('UPDATE customers SET credit_balance = MAX(0, credit_balance - ?) WHERE id = ?')
          .bind(applied, bill.customerId)
      );
    }
    await db.batch(stmts);

    const cur = (await getSettingsRow(db)).currencySymbol || 'Rs.';
    const remaining = Math.max(0, Number((bill.creditAmount - applied).toFixed(2)));
    await recordAuditLog(db, {
      action: 'credit_settled',
      entityType: 'bill',
      entityId: bill.id,
      entityLabel: bill.billNumber,
      details: `Collected ${cur} ${applied.toLocaleString()} credit from ${bill.customerName} (remaining due: ${cur} ${remaining.toLocaleString()}).`,
      actor: authUser,
    });

    return respond({ bill: await loadBillWithItems(db, id) });
  }

  const billRecordPrintMatch = path.match(/^\/api\/bills\/(\d+)\/record-print$/);
  if (billRecordPrintMatch && method === 'POST') {
    const id = Number(billRecordPrintMatch[1]);
    await ensureBillPrintCountColumn(db);
    const existing = await db
      .prepare('SELECT id, print_count FROM bills WHERE id = ?')
      .bind(id)
      .first<{ id: number; print_count: number }>();
    if (!existing) return respond({ error: 'Bill not found.' }, 404);
    const prevCount = Number(existing.print_count ?? 0);
    const nextCount = prevCount + 1;
    await db.prepare('UPDATE bills SET print_count = ? WHERE id = ?').bind(nextCount, id).run();
    return respond({ printCount: nextCount, isDuplicate: prevCount > 0 });
  }

  const billIdMatch = path.match(/^\/api\/bills\/(\d+)$/);
  if (billIdMatch && method === 'GET') {
    const id = Number(billIdMatch[1]);
    const bill = await loadBillWithItems(db, id);
    if (!bill) return respond({ error: 'Bill not found.' }, 404);
    return respond({ bill });
  }

  if (billIdMatch && method === 'DELETE') {
    if (!hasPermission(authUser, 'hold')) {
      return respond({ error: 'You do not have permission for this action.' }, 403);
    }
    const id = Number(billIdMatch[1]);
    const result = await db.prepare("DELETE FROM bills WHERE id = ? AND status = 'hold'").bind(id).run();
    if ((result.meta.changes ?? 0) === 0) return respond({ error: 'Hold bill not found.' }, 404);
    return respond({ deleted: true });
  }

  // ==========================================================================
  // 7-DAY PRODUCT RETURNS ROUTES
  // ==========================================================================
  if (path === '/api/returns/lookup' && method === 'GET') {
    if (!hasPermission(authUser, 'returns')) {
      return respond({ error: 'You do not have permission for this action.' }, 403);
    }
    const query = cleanStr(url.searchParams.get('query'), 100);
    if (!query) return respond({ bills: [] });

    const like = `%${query}%`;
    const matched = await db
      .prepare(
        `SELECT DISTINCT b.id
         FROM bills b
         LEFT JOIN bill_items bi ON bi.bill_id = b.id
         WHERE b.status = 'completed'
           AND (b.bill_number LIKE ? OR bi.sku LIKE ? OR bi.product_name LIKE ?)
         ORDER BY datetime(b.created_at) DESC, b.id DESC
         LIMIT 20`
      )
      .bind(like, like, like)
      .all<{ id: number }>();

    const loaded = await loadBillsWithItems(db, matched.results.map((row) => Number(row.id)));
    const bills: ReturnLookupBill[] = await Promise.all(loaded.map((bill) => buildReturnLookupBill(db, bill)));
    return respond({ bills });
  }

  if (path === '/api/returns' && method === 'GET') {
    if (!hasPermission(authUser, 'returns')) {
      return respond({ error: 'You do not have permission for this action.' }, 403);
    }
    const search = cleanStr(url.searchParams.get('search'), 100);
    const res = search
      ? await db
          .prepare(
            `SELECT DISTINCT r.id
             FROM returns r
             LEFT JOIN return_items ri ON ri.return_id = r.id
             WHERE r.return_number LIKE ? OR r.bill_number LIKE ? OR r.customer_name LIKE ? OR ri.sku LIKE ?
             ORDER BY datetime(r.created_at) DESC, r.id DESC
             LIMIT 100`
          )
          .bind(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`)
          .all<{ id: number }>()
      : await db
          .prepare('SELECT id FROM returns ORDER BY datetime(created_at) DESC, id DESC LIMIT 100')
          .all<{ id: number }>();

    const returns = await loadReturnRecords(db, res.results.map((r) => Number(r.id)));
    return respond({ returns });
  }

  if (path === '/api/returns' && method === 'POST') {
    if (!hasPermission(authUser, 'returns')) {
      return respond({ error: 'You do not have permission for this action.' }, 403);
    }
    const body = await readBody(request);
    const billId = Number(body.billId);
    const rawItems = Array.isArray(body.items) ? body.items : [];
    const refundMethodInput = cleanStr(body.refundMethod, 30);
    const refundMethod: RefundMethod = ['cash', 'bank', 'credit_adjustment'].includes(refundMethodInput)
      ? (refundMethodInput as RefundMethod)
      : 'cash';
    const reason = cleanStr(body.reason, 200);
    const restockItems = body.restockItems !== false;
    const autoPrint = body.autoPrint !== false;
    const settings = await getSettingsRow(db);
    const paperWidth: PaperWidth =
      body.paperWidth === '58mm' || body.paperWidth === '80mm'
        ? body.paperWidth
        : settings.defaultPaperWidth;

    if (!Number.isInteger(billId) || billId <= 0) {
      return respond({ error: 'Valid original bill ID is required.' }, 400);
    }
    if (rawItems.length === 0) {
      return respond({ error: 'Select at least one item quantity to return.' }, 400);
    }

    const bill = await loadBillWithItems(db, billId);
    if (!bill || bill.status !== 'completed') {
      return respond({ error: 'Original completed bill not found.' }, 404);
    }

    const lookup = await buildReturnLookupBill(db, bill);
    if (!lookup.withinReturnWindow) {
      return respond(
        { error: `Return window expired: this bill is ${lookup.daysSinceSale} days old (returns are accepted within 7 days).` },
        400
      );
    }

    const itemMap = new Map(lookup.items.map((it) => [it.id, it]));
    const itemsToInsert: Array<Omit<ReturnItem, 'id'> & { priceTier: PriceTier; costPrice: number }> = [];
    let refundAmount = 0;

    for (const rawReq of rawItems) {
      const reqItem = rawReq as Record<string, unknown>;
      const billItemId = Number(reqItem?.billItemId);
      const qty = Math.floor(cleanNum(reqItem?.qty, 0));
      if (!Number.isInteger(billItemId) || billItemId <= 0 || qty <= 0) continue;

      const orig = itemMap.get(billItemId);
      if (!orig) {
        return respond({ error: 'One of the selected items does not belong to this bill.' }, 400);
      }
      if (qty > orig.returnableQty) {
        return respond(
          { error: `Cannot return ${qty} of ${orig.productName}. Maximum returnable quantity is ${orig.returnableQty}.` },
          400
        );
      }

      const costRow = await db
        .prepare(
          `SELECT CASE WHEN bi.cost_price > 0 THEN bi.cost_price ELSE COALESCE(p.cost_price, 0) END AS resolved_cost
           FROM bill_items bi
           LEFT JOIN products p ON p.id = bi.product_id
           WHERE bi.id = ?`
        )
        .bind(billItemId)
        .first<{ resolved_cost?: number }>();
      const costPrice = Number(costRow?.resolved_cost || 0);
      const lineTotal = Number((orig.effectiveUnitPrice * qty).toFixed(2));
      refundAmount += lineTotal;
      itemsToInsert.push({
        billItemId,
        productId: orig.productId,
        productName: orig.productName,
        sku: orig.sku,
        size: orig.size,
        color: orig.color,
        rack: orig.rack ?? '',
        priceTier: orig.priceTier,
        unitPrice: orig.effectiveUnitPrice,
        costPrice,
        qty,
        lineTotal,
      });
    }

    if (itemsToInsert.length === 0) {
      return respond({ error: 'Specify at least 1 unit to return.' }, 400);
    }

    refundAmount = Number(refundAmount.toFixed(2));
    const returnNumber = await generateReturnNumber(db);
    const retRes = await db
      .prepare(
        `INSERT INTO returns (
          return_number, bill_id, bill_number, customer_id, customer_name,
          refund_method, refund_amount, reason, restock_items,
          processed_by_id, processed_by_name
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        returnNumber,
        bill.id,
        bill.billNumber,
        bill.customerId,
        bill.customerName,
        refundMethod,
        refundAmount,
        reason,
        restockItems ? 1 : 0,
        authUser.id,
        authUser.displayName
      )
      .run();

    const createdReturnId = Number(retRes.meta.last_row_id);
    const batchStmts: D1PreparedStatement[] = [];

    for (const item of itemsToInsert) {
      batchStmts.push(
        db
          .prepare(
            `INSERT INTO return_items (
              return_id, bill_item_id, product_id, product_name, sku, size, color, rack,
              price_tier, unit_price, cost_price, qty, line_total
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .bind(
            createdReturnId,
            item.billItemId,
            item.productId || null,
            item.productName,
            item.sku,
            item.size,
            item.color,
            item.rack ?? '',
            item.priceTier,
            item.unitPrice,
            item.costPrice,
            item.qty,
            item.lineTotal
          )
      );
      if (restockItems && item.productId) {
        batchStmts.push(
          db
            .prepare("UPDATE products SET stock = stock + ?, updated_at = datetime('now') WHERE id = ?")
            .bind(item.qty, item.productId)
        );
      }
    }

    if (refundMethod === 'credit_adjustment') {
      const billCreditReduction = Math.min(bill.creditAmount, refundAmount);
      if (billCreditReduction > 0) {
        batchStmts.push(
          db
            .prepare('UPDATE bills SET credit_amount = MAX(0, credit_amount - ?) WHERE id = ?')
            .bind(billCreditReduction, bill.id)
        );
      }
      if (bill.customerId) {
        batchStmts.push(
          db
            .prepare('UPDATE customers SET credit_balance = MAX(0, credit_balance - ?) WHERE id = ?')
            .bind(refundAmount, bill.customerId)
        );
      }
    }

    if (batchStmts.length > 0) {
      await db.batch(batchStmts);
    }

    const itemsSummary = itemsToInsert.map((it) => `${it.qty}x ${it.productName}`).join(', ');
    await recordAuditLog(db, {
      action: 'bill_returned',
      entityType: 'return',
      entityId: createdReturnId,
      entityLabel: `${returnNumber} (Bill ${bill.billNumber})`,
      details: `Refunded ${settings.currencySymbol || 'Rs.'} ${refundAmount.toLocaleString()} via ${refundMethod.replace('_', ' ')} (${restockItems ? 'restocked' : 'not restocked'}): ${itemsSummary}${reason ? ` · Reason: ${reason}` : ''}`,
      actor: authUser,
    });

    const returnRecord = (await loadReturnRecord(db, createdReturnId))!;
    let printJob: PrintJob | null = null;
    if (autoPrint) {
      const payload = buildReturnSlipPayload(returnRecord, settings);
      const printRes = await db
        .prepare(
          `INSERT INTO print_jobs (bill_id, bill_number, paper_width, status, payload_json, requested_by)
           VALUES (?, ?, ?, 'pending', ?, ?)`
        )
        .bind(bill.id, returnRecord.returnNumber, paperWidth, JSON.stringify(payload), authUser.displayName)
        .run();
      const jobRow = await db
        .prepare('SELECT * FROM print_jobs WHERE id = ?')
        .bind(printRes.meta.last_row_id)
        .first();
      if (jobRow) printJob = mapPrintJob(jobRow);
    }

    return respond({ returnRecord, printJob }, 201);
  }

  // ==========================================================================
  // ANALYTICS & PDF SALES REPORT ROUTE
  // ==========================================================================
  if (path === '/api/analytics' && method === 'GET') {
    if (!hasPermission(authUser, 'dashboard')) {
      return respond({ error: 'You do not have permission for this action.' }, 403);
    }
    const today = new Date().toISOString().slice(0, 10);
    const rawFrom = url.searchParams.get('from') || '';
    const rawTo = url.searchParams.get('to') || '';
    const from = /^\d{4}-\d{2}-\d{2}$/.test(rawFrom) ? rawFrom : today;
    const to = /^\d{4}-\d{2}-\d{2}$/.test(rawTo) ? rawTo : today;
    const year = Number(to.slice(0, 4)) || new Date().getFullYear();

    const rawSalespersonId = Number(url.searchParams.get('salespersonId'));
    const salespersonId = Number.isInteger(rawSalespersonId) && rawSalespersonId > 0 ? rawSalespersonId : null;

    const userRows = await db
      .prepare('SELECT id, username, display_name, role, role_label FROM users ORDER BY display_name ASC')
      .all<{ id: number; username: string; display_name: string; role: string; role_label: string }>();

    const peopleMap = new Map<number, SalespersonOption>();
    for (const u of userRows.results) {
      const label = String(u.role_label || '').trim() || (u.role === 'admin' ? 'Admin' : 'Salesperson');
      peopleMap.set(Number(u.id), {
        id: Number(u.id),
        displayName: String(u.display_name),
        username: String(u.username),
        roleLabel: label,
      });
    }

    const billStaffRows = await db
      .prepare('SELECT DISTINCT created_by_id, created_by_name FROM bills WHERE created_by_id > 0')
      .all<{ created_by_id: number; created_by_name: string }>();
    for (const bs of billStaffRows.results) {
      const sid = Number(bs.created_by_id);
      if (!peopleMap.has(sid)) {
        peopleMap.set(sid, {
          id: sid,
          displayName: String(bs.created_by_name || `Staff #${sid}`),
          username: `staff-${sid}`,
          roleLabel: 'Past Staff',
        });
      }
    }
    const salespeople = Array.from(peopleMap.values()).sort((a, b) => a.displayName.localeCompare(b.displayName));
    const salespersonName = salespersonId !== null ? (peopleMap.get(salespersonId)?.displayName ?? null) : null;

    const completedBillsRes =
      salespersonId !== null
        ? await db
            .prepare(
              `SELECT id FROM bills
               WHERE status = 'completed'
                 AND date(created_at) >= date(?)
                 AND date(created_at) <= date(?)
                 AND created_by_id = ?
               ORDER BY datetime(created_at) DESC, id DESC`
            )
            .bind(from, to, salespersonId)
            .all<{ id: number }>()
        : await db
            .prepare(
              `SELECT id FROM bills
               WHERE status = 'completed'
                 AND date(created_at) >= date(?)
                 AND date(created_at) <= date(?)
               ORDER BY datetime(created_at) DESC, id DESC`
            )
            .bind(from, to)
            .all<{ id: number }>();

    const bills = await loadBillsWithItems(db, completedBillsRes.results.map((r) => Number(r.id)));

    let grossSale = 0;
    let totalDiscount = 0;
    let totalSale = 0;
    let bankSale = 0;
    let cashSale = 0;
    let creditSale = 0;
    let retailSale = 0;
    let wholesaleSale = 0;
    let totalItemsSold = 0;

    const productStatsMap = new Map<
      string,
      {
        productId: number;
        productName: string;
        sku: string;
        rack: string;
        size: string;
        color: string;
        qtySold: number;
        revenue: number;
      }
    >();

    for (const b of bills) {
      grossSale += b.subTotal;
      totalDiscount += b.discount;
      totalSale += b.grandTotal;
      creditSale += b.creditAmount;
      if (b.paymentMethod === 'bank') {
        bankSale += b.paidAmount;
      } else {
        cashSale += b.paidAmount;
      }

      for (const item of b.items) {
        totalItemsSold += item.qty;
        if (item.priceTier === 'wholesale') wholesaleSale += item.lineTotal;
        else retailSale += item.lineTotal;

        const key = `${item.productId}-${item.sku}`;
        const prev = productStatsMap.get(key);
        if (prev) {
          prev.qtySold += item.qty;
          prev.revenue += item.lineTotal;
        } else {
          productStatsMap.set(key, {
            productId: item.productId,
            productName: item.productName,
            sku: item.sku,
            rack: item.rack ?? '',
            size: item.size,
            color: item.color,
            qtySold: item.qty,
            revenue: item.lineTotal,
          });
        }
      }
    }

    const invRow = (await db
      .prepare('SELECT COALESCE(SUM(stock * cost_price), 0) as invCost, COALESCE(SUM(stock * retail_price), 0) as invRetail FROM products')
      .first<{ invCost: number; invRetail: number }>()) || { invCost: 0, invRetail: 0 };

    const monthlyRes =
      salespersonId !== null
        ? await db
            .prepare(
              `SELECT CAST(strftime('%m', created_at) AS INTEGER) as m,
                      COALESCE(SUM(grand_total), 0) as total,
                      COUNT(*) as cnt
               FROM bills
               WHERE status = 'completed' AND strftime('%Y', created_at) = ? AND created_by_id = ?
               GROUP BY m`
            )
            .bind(String(year), salespersonId)
            .all<{ m: number; total: number; cnt: number }>()
        : await db
            .prepare(
              `SELECT CAST(strftime('%m', created_at) AS INTEGER) as m,
                      COALESCE(SUM(grand_total), 0) as total,
                      COUNT(*) as cnt
               FROM bills
               WHERE status = 'completed' AND strftime('%Y', created_at) = ?
               GROUP BY m`
            )
            .bind(String(year))
            .all<{ m: number; total: number; cnt: number }>();

    const monthLabels = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const monthLookup = new Map(monthlyRes.results.map((r) => [Number(r.m), r]));
    const monthly = monthLabels.map((label, idx) => {
      const rec = monthLookup.get(idx + 1);
      return {
        monthIndex: idx + 1,
        label,
        totalSale: rec ? Number(rec.total) : 0,
        billsCount: rec ? Number(rec.cnt) : 0,
      };
    });

    const returnsAgg =
      (salespersonId !== null
        ? await db
            .prepare(
              `SELECT COUNT(*) as cnt, COALESCE(SUM(r.refund_amount), 0) as total
               FROM returns r
               JOIN bills b ON b.id = r.bill_id
               WHERE date(r.created_at) >= date(?) AND date(r.created_at) <= date(?) AND b.created_by_id = ?`
            )
            .bind(from, to, salespersonId)
            .first<{ cnt: number; total: number }>()
        : await db
            .prepare(
              `SELECT COUNT(*) as cnt, COALESCE(SUM(refund_amount), 0) as total
               FROM returns
               WHERE date(created_at) >= date(?) AND date(created_at) <= date(?)`
            )
            .bind(from, to)
            .first<{ cnt: number; total: number }>()) || { cnt: 0, total: 0 };

    const returnsCount = Number(returnsAgg.cnt || 0);
    const totalReturns = Number(Number(returnsAgg.total || 0).toFixed(2));
    const netSaleAfterReturns = Number(Math.max(0, totalSale - totalReturns).toFixed(2));

    const tierAccum = {
      retail: { grossRevenue: 0, returnsRefund: 0, costValue: 0, unitsSold: 0 },
      wholesale: { grossRevenue: 0, returnsRefund: 0, costValue: 0, unitsSold: 0 },
    };

    const soldCostRes =
      salespersonId !== null
        ? await db
            .prepare(
              `SELECT
                 bi.price_tier,
                 bi.qty,
                 bi.line_total,
                 CASE WHEN bi.cost_price > 0 THEN bi.cost_price ELSE COALESCE(p.cost_price, 0) END AS resolved_cost_price,
                 b.sub_total,
                 b.discount
               FROM bill_items bi
               JOIN bills b ON b.id = bi.bill_id
               LEFT JOIN products p ON p.id = bi.product_id
               WHERE b.status = 'completed'
                 AND date(b.created_at) >= date(?)
                 AND date(b.created_at) <= date(?)
                 AND b.created_by_id = ?`
            )
            .bind(from, to, salespersonId)
            .all<{
              price_tier: string;
              qty: number;
              line_total: number;
              resolved_cost_price: number;
              sub_total: number;
              discount: number;
            }>()
        : await db
            .prepare(
              `SELECT
                 bi.price_tier,
                 bi.qty,
                 bi.line_total,
                 CASE WHEN bi.cost_price > 0 THEN bi.cost_price ELSE COALESCE(p.cost_price, 0) END AS resolved_cost_price,
                 b.sub_total,
                 b.discount
               FROM bill_items bi
               JOIN bills b ON b.id = bi.bill_id
               LEFT JOIN products p ON p.id = bi.product_id
               WHERE b.status = 'completed'
                 AND date(b.created_at) >= date(?)
                 AND date(b.created_at) <= date(?)`
            )
            .bind(from, to)
            .all<{
              price_tier: string;
              qty: number;
              line_total: number;
              resolved_cost_price: number;
              sub_total: number;
              discount: number;
            }>();

    for (const row of soldCostRes.results) {
      const tier: PriceTier = row.price_tier === 'wholesale' ? 'wholesale' : 'retail';
      const rowSubTotal = Number(row.sub_total || 0);
      const rowDiscount = Number(row.discount || 0);
      const discountRatio = rowSubTotal > 0 ? Math.min(1, Math.max(0, rowDiscount / rowSubTotal)) : 0;
      const effectiveLineRevenue = Number(row.line_total || 0) * (1 - discountRatio);
      const qty = Number(row.qty || 0);
      const itemCostTotal = Number(row.resolved_cost_price || 0) * qty;

      tierAccum[tier].grossRevenue += effectiveLineRevenue;
      tierAccum[tier].costValue += itemCostTotal;
      tierAccum[tier].unitsSold += qty;
    }

    const returnCostRes =
      salespersonId !== null
        ? await db
            .prepare(
              `SELECT
                 COALESCE(NULLIF(ri.price_tier, ''), bi.price_tier, 'retail') AS resolved_tier,
                 ri.qty,
                 ri.line_total,
                 CASE
                   WHEN ri.cost_price > 0 THEN ri.cost_price
                   WHEN COALESCE(bi.cost_price, 0) > 0 THEN bi.cost_price
                   ELSE COALESCE(p.cost_price, 0)
                 END AS resolved_cost_price,
                 r.restock_items
               FROM return_items ri
               JOIN returns r ON r.id = ri.return_id
               JOIN bills b ON b.id = r.bill_id
               LEFT JOIN bill_items bi ON bi.id = ri.bill_item_id
               LEFT JOIN products p ON p.id = COALESCE(ri.product_id, bi.product_id)
               WHERE date(r.created_at) >= date(?)
                 AND date(r.created_at) <= date(?)
                 AND b.created_by_id = ?`
            )
            .bind(from, to, salespersonId)
            .all<{
              resolved_tier: string;
              qty: number;
              line_total: number;
              resolved_cost_price: number;
              restock_items: number;
            }>()
        : await db
            .prepare(
              `SELECT
                 COALESCE(NULLIF(ri.price_tier, ''), bi.price_tier, 'retail') AS resolved_tier,
                 ri.qty,
                 ri.line_total,
                 CASE
                   WHEN ri.cost_price > 0 THEN ri.cost_price
                   WHEN COALESCE(bi.cost_price, 0) > 0 THEN bi.cost_price
                   ELSE COALESCE(p.cost_price, 0)
                 END AS resolved_cost_price,
                 r.restock_items
               FROM return_items ri
               JOIN returns r ON r.id = ri.return_id
               LEFT JOIN bill_items bi ON bi.id = ri.bill_item_id
               LEFT JOIN products p ON p.id = COALESCE(ri.product_id, bi.product_id)
               WHERE date(r.created_at) >= date(?)
                 AND date(r.created_at) <= date(?)`
            )
            .bind(from, to)
            .all<{
              resolved_tier: string;
              qty: number;
              line_total: number;
              resolved_cost_price: number;
              restock_items: number;
            }>();

    for (const row of returnCostRes.results) {
      const tier: PriceTier = row.resolved_tier === 'wholesale' ? 'wholesale' : 'retail';
      const qty = Number(row.qty || 0);
      const refund = Number(row.line_total || 0);
      const restocked = Number(row.restock_items) === 1;
      const itemCostTotal = Number(row.resolved_cost_price || 0) * qty;

      tierAccum[tier].returnsRefund += refund;
      tierAccum[tier].unitsSold = Math.max(0, tierAccum[tier].unitsSold - qty);
      if (restocked) tierAccum[tier].costValue -= itemCostTotal;
    }

    const finalizeBucket = (acc: {
      grossRevenue: number;
      returnsRefund: number;
      costValue: number;
      unitsSold: number;
    }): ProfitLossBucket => {
      const grossRevenue = Number(acc.grossRevenue.toFixed(2));
      const returnsRefund = Number(acc.returnsRefund.toFixed(2));
      const netRevenue = Number((acc.grossRevenue - acc.returnsRefund).toFixed(2));
      const costValue = Number(acc.costValue.toFixed(2));
      const profitOrLoss = Number((netRevenue - costValue).toFixed(2));
      const marginPercent = netRevenue > 0 ? Number(((profitOrLoss / netRevenue) * 100).toFixed(1)) : 0;
      return {
        grossRevenue,
        returnsRefund,
        netRevenue,
        costValue,
        profitOrLoss,
        marginPercent,
        unitsSold: acc.unitsSold,
      };
    };

    const retailPL = finalizeBucket(tierAccum.retail);
    const wholesalePL = finalizeBucket(tierAccum.wholesale);
    const totalPL = finalizeBucket({
      grossRevenue: tierAccum.retail.grossRevenue + tierAccum.wholesale.grossRevenue,
      returnsRefund: tierAccum.retail.returnsRefund + tierAccum.wholesale.returnsRefund,
      costValue: tierAccum.retail.costValue + tierAccum.wholesale.costValue,
      unitsSold: tierAccum.retail.unitsSold + tierAccum.wholesale.unitsSold,
    });

    const topProducts = Array.from(productStatsMap.values())
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, 15);

    const report: AnalyticsReport = {
      from,
      to,
      year,
      salespersonId,
      salespersonName,
      salespeople,
      summary: {
        billsCount: bills.length,
        grossSale: Number(grossSale.toFixed(2)),
        totalDiscount: Number(totalDiscount.toFixed(2)),
        totalSale: Number(totalSale.toFixed(2)),
        returnsCount,
        totalReturns,
        netSaleAfterReturns,
        inventoryValue: Number((Number(invRow.invCost) > 0 ? Number(invRow.invCost) : Number(invRow.invRetail)).toFixed(2)),
        bankSale: Number(bankSale.toFixed(2)),
        cashSale: Number(cashSale.toFixed(2)),
        creditSale: Number(creditSale.toFixed(2)),
        retailSale: Number(retailSale.toFixed(2)),
        wholesaleSale: Number(wholesaleSale.toFixed(2)),
        totalItemsSold,
      },
      profitLoss: {
        retail: retailPL,
        wholesale: wholesalePL,
        total: totalPL,
      },
      monthly,
      bills,
      topProducts,
    };

    return respond(report);
  }

  // ==========================================================================
  // PRINT QUEUE ROUTES
  // ==========================================================================
  if (path === '/api/print-jobs' && method === 'GET') {
    const rows = await db.prepare('SELECT * FROM print_jobs ORDER BY id DESC LIMIT 60').all();
    return respond({ jobs: rows.results.map(mapPrintJob) });
  }

  if (path === '/api/print-jobs' && method === 'POST') {
    const body = await readBody(request);
    const settings = await getSettingsRow(db);
    const paperWidth: PaperWidth =
      body.paperWidth === '58mm' || body.paperWidth === '80mm'
        ? body.paperWidth
        : settings.defaultPaperWidth;

    let billId: number | null = null;
    let billNumber = 'TEST-PRINT';
    let payload: ReceiptPayload;

    if (body.testPrint) {
      payload = {
        storeName: settings.storeName,
        tagline: settings.tagline,
        address: settings.address,
        phone: settings.phone,
        currencySymbol: settings.currencySymbol,
        receiptFooter: settings.receiptFooter,
        billNumber: `TEST-${Date.now().toString().slice(-4)}`,
        createdAt: new Date().toISOString(),
        customerName: 'Counter Test Print',
        cashierName: authUser.displayName,
        paymentMethod: 'cash',
        subTotal: 1850,
        discount: 0,
        labour: 0,
        tax: 0,
        grandTotal: 1850,
        paidAmount: 1850,
        creditAmount: 0,
        items: [
          {
            name: 'Velvet Lace Balconette Bra',
            sku: 'VLV-BR101',
            size: '34C',
            color: 'Burgundy',
            rack: '',
            priceTier: 'retail',
            unitPrice: 1850,
            qty: 1,
            lineTotal: 1850,
          },
        ],
      };
      billNumber = payload.billNumber;
    } else {
      const requestedBillId = Number(body.billId);
      const bill = await loadBillWithItems(db, requestedBillId);
      if (!bill) return respond({ error: 'Bill not found for printing.' }, 404);
      billId = bill.id;
      billNumber = bill.billNumber;
      payload = buildReceiptPayload(bill, settings);
    }

    const info = await db
      .prepare(
        `INSERT INTO print_jobs (bill_id, bill_number, paper_width, status, payload_json, requested_by)
         VALUES (?, ?, ?, 'pending', ?, ?)`
      )
      .bind(billId, billNumber, paperWidth, JSON.stringify(payload), authUser.displayName)
      .run();
    const row = await db.prepare('SELECT * FROM print_jobs WHERE id = ?').bind(info.meta.last_row_id).first();
    return respond({ job: row ? mapPrintJob(row) : null }, 201);
  }

  const printJobIdMatch = path.match(/^\/api\/print-jobs\/(\d+)$/);
  if (printJobIdMatch && method === 'PATCH') {
    const id = Number(printJobIdMatch[1]);
    const body = await readBody(request);
    const statusInput = cleanStr(body.status, 20);
    const errorMessage = body.errorMessage ? cleanStr(body.errorMessage, 240) : null;
    if (!['pending', 'printing', 'printed', 'failed'].includes(statusInput)) {
      return respond({ error: 'Invalid print job update.' }, 400);
    }
    const existing = await db
      .prepare('SELECT id, bill_id, status, payload_json FROM print_jobs WHERE id = ?')
      .bind(id)
      .first<{ id: number; bill_id: number | null; status: string; payload_json: string }>();
    if (!existing) return respond({ error: 'Print job not found.' }, 404);

    const printedAt = statusInput === 'printed' ? new Date().toISOString() : null;
    await db
      .prepare('UPDATE print_jobs SET status = ?, error_message = ?, printed_at = COALESCE(?, printed_at) WHERE id = ?')
      .bind(statusInput, errorMessage, printedAt, id)
      .run();

    if (statusInput === 'printed' && existing.status !== 'printed' && existing.bill_id) {
      let isReturnSlip = false;
      try {
        const parsed = JSON.parse(String(existing.payload_json || '{}')) as { isReturnSlip?: boolean };
        isReturnSlip = Boolean(parsed.isReturnSlip);
      } catch {
        // default false
      }
      if (!isReturnSlip) {
        await ensureBillPrintCountColumn(db);
        await db.prepare('UPDATE bills SET print_count = print_count + 1 WHERE id = ?').bind(existing.bill_id).run();
      }
    }

    const row = await db.prepare('SELECT * FROM print_jobs WHERE id = ?').bind(id).first();
    return respond({ job: row ? mapPrintJob(row) : null });
  }

  // ==========================================================================
  // SETTINGS, BARCODE SCANNER TOGGLE & PRINT BRIDGE SCRIPT
  // ==========================================================================
  if (path === '/api/settings' && method === 'GET') {
    return respond({ settings: await getSettingsRow(db) });
  }

  if (path === '/api/settings' && method === 'PUT') {
    if (!hasPermission(authUser, 'printer')) {
      return respond({ error: 'You do not have permission for this action.' }, 403);
    }
    const current = await getSettingsRow(db);
    const body = await readBody(request);
    const storeName = cleanStr(body.storeName, 80) || current.storeName;
    const tagline = cleanStr(body.tagline, 120);
    const address = cleanStr(body.address, 200);
    const phone = cleanStr(body.phone, 50);
    const currencySymbol = cleanStr(body.currencySymbol, 12) || 'Rs.';
    const defaultPaperWidth: PaperWidth = body.defaultPaperWidth === '58mm' ? '58mm' : '80mm';
    const receiptFooter = cleanStr(body.receiptFooter, 220);
    const printerName = cleanStr(body.printerName, 80) || 'Counter Thermal 80mm';
    const barcodeScannerEnabled =
      authUser.role === 'admin' && typeof body.barcodeScannerEnabled === 'boolean'
        ? body.barcodeScannerEnabled
        : current.barcodeScannerEnabled;

    await db
      .prepare(
        `UPDATE settings
         SET store_name = ?, tagline = ?, address = ?, phone = ?,
             currency_symbol = ?, default_paper_width = ?, receipt_footer = ?,
             printer_name = ?, barcode_scanner_enabled = ?
         WHERE id = 1`
      )
      .bind(
        storeName,
        tagline,
        address,
        phone,
        currencySymbol,
        defaultPaperWidth,
        receiptFooter,
        printerName,
        barcodeScannerEnabled ? 1 : 0
      )
      .run();

    await recordAuditLog(db, {
      action: 'settings_updated',
      entityType: 'settings',
      entityId: 1,
      entityLabel: storeName,
      details: `Updated store branding, contact info, or printer defaults (${defaultPaperWidth}, barcode scanner: ${barcodeScannerEnabled ? 'ON' : 'OFF'}).`,
      actor: authUser,
    });

    return respond({ settings: await getSettingsRow(db) });
  }

  if (path === '/api/settings/barcode-scanner' && method === 'PATCH') {
    if (authUser.role !== 'admin') {
      return respond({ error: 'Only the Owner / Admin can change this setting.' }, 403);
    }
    const body = await readBody(request);
    if (typeof body.enabled !== 'boolean') {
      return respond({ error: 'Field "enabled" (boolean) is required.' }, 400);
    }
    await getSettingsRow(db);
    await db
      .prepare('UPDATE settings SET barcode_scanner_enabled = ? WHERE id = 1')
      .bind(body.enabled ? 1 : 0)
      .run();

    await recordAuditLog(db, {
      action: 'settings_updated',
      entityType: 'settings',
      entityId: 1,
      entityLabel: 'Barcode Scanner',
      details: `Owner switched Barcode Scanner ${body.enabled ? 'ON' : 'OFF'} for New Bill checkout.`,
      actor: authUser,
    });

    return respond({ settings: await getSettingsRow(db) });
  }

  if (path === '/api/settings/rotate-bridge-token' && method === 'POST') {
    if (!hasPermission(authUser, 'printer')) {
      return respond({ error: 'You do not have permission for this action.' }, 403);
    }
    await getSettingsRow(db);
    const { rawToken, tokenHash } = await generateBridgeToken();
    await db.prepare('UPDATE settings SET bridge_token_hash = ? WHERE id = 1').bind(tokenHash).run();
    await recordAuditLog(db, {
      action: 'settings_updated',
      entityType: 'settings',
      entityId: 1,
      entityLabel: 'Print Bridge Token',
      details: 'Generated a new Local Print Bridge authentication token.',
      actor: authUser,
    });
    return respond({ bridgeToken: rawToken, settings: await getSettingsRow(db) });
  }

  // ==========================================================================
  // ADMIN AUDIT LOG ROUTE
  // ==========================================================================
  if (path === '/api/audit-logs' && method === 'GET') {
    if (!hasPermission(authUser, 'audit-log')) {
      return respond({ error: 'You do not have permission for this action.' }, 403);
    }
    const action = cleanStr(url.searchParams.get('action'), 40);
    const username = cleanStr(url.searchParams.get('username'), 60).toLowerCase();
    const search = cleanStr(url.searchParams.get('search'), 100);
    const from = cleanStr(url.searchParams.get('from'), 20);
    const to = cleanStr(url.searchParams.get('to'), 20);
    const page = Math.max(1, Math.floor(cleanNum(url.searchParams.get('page'), 1)));
    const pageSize = Math.min(100, Math.max(5, Math.floor(cleanNum(url.searchParams.get('pageSize'), 20))));
    const offset = (page - 1) * pageSize;

    const clauses: string[] = [];
    const params: unknown[] = [];

    if (action && action !== 'all') {
      if (action === 'staff') {
        clauses.push("action IN ('staff_created', 'staff_updated', 'staff_resigned', 'staff_deleted', 'salary_released')");
      } else {
        clauses.push('action = ?');
        params.push(action);
      }
    }
    if (username && username !== 'all') {
      clauses.push('LOWER(actor_username) = ?');
      params.push(username);
    }
    if (search) {
      const like = `%${search}%`;
      clauses.push('(entity_label LIKE ? OR details LIKE ? OR actor_username LIKE ? OR actor_name LIKE ? OR action LIKE ?)');
      params.push(like, like, like, like, like);
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(from)) {
      clauses.push('date(created_at) >= date(?)');
      params.push(from);
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(to)) {
      clauses.push('date(created_at) <= date(?)');
      params.push(to);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const countRow = await db
      .prepare(`SELECT COUNT(*) as total FROM audit_logs ${where}`)
      .bind(...params)
      .first<{ total: number }>();
    const rows = await db
      .prepare(`SELECT * FROM audit_logs ${where} ORDER BY id DESC LIMIT ? OFFSET ?`)
      .bind(...params, pageSize, offset)
      .all();
    const actorRows = await db
      .prepare('SELECT DISTINCT actor_username, actor_name FROM audit_logs ORDER BY actor_username ASC')
      .all<{ actor_username: string; actor_name: string }>();

    return respond({
      logs: rows.results.map(mapAuditLog),
      total: Number(countRow?.total ?? 0),
      page,
      pageSize,
      actors: actorRows.results.map((a) => ({ username: a.actor_username, displayName: a.actor_name })),
    });
  }

  if (path === '/api/bridge-script' && method === 'GET') {
    if (!hasPermission(authUser, 'printer')) {
      return respond({ error: 'You do not have permission for this action.' }, 403);
    }
    const rawUrl =
      env.APP_URL && env.APP_URL !== 'MY_APP_URL' ? env.APP_URL : url.origin;
    let safeServerUrl = url.origin;
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        safeServerUrl = parsed.origin;
      }
    } catch {
      safeServerUrl = url.origin;
    }
    const script = generateBridgeScript(safeServerUrl, 'PASTE_YOUR_BRIDGE_TOKEN_HERE');
    return new Response(script, {
      status: 200,
      headers: {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Content-Disposition': 'attachment; filename="velvora-print-bridge.mjs"',
        ...corsHeaders,
      },
    });
  }

  return respond({ error: 'API route not found.' }, 404);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const corsHeaders = getCorsHeaders(request, env);

    if (url.pathname.startsWith('/api/')) {
      try {
        return await handleApi(request, env, corsHeaders);
      } catch (err) {
        console.error('VelVora Worker API error:', err);
        return json({ error: 'Internal server error.' }, 500, corsHeaders);
      }
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response('VelVora POS Worker is running.', { status: 200 });
  },
};
