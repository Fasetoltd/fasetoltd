import 'dotenv/config';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { getOrCreateServerSessionSecret, openDatabase } from './server/db.ts';
import {
  configureFallbackSessionSecret,
  generateBridgeToken,
  hashBridgeToken,
  hashPassword,
  safeEqualString,
  signSessionToken,
  verifyPassword,
  verifySessionToken,
} from './server/security.ts';
import { generateBridgeScript } from './server/bridgeTemplate.ts';
import {
  ALL_PAGE_PERMISSIONS,
  SALESPERSON_DEFAULT_PERMISSIONS,
  canViewWholesalePrice,
  getAccountTier,
} from './src/types/pos.ts';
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
} from './src/types/pos.ts';

const db = openDatabase();
configureFallbackSessionSecret(getOrCreateServerSessionSecret(db));
const app = express();
const PORT = Number(process.env.PORT || '3000');

app.set('trust proxy', true);
app.use(express.json({ limit: '1mb' }));

// Optional explicit allowlist CORS for Cloudflare Pages split deployments
const allowedOrigins = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

app.use((req: Request, res: Response, next: NextFunction) => {
  const origin = req.headers.origin;
  if (origin && allowedOrigins.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Bridge-Token');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
  }
  next();
});

// ---- SSE Print Queue Subscribers ----
const sseClients = new Set<Response>();

function broadcastPrintJob(eventName: string, job: PrintJob): void {
  const data = `event: ${eventName}\ndata: ${JSON.stringify(job)}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(data);
    } catch {
      sseClients.delete(client);
    }
  }
}

const VALID_PERMISSION_SET = new Set<string>(ALL_PAGE_PERMISSIONS);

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
  if (role === 'admin') {
    return [...ALL_PAGE_PERMISSIONS];
  }
  const str = String(rawJson ?? '').trim();
  if (!str) {
    return [...SALESPERSON_DEFAULT_PERMISSIONS];
  }
  try {
    const parsed = JSON.parse(str);
    if (Array.isArray(parsed)) {
      return sanitizePermissions(parsed);
    }
  } catch {
    // Fallback to salesperson defaults if malformed
  }
  return [...SALESPERSON_DEFAULT_PERMISSIONS];
}

// ---- Audit Log Helpers ----
function recordAuditLog(params: {
  action: AuditLogAction;
  entityType: string;
  entityId?: string | number | null;
  entityLabel: string;
  details: string;
  actor: AuthUser;
}): void {
  db.prepare(
    `INSERT INTO audit_logs (
      action, entity_type, entity_id, entity_label, details,
      actor_id, actor_username, actor_name, actor_role
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    params.action,
    params.entityType,
    params.entityId != null ? String(params.entityId) : '',
    cleanStr(params.entityLabel, 160),
    cleanStr(params.details, 500),
    params.actor.id,
    params.actor.username,
    params.actor.displayName,
    params.actor.roleLabel || params.actor.role
  );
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

const USER_SELECT_COLS =
  'id, username, display_name, role, role_label, permissions_json, active, base_salary, commission_rate, employment_status, resigned_at, created_at';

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

function generateSalarySlipNumber(): string {
  const now = new Date();
  const yy = String(now.getFullYear()).slice(-2);
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const prefix = `SAL-${yy}${mm}${dd}`;
  const countRow = db
    .prepare('SELECT COUNT(*) as c FROM salary_records WHERE slip_number LIKE ?')
    .get(`${prefix}-%`) as { c: number };
  let seqNum = Number(countRow?.c ?? 0) + 1;
  while (true) {
    const candidate = `${prefix}-${String(seqNum).padStart(3, '0')}`;
    const exists = db.prepare('SELECT id FROM salary_records WHERE slip_number = ?').get(candidate);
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

function computeEmployeePeriodSales(
  userId: number,
  from: string,
  to: string
): { billsCount: number; grossSales: number; returnsAmount: number; netSales: number } {
  const salesRow = db
    .prepare(
      `SELECT COUNT(*) as bills_count, COALESCE(SUM(grand_total), 0) as gross_sales
       FROM bills
       WHERE created_by_id = ? AND status = 'completed'
         AND date(created_at) >= date(?) AND date(created_at) <= date(?)`
    )
    .get(userId, from, to) as { bills_count: number; gross_sales: number } | undefined;

  const returnRow = db
    .prepare(
      `SELECT COALESCE(SUM(r.refund_amount), 0) as returns_amount
       FROM returns r
       JOIN bills b ON b.id = r.bill_id
       WHERE b.created_by_id = ?
         AND date(r.created_at) >= date(?) AND date(r.created_at) <= date(?)`
    )
    .get(userId, from, to) as { returns_amount: number } | undefined;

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
    rack: String(row.rack),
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
    rack: String(row.rack),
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

function getSettingsRow(): StoreSettings {
  const row = db.prepare('SELECT * FROM settings WHERE id = 1').get() as Record<string, unknown>;
  return mapSettings(row);
}

function loadBillWithItems(billId: number): Bill | null {
  const row = db.prepare('SELECT * FROM bills WHERE id = ?').get(billId) as Record<string, unknown> | undefined;
  if (!row) return null;
  const itemRows = db
    .prepare('SELECT * FROM bill_items WHERE bill_id = ? ORDER BY id ASC')
    .all(billId) as Record<string, unknown>[];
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
      rack: item.rack,
      priceTier: item.priceTier,
      unitPrice: item.unitPrice,
      qty: item.qty,
      lineTotal: item.lineTotal,
    })),
  };
}

function generateBillNumber(): string {
  const now = new Date();
  const y = now.getFullYear().toString().slice(-2);
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const prefix = `VLV-${y}${m}${d}`;
  const countRow = db
    .prepare('SELECT COUNT(*) as c FROM bills WHERE bill_number LIKE ?')
    .get(`${prefix}-%`) as { c: number };
  const seq = String(countRow.c + 1).padStart(3, '0');
  return `${prefix}-${seq}`;
}

function getEnvAdminPasscode(): string {
  return (process.env.ADMIN_PASSCODE || '').trim();
}

function getSetupPin(): string {
  return (process.env.ECORZO_SETUP_PIN || '').trim() || '2222';
}

function hasAnyAdmin(): boolean {
  const row = db
    .prepare("SELECT COUNT(*) as c FROM users WHERE role = 'admin' AND active = 1")
    .get() as { c: number };
  return row.c > 0;
}

// ---- Auth Middleware ----
interface AuthedRequest extends Request {
  authUser?: AuthUser;
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    return header.slice(7).trim();
  }
  return null;
}

function resolveUserFromToken(token: string | null): AuthUser | null {
  if (!token) return null;
  const payload = verifySessionToken(token);
  if (!payload) return null;
  const row = db
    .prepare(`SELECT ${USER_SELECT_COLS} FROM users WHERE id = ?`)
    .get(payload.uid) as Record<string, unknown> | undefined;
  if (!row || Number(row.active) !== 1 || String(row.employment_status ?? 'active') === 'resigned') return null;
  return mapUser(row);
}

function hasPermission(user: AuthUser | undefined, perm: PagePermission): boolean {
  if (!user) return false;
  if (user.role === 'admin') return true;
  return user.permissions.includes(perm);
}

function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const user = resolveUserFromToken(extractBearerToken(req));
  if (!user) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  req.authUser = user;
  next();
}

function requirePermission(perm: PagePermission) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    if (!hasPermission(req.authUser, perm)) {
      res.status(403).json({ error: 'You do not have permission for this action.' });
      return;
    }
    next();
  };
}

function requireOwnerAdmin(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (!req.authUser || req.authUser.role !== 'admin') {
    res.status(403).json({ error: 'Only the Owner / Admin can change this setting.' });
    return;
  }
  next();
}

function requireAnyPermission(perms: PagePermission[]) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    if (!req.authUser || !perms.some((p) => hasPermission(req.authUser, p))) {
      res.status(403).json({ error: 'You do not have permission for this action.' });
      return;
    }
    next();
  };
}

function requireBridgeToken(req: Request, res: Response, next: NextFunction): void {
  const raw = String(req.headers['x-bridge-token'] || '').trim();
  if (!raw) {
    res.status(401).json({ error: 'Missing X-Bridge-Token' });
    return;
  }
  const settingsRow = db.prepare('SELECT bridge_token_hash FROM settings WHERE id = 1').get() as
    | { bridge_token_hash: string | null }
    | undefined;
  if (!settingsRow?.bridge_token_hash) {
    res.status(401).json({ error: 'Bridge token not configured' });
    return;
  }
  const incomingHash = hashBridgeToken(raw);
  if (!safeEqualString(incomingHash, settingsRow.bridge_token_hash)) {
    res.status(401).json({ error: 'Invalid bridge token' });
    return;
  }
  next();
}

function cleanStr(val: unknown, maxLen: number): string {
  return String(val ?? '').trim().slice(0, maxLen);
}

function cleanNum(val: unknown, min = 0): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, n);
}

// ============================================================================
// AUTH ROUTES
// ============================================================================

app.get('/api/auth/status', (_req: Request, res: Response) => {
  const settings = getSettingsRow();
  const envPasscodeSet = getEnvAdminPasscode().length > 0;
  const needsSetup = !envPasscodeSet && !hasAnyAdmin();
  res.json({
    needsSetup,
    envPasscodeActive: envPasscodeSet,
    store: {
      storeName: settings.storeName,
      tagline: settings.tagline,
      address: settings.address,
      phone: settings.phone,
    },
  });
});

app.post('/api/auth/verify-setup-pin', (req: Request, res: Response) => {
  if (getEnvAdminPasscode().length > 0 || hasAnyAdmin()) {
    res.status(409).json({ error: 'Admin account is already configured. Please sign in.' });
    return;
  }

  const pin = cleanStr(req.body?.pin, 32);
  if (!pin) {
    res.status(400).json({ error: 'Please enter the activation PIN provided by Ecorzo LLC.' });
    return;
  }

  if (!safeEqualString(pin, getSetupPin())) {
    res.status(403).json({ error: 'Invalid activation PIN. Please contact Ecorzo LLC for the correct PIN.' });
    return;
  }

  res.json({ verified: true });
});

app.post('/api/auth/setup', (req: Request, res: Response) => {
  if (getEnvAdminPasscode().length > 0 || hasAnyAdmin()) {
    res.status(409).json({ error: 'Admin account is already configured. Please sign in.' });
    return;
  }

  const setupPin = cleanStr(req.body?.setupPin, 32);
  if (!setupPin || !safeEqualString(setupPin, getSetupPin())) {
    res.status(403).json({ error: 'Valid Ecorzo LLC activation PIN is required before creating the Owner POS account.' });
    return;
  }

  const username = cleanStr(req.body?.username, 40).toLowerCase();
  const displayName = cleanStr(req.body?.displayName, 80) || 'VelVora Owner';
  const password = String(req.body?.password ?? '');

  if (!/^[a-z0-9._-]{3,40}$/.test(username)) {
    res.status(400).json({ error: 'Username must be 3-40 lowercase letters, numbers, dots, or hyphens.' });
    return;
  }
  if (password.length < 6 || password.length > 128) {
    res.status(400).json({ error: 'Password must be at least 6 characters.' });
    return;
  }

  const passwordHash = hashPassword(password);

  try {
    const info = db
      .prepare(
        `INSERT INTO users (username, display_name, password_hash, role, role_label, permissions_json, active)
         VALUES (?, ?, ?, 'admin', 'Admin', ?, 1)`
      )
      .run(username, displayName, passwordHash, JSON.stringify(ALL_PAGE_PERMISSIONS));

    const row = db
      .prepare(`SELECT ${USER_SELECT_COLS} FROM users WHERE id = ?`)
      .get(info.lastInsertRowid) as Record<string, unknown>;
    const user = mapUser(row);
    const token = signSessionToken({ uid: user.id, username: user.username, role: user.role });

    res.status(201).json({ token, user });
  } catch {
    res.status(409).json({ error: 'Could not claim admin account.' });
  }
});

app.post('/api/auth/login', (req: Request, res: Response) => {
  const username = cleanStr(req.body?.username, 60).toLowerCase();
  const password = String(req.body?.password ?? '');

  if (!username || !password) {
    res.status(400).json({ error: 'Username and password are required.' });
    return;
  }

  const envPasscode = getEnvAdminPasscode();

  // If ADMIN_PASSCODE is configured, it always overrides for the 'admin' account
  if (envPasscode.length > 0 && username === 'admin') {
    if (!safeEqualString(password, envPasscode)) {
      res.status(401).json({ error: 'Invalid username or password.' });
      return;
    }
    let adminRow = db
      .prepare(`SELECT ${USER_SELECT_COLS} FROM users WHERE username = 'admin'`)
      .get() as Record<string, unknown> | undefined;

    if (!adminRow) {
      const info = db
        .prepare(
          `INSERT INTO users (username, display_name, password_hash, role, role_label, permissions_json, active)
           VALUES ('admin', 'VelVora Admin', ?, 'admin', 'Admin', ?, 1)`
        )
        .run(hashPassword(envPasscode), JSON.stringify(ALL_PAGE_PERMISSIONS));
      adminRow = db
        .prepare(`SELECT ${USER_SELECT_COLS} FROM users WHERE id = ?`)
        .get(info.lastInsertRowid) as Record<string, unknown>;
    }
    const user = mapUser(adminRow);
    const token = signSessionToken({ uid: user.id, username: user.username, role: user.role });
    res.json({ token, user });
    return;
  }

  const row = db
    .prepare(`SELECT ${USER_SELECT_COLS}, password_hash FROM users WHERE username = ?`)
    .get(username) as Record<string, unknown> | undefined;

  if (
    !row ||
    Number(row.active) !== 1 ||
    String(row.employment_status ?? 'active') === 'resigned' ||
    !verifyPassword(password, String(row.password_hash))
  ) {
    res.status(401).json({ error: 'Invalid username or password.' });
    return;
  }

  const user = mapUser(row);
  const token = signSessionToken({ uid: user.id, username: user.username, role: user.role });
  res.json({ token, user });
});

app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res: Response) => {
  res.json({ user: req.authUser });
});

app.get('/api/auth/switch-accounts', requireAuth, (_req: AuthedRequest, res: Response) => {
  const rows = db
    .prepare(
      "SELECT id, username, display_name, role, role_label FROM users WHERE active = 1 AND employment_status != 'resigned' ORDER BY id ASC"
    )
    .all() as Record<string, unknown>[];

  const tierRank: Record<'owner' | 'manager' | 'staff', number> = {
    owner: 0,
    manager: 1,
    staff: 2,
  };

  const accounts: SwitchableAccount[] = rows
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

  res.json({ accounts });
});

app.post('/api/auth/switch', requireAuth, (req: AuthedRequest, res: Response) => {
  const username = cleanStr(req.body?.username, 60).toLowerCase();
  const password = String(req.body?.password ?? '');

  if (!username || !password) {
    res.status(400).json({ error: 'Account username and password are required.' });
    return;
  }

  const envPasscode = getEnvAdminPasscode();
  if (envPasscode.length > 0 && username === 'admin') {
    if (!safeEqualString(password, envPasscode)) {
      res.status(403).json({ error: 'Incorrect password for selected account.' });
      return;
    }
    const adminRow = db
      .prepare(`SELECT ${USER_SELECT_COLS} FROM users WHERE username = 'admin'`)
      .get() as Record<string, unknown> | undefined;
    if (!adminRow) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }
    const targetUser = mapUser(adminRow);
    const token = signSessionToken({
      uid: targetUser.id,
      username: targetUser.username,
      role: targetUser.role,
    });
    res.json({ token, user: targetUser });
    return;
  }

  const row = db
    .prepare(`SELECT ${USER_SELECT_COLS}, password_hash FROM users WHERE username = ?`)
    .get(username) as Record<string, unknown> | undefined;

  if (
    !row ||
    Number(row.active) !== 1 ||
    String(row.employment_status ?? 'active') === 'resigned' ||
    !verifyPassword(password, String(row.password_hash))
  ) {
    res.status(403).json({ error: 'Incorrect password for selected account.' });
    return;
  }

  const targetUser = mapUser(row);
  const token = signSessionToken({
    uid: targetUser.id,
    username: targetUser.username,
    role: targetUser.role,
  });
  res.json({ token, user: targetUser });
});

// ============================================================================
// STAFF / USERS ROUTES (STAFF PERMISSION OR ADMIN)
// ============================================================================

app.get('/api/users', requireAuth, requirePermission('staff'), (_req: Request, res: Response) => {
  const rows = db
    .prepare(`SELECT ${USER_SELECT_COLS} FROM users ORDER BY CASE WHEN employment_status = 'resigned' THEN 1 ELSE 0 END ASC, id ASC`)
    .all() as Record<string, unknown>[];
  res.json({ users: rows.map(mapUser) });
});

app.post('/api/users', requireAuth, requirePermission('staff'), (req: AuthedRequest, res: Response) => {
  const actor = req.authUser!;
  const username = cleanStr(req.body?.username, 40).toLowerCase();
  const displayName = cleanStr(req.body?.displayName, 80);
  const password = String(req.body?.password ?? '');
  const requestedRole: UserRole = req.body?.role === 'admin' ? 'admin' : 'salesperson';
  const requestedLabel = cleanStr(req.body?.roleLabel, 40);
  const baseSalary = roundMoney(cleanNum(req.body?.baseSalary, 0));
  const commissionRate = roundMoney(Math.min(100, cleanNum(req.body?.commissionRate, 0)));

  // Only full Admins can create Admin accounts
  if (requestedRole === 'admin' && actor.role !== 'admin') {
    res.status(403).json({ error: 'Only an Admin can create another Admin account.' });
    return;
  }

  let permissions: PagePermission[] =
    requestedRole === 'admin'
      ? [...ALL_PAGE_PERMISSIONS]
      : Array.isArray(req.body?.permissions)
        ? sanitizePermissions(req.body.permissions)
        : [...SALESPERSON_DEFAULT_PERMISSIONS];

  // Prevent non-admin staff managers from granting privileges they don't hold or admin-only permissions
  if (actor.role !== 'admin') {
    permissions = permissions.filter((p) => p !== 'staff' && p !== 'audit-log' && actor.permissions.includes(p));
  }

  const roleLabel =
    requestedRole === 'admin'
      ? 'Admin'
      : requestedLabel || 'Salesperson';

  if (!/^[a-z0-9._-]{3,40}$/.test(username)) {
    res.status(400).json({ error: 'Username must be 3-40 lowercase letters, numbers, dots, or hyphens.' });
    return;
  }
  if (!displayName) {
    res.status(400).json({ error: 'Display name is required.' });
    return;
  }
  if (password.length < 6 || password.length > 128) {
    res.status(400).json({ error: 'Password must be at least 6 characters.' });
    return;
  }
  if (requestedRole !== 'admin' && permissions.length === 0) {
    res.status(400).json({ error: 'Select at least one page permission for this staff account.' });
    return;
  }

  try {
    const info = db
      .prepare(
        `INSERT INTO users (
          username, display_name, password_hash, role, role_label, permissions_json,
          active, base_salary, commission_rate, employment_status, resigned_at
         ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, 'active', NULL)`
      )
      .run(
        username,
        displayName,
        hashPassword(password),
        requestedRole,
        roleLabel,
        JSON.stringify(permissions),
        baseSalary,
        commissionRate
      );

    const row = db
      .prepare(`SELECT ${USER_SELECT_COLS} FROM users WHERE id = ?`)
      .get(info.lastInsertRowid) as Record<string, unknown>;
    const createdUser = mapUser(row);
    recordAuditLog({
      action: 'staff_created',
      entityType: 'user',
      entityId: createdUser.id,
      entityLabel: `${createdUser.displayName} (@${createdUser.username})`,
      details: `Created ${createdUser.roleLabel} account (Salary: ${createdUser.baseSalary}, Commission: ${createdUser.commissionRate}%, ${createdUser.permissions.length} permission(s)).`,
      actor,
    });
    res.status(201).json({ user: createdUser });
  } catch {
    res.status(409).json({ error: 'Username already exists.' });
  }
});

app.patch('/api/users/:id', requireAuth, requirePermission('staff'), (req: AuthedRequest, res: Response) => {
  const actor = req.authUser!;
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid user ID.' });
    return;
  }

  const existing = db
    .prepare(`SELECT ${USER_SELECT_COLS} FROM users WHERE id = ?`)
    .get(id) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }

  if (existing.role === 'admin' && actor.role !== 'admin') {
    res.status(403).json({ error: 'Only an Admin can modify an Admin account.' });
    return;
  }

  const displayName = req.body?.displayName !== undefined ? cleanStr(req.body.displayName, 80) : String(existing.display_name);
  const role: UserRole =
    req.body?.role === 'admin' || req.body?.role === 'salesperson'
      ? req.body.role
      : (existing.role as UserRole);

  if (role === 'admin' && actor.role !== 'admin') {
    res.status(403).json({ error: 'Only an Admin can promote a user to Admin.' });
    return;
  }

  const existingEmpStatus: EmploymentStatus =
    String(existing.employment_status ?? 'active') === 'resigned' ? 'resigned' : 'active';
  let nextEmpStatus: EmploymentStatus =
    req.body?.employmentStatus === 'resigned'
      ? 'resigned'
      : req.body?.employmentStatus === 'active'
        ? 'active'
        : existingEmpStatus;

  let active = req.body?.active !== undefined ? (req.body.active ? 1 : 0) : Number(existing.active);
  if (nextEmpStatus === 'resigned') {
    if (actor.id === id) {
      res.status(400).json({ error: 'You cannot mark your own active session account as resigned.' });
      return;
    }
    active = 0;
  } else if (req.body?.employmentStatus === 'active' && req.body?.active === undefined) {
    active = 1;
  } else if (existingEmpStatus === 'resigned' && req.body?.active === true) {
    nextEmpStatus = 'active';
  }

  const resignedAt =
    nextEmpStatus === 'resigned'
      ? existingEmpStatus === 'resigned' && existing.resigned_at
        ? String(existing.resigned_at)
        : new Date().toISOString()
      : null;

  const baseSalary =
    req.body?.baseSalary !== undefined
      ? roundMoney(cleanNum(req.body.baseSalary, 0))
      : roundMoney(Number(existing.base_salary ?? 0));
  const commissionRate =
    req.body?.commissionRate !== undefined
      ? roundMoney(Math.min(100, cleanNum(req.body.commissionRate, 0)))
      : roundMoney(Number(existing.commission_rate ?? 0));

  const newPassword = req.body?.password ? String(req.body.password) : '';

  const currentPermissions = parseStoredPermissions(existing.role as UserRole, existing.permissions_json);
  let nextPermissions: PagePermission[] =
    role === 'admin'
      ? [...ALL_PAGE_PERMISSIONS]
      : Array.isArray(req.body?.permissions)
        ? sanitizePermissions(req.body.permissions)
        : currentPermissions;

  if (actor.role !== 'admin' && Array.isArray(req.body?.permissions)) {
    nextPermissions = nextPermissions.filter((p) => p !== 'staff' && p !== 'audit-log' && actor.permissions.includes(p));
  }

  if (role !== 'admin' && nextPermissions.length === 0) {
    res.status(400).json({ error: 'Select at least one page permission for this staff account.' });
    return;
  }

  const nextRoleLabel =
    role === 'admin'
      ? 'Admin'
      : req.body?.roleLabel !== undefined
        ? cleanStr(req.body.roleLabel, 40) || 'Salesperson'
        : String(existing.role_label || '').trim() || 'Salesperson';

  // VelVora Owner / Admin accounts cannot be disabled or marked resigned
  if (existing.role === 'admin' && (active === 0 || nextEmpStatus === 'resigned')) {
    res.status(400).json({ error: 'VelVora Owner / Admin accounts cannot be disabled.' });
    return;
  }

  // Prevent locking out the last active admin via role demotion
  if (existing.role === 'admin' && role !== 'admin') {
    const adminCount = (
      db.prepare("SELECT COUNT(*) as c FROM users WHERE role = 'admin' AND active = 1 AND employment_status != 'resigned'").get() as { c: number }
    ).c;
    if (adminCount <= 1) {
      res.status(400).json({ error: 'Cannot demote the last active admin.' });
      return;
    }
  }

  if (newPassword) {
    if (newPassword.length < 6 || newPassword.length > 128) {
      res.status(400).json({ error: 'Password must be at least 6 characters.' });
      return;
    }
    db.prepare(
      `UPDATE users
       SET display_name = ?, role = ?, role_label = ?, permissions_json = ?, active = ?,
           base_salary = ?, commission_rate = ?, employment_status = ?, resigned_at = ?, password_hash = ?
       WHERE id = ?`
    ).run(
      displayName,
      role,
      nextRoleLabel,
      JSON.stringify(nextPermissions),
      active,
      baseSalary,
      commissionRate,
      nextEmpStatus,
      resignedAt,
      hashPassword(newPassword),
      id
    );
  } else {
    db.prepare(
      `UPDATE users
       SET display_name = ?, role = ?, role_label = ?, permissions_json = ?, active = ?,
           base_salary = ?, commission_rate = ?, employment_status = ?, resigned_at = ?
       WHERE id = ?`
    ).run(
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
    );
  }

  if (existingEmpStatus !== nextEmpStatus) {
    db.prepare('UPDATE salary_records SET employee_status = ? WHERE user_id = ?').run(nextEmpStatus, id);
  }

  const updated = db
    .prepare(`SELECT ${USER_SELECT_COLS} FROM users WHERE id = ?`)
    .get(id) as Record<string, unknown>;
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
  if (newPassword) {
    changes.push('password reset');
  }
  if (Array.isArray(req.body?.permissions)) {
    changes.push(`${updatedUser.permissions.length} permission(s)`);
  }
  recordAuditLog({
    action: existingEmpStatus !== 'resigned' && updatedUser.employmentStatus === 'resigned' ? 'staff_resigned' : 'staff_updated',
    entityType: 'user',
    entityId: updatedUser.id,
    entityLabel: `${updatedUser.displayName} (@${updatedUser.username})`,
    details: changes.length > 0 ? `Updated staff account: ${changes.join(', ')}.` : 'Updated staff account details.',
    actor,
  });
  res.json({ user: updatedUser });
});

app.delete('/api/users/:id', requireAuth, requirePermission('staff'), (req: AuthedRequest, res: Response) => {
  const actor = req.authUser!;
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid user ID.' });
    return;
  }
  if (actor.id === id) {
    res.status(400).json({ error: 'You cannot delete your own active session account.' });
    return;
  }
  const existing = db.prepare('SELECT username, display_name, role, role_label, active FROM users WHERE id = ?').get(id) as
    | { username: string; display_name: string; role: string; role_label: string; active: number }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  if (existing.role === 'admin' && actor.role !== 'admin') {
    res.status(403).json({ error: 'Only an Admin can delete an Admin account.' });
    return;
  }
  if (existing.role === 'admin' && existing.active === 1) {
    const adminCount = (
      db.prepare("SELECT COUNT(*) as c FROM users WHERE role = 'admin' AND active = 1 AND employment_status != 'resigned'").get() as { c: number }
    ).c;
    if (adminCount <= 1) {
      res.status(400).json({ error: 'Cannot delete the last active admin.' });
      return;
    }
  }
  // Preserve all historical salary records and mark employee status as resigned before deleting user login
  db.prepare("UPDATE salary_records SET employee_status = 'resigned' WHERE user_id = ?").run(id);
  db.prepare('DELETE FROM users WHERE id = ?').run(id);
  recordAuditLog({
    action: 'staff_deleted',
    entityType: 'user',
    entityId: id,
    entityLabel: `${existing.display_name} (@${existing.username})`,
    details: `Deleted ${existing.role_label || existing.role} login account (salary records preserved).`,
    actor,
  });
  res.json({ deleted: true });
});

// ============================================================================
// PAYROLL, SALARY & COMMISSION ROUTES (STAFF PERMISSION OR ADMIN)
// ============================================================================

app.get('/api/payroll/summary', requireAuth, requirePermission('staff'), (req: Request, res: Response) => {
  const defaults = getDefaultPayPeriodRange();
  const rawFrom = cleanStr(req.query.from, 20);
  const rawTo = cleanStr(req.query.to, 20);
  const from = /^\d{4}-\d{2}-\d{2}$/.test(rawFrom) ? rawFrom : defaults.from;
  const to = /^\d{4}-\d{2}-\d{2}$/.test(rawTo) ? rawTo : defaults.to;

  const userRows = db
    .prepare(
      `SELECT ${USER_SELECT_COLS} FROM users
       ORDER BY CASE WHEN employment_status = 'resigned' THEN 1 ELSE 0 END ASC, id ASC`
    )
    .all() as Record<string, unknown>[];

  const employees: PayrollEmployeeSummary[] = userRows.map((row) => {
    const u = mapUser(row);
    const sales = computeEmployeePeriodSales(u.id, from, to);
    const commissionEarned = roundMoney((sales.netSales * u.commissionRate) / 100);
    const estimatedTotalPayable = roundMoney(u.baseSalary + commissionEarned);

    const relRow = db
      .prepare(
        `SELECT COUNT(*) as c, MAX(released_at) as last_released_at
         FROM salary_records
         WHERE (user_id = ? OR LOWER(employee_username) = LOWER(?))
           AND period_from <= ? AND period_to >= ?`
      )
      .get(u.id, u.username, to, from) as { c: number; last_released_at: string | null } | undefined;

    return {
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
    };
  });

  res.json({ from, to, employees });
});

app.get('/api/payroll/records', requireAuth, requirePermission('staff'), (req: Request, res: Response) => {
  const search = cleanStr(req.query.search, 100);
  const employeeKey = cleanStr(req.query.employeeKey, 80).toLowerCase();

  // Build unified employee dropdown catalog (active + resigned + deleted staff with historical records)
  const optionMap = new Map<string, PayrollEmployeeOption>();

  const userRows = db
    .prepare(`SELECT ${USER_SELECT_COLS} FROM users ORDER BY id ASC`)
    .all() as Record<string, unknown>[];
  for (const row of userRows) {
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

  const recordSummaryRows = db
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
    .all() as Array<{
      uname_key: string;
      employee_username: string;
      employee_name: string;
      employee_role_label: string;
      employee_status: string;
      user_id: number | null;
      rec_count: number;
    }>;

  for (const r of recordSummaryRows) {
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
  const recordRows = db
    .prepare(`SELECT * FROM salary_records ${where} ORDER BY id DESC`)
    .all(...params) as Record<string, unknown>[];

  res.json({
    records: recordRows.map(mapSalaryRecord),
    employees,
  });
});

app.post('/api/payroll/release', requireAuth, requirePermission('staff'), (req: AuthedRequest, res: Response) => {
  const actor = req.authUser!;
  const userId = Number(req.body?.userId);
  if (!Number.isInteger(userId) || userId <= 0) {
    res.status(400).json({ error: 'Valid staff user ID is required.' });
    return;
  }

  const userRow = db
    .prepare(`SELECT ${USER_SELECT_COLS} FROM users WHERE id = ?`)
    .get(userId) as Record<string, unknown> | undefined;
  if (!userRow) {
    res.status(404).json({ error: 'Staff employee not found.' });
    return;
  }
  const employee = mapUser(userRow);

  const defaults = getDefaultPayPeriodRange();
  const rawFrom = cleanStr(req.body?.periodFrom, 20);
  const rawTo = cleanStr(req.body?.periodTo, 20);
  const periodFrom = /^\d{4}-\d{2}-\d{2}$/.test(rawFrom) ? rawFrom : defaults.from;
  const periodTo = /^\d{4}-\d{2}-\d{2}$/.test(rawTo) ? rawTo : defaults.to;
  if (periodFrom > periodTo) {
    res.status(400).json({ error: 'Pay period start date cannot be after end date.' });
    return;
  }

  const payPeriodLabel =
    cleanStr(req.body?.payPeriodLabel, 80) || `${periodFrom} to ${periodTo}`;
  const baseSalary =
    req.body?.baseSalary !== undefined && req.body?.baseSalary !== ''
      ? roundMoney(cleanNum(req.body.baseSalary, 0))
      : employee.baseSalary;
  const commissionRate =
    req.body?.commissionRate !== undefined && req.body?.commissionRate !== ''
      ? roundMoney(Math.min(100, cleanNum(req.body.commissionRate, 0)))
      : employee.commissionRate;
  const bonus = roundMoney(cleanNum(req.body?.bonus, 0));
  const deductions = roundMoney(cleanNum(req.body?.deductions, 0));
  const paymentMethod: SalaryPaymentMethod =
    req.body?.paymentMethod === 'bank' ? 'bank' : 'cash';
  const notes = cleanStr(req.body?.notes, 300);

  // Authoritatively compute sales & commission from database records
  const sales = computeEmployeePeriodSales(employee.id, periodFrom, periodTo);
  const commissionEarned = roundMoney((sales.netSales * commissionRate) / 100);
  const netPayable = roundMoney(Math.max(0, baseSalary + commissionEarned + bonus - deductions));

  const slipNumber = generateSalarySlipNumber();
  const info = db
    .prepare(
      `INSERT INTO salary_records (
        slip_number, user_id, employee_name, employee_username, employee_role_label, employee_status,
        pay_period_label, period_from, period_to,
        base_salary, bills_count, gross_sales, returns_amount, net_sales,
        commission_rate, commission_earned, bonus, deductions, net_payable,
        payment_method, notes, released_by_id, released_by_name
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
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
      actor.id,
      actor.displayName
    );

  const inserted = db
    .prepare('SELECT * FROM salary_records WHERE id = ?')
    .get(info.lastInsertRowid) as Record<string, unknown>;
  const record = mapSalaryRecord(inserted);

  recordAuditLog({
    action: 'salary_released',
    entityType: 'salary',
    entityId: record.id,
    entityLabel: `${record.slipNumber} · ${record.employeeName}`,
    details: `Released salary for ${record.payPeriodLabel}: Base ${record.baseSalary}, Commission ${record.commissionEarned} (${record.commissionRate}% on ${record.netSales}), Net Paid ${record.netPayable} via ${record.paymentMethod.toUpperCase()}.`,
    actor,
  });

  res.status(201).json({ record });
});

// ============================================================================
// PRODUCTS INVENTORY ROUTES
// ============================================================================

app.get('/api/products', requireAuth, (req: AuthedRequest, res: Response) => {
  const search = cleanStr(req.query.search, 100);
  const category = cleanStr(req.query.category, 60);
  const lowStockOnly = req.query.lowStock === 'true';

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
  const rows = db
    .prepare(`SELECT * FROM products ${where} ORDER BY name ASC`)
    .all(...params) as Record<string, unknown>[];

  const canSeeCost = hasPermission(req.authUser, 'manage-products') || hasPermission(req.authUser, 'dashboard');
  const canSeeWholesale = canViewWholesalePrice(req.authUser);
  const products = rows.map((row) => {
    const mapped = mapProduct(row);
    return {
      ...mapped,
      costPrice: canSeeCost ? mapped.costPrice : 0,
      wholesalePrice: canSeeWholesale ? mapped.wholesalePrice : 0,
    };
  });

  res.json({ products });
});

app.post('/api/products', requireAuth, requirePermission('manage-products'), (req: Request, res: Response) => {
  const name = cleanStr(req.body?.name, 120);
  const sku = cleanStr(req.body?.sku, 40).toUpperCase() || `VLV-${Date.now().toString().slice(-5)}`;
  const category = cleanStr(req.body?.category, 60) || 'Bras';
  const size = cleanStr(req.body?.size, 30) || 'Free Size';
  const color = cleanStr(req.body?.color, 40) || 'Classic';
  const rack = cleanStr(req.body?.rack, 40);
  const retailPrice = cleanNum(req.body?.retailPrice, 0);
  const wholesalePrice = cleanNum(req.body?.wholesalePrice, 0);
  const costPrice = cleanNum(req.body?.costPrice, 0);
  const stock = Math.floor(cleanNum(req.body?.stock, 0));
  const lowStockThreshold = Math.floor(cleanNum(req.body?.lowStockThreshold, 5));

  if (!name) {
    res.status(400).json({ error: 'Product name is required.' });
    return;
  }

  try {
    const info = db
      .prepare(
        `INSERT INTO products (
          sku, name, category, size, color, rack,
          retail_price, wholesale_price, cost_price, stock, low_stock_threshold
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(sku, name, category, size, color, rack, retailPrice, wholesalePrice, costPrice, stock, lowStockThreshold);

    const row = db.prepare('SELECT * FROM products WHERE id = ?').get(info.lastInsertRowid) as Record<string, unknown>;
    res.status(201).json({ product: mapProduct(row) });
  } catch {
    res.status(409).json({ error: `A product with SKU "${sku}" already exists.` });
  }
});

app.put('/api/products/:id', requireAuth, requirePermission('manage-products'), (req: AuthedRequest, res: Response) => {
  const actor = req.authUser!;
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid product ID.' });
    return;
  }
  const existing = db
    .prepare('SELECT id, name, sku, stock, retail_price, wholesale_price, cost_price FROM products WHERE id = ?')
    .get(id) as
    | {
        id: number;
        name: string;
        sku: string;
        stock: number;
        retail_price: number;
        wholesale_price: number;
        cost_price: number;
      }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Product not found.' });
    return;
  }

  const name = cleanStr(req.body?.name, 120);
  const sku = cleanStr(req.body?.sku, 40).toUpperCase();
  const category = cleanStr(req.body?.category, 60) || 'Bras';
  const size = cleanStr(req.body?.size, 30) || 'Free Size';
  const color = cleanStr(req.body?.color, 40) || 'Classic';
  const rack = cleanStr(req.body?.rack, 40);
  const retailPrice = cleanNum(req.body?.retailPrice, 0);
  const wholesalePrice = cleanNum(req.body?.wholesalePrice, 0);
  const costPrice = cleanNum(req.body?.costPrice, 0);
  const stock = Math.floor(cleanNum(req.body?.stock, 0));
  const lowStockThreshold = Math.floor(cleanNum(req.body?.lowStockThreshold, 5));

  if (!name || !sku) {
    res.status(400).json({ error: 'Product name and SKU are required.' });
    return;
  }

  try {
    db.prepare(
      `UPDATE products
       SET sku = ?, name = ?, category = ?, size = ?, color = ?, rack = ?,
           retail_price = ?, wholesale_price = ?, cost_price = ?, stock = ?,
           low_stock_threshold = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(sku, name, category, size, color, rack, retailPrice, wholesalePrice, costPrice, stock, lowStockThreshold, id);

    if (stock !== existing.stock) {
      const diff = stock - existing.stock;
      const sign = diff > 0 ? `+${diff}` : String(diff);
      recordAuditLog({
        action: 'stock_adjusted',
        entityType: 'product',
        entityId: id,
        entityLabel: `${name} (${sku})`,
        details: `Stock edited from ${existing.stock} to ${stock} (${sign} units).`,
        actor,
      });
    }

    const priceNotes: string[] = [];
    if (retailPrice !== existing.retail_price) {
      priceNotes.push(`Retail ${existing.retail_price} -> ${retailPrice}`);
    }
    if (wholesalePrice !== existing.wholesale_price) {
      priceNotes.push(`Wholesale ${existing.wholesale_price} -> ${wholesalePrice}`);
    }
    if (costPrice !== existing.cost_price) {
      priceNotes.push(`Cost ${existing.cost_price} -> ${costPrice}`);
    }
    if (priceNotes.length > 0) {
      recordAuditLog({
        action: 'product_updated',
        entityType: 'product',
        entityId: id,
        entityLabel: `${name} (${sku})`,
        details: `Price updated: ${priceNotes.join(', ')}.`,
        actor,
      });
    }

    const row = db.prepare('SELECT * FROM products WHERE id = ?').get(id) as Record<string, unknown>;
    res.json({ product: mapProduct(row) });
  } catch {
    res.status(409).json({ error: `SKU "${sku}" is already used by another product.` });
  }
});

app.patch('/api/products/:id/stock', requireAuth, requirePermission('manage-products'), (req: AuthedRequest, res: Response) => {
  const actor = req.authUser!;
  const id = Number(req.params.id);
  const delta = Number(req.body?.delta);
  if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(delta)) {
    res.status(400).json({ error: 'Invalid stock adjustment.' });
    return;
  }
  const existing = db.prepare('SELECT name, sku, stock FROM products WHERE id = ?').get(id) as
    | { name: string; sku: string; stock: number }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Product not found.' });
    return;
  }
  const nextStock = Math.max(0, existing.stock + delta);
  db.prepare("UPDATE products SET stock = ?, updated_at = datetime('now') WHERE id = ?").run(nextStock, id);
  const appliedDelta = nextStock - existing.stock;
  if (appliedDelta !== 0) {
    const sign = appliedDelta > 0 ? `+${appliedDelta}` : String(appliedDelta);
    recordAuditLog({
      action: 'stock_adjusted',
      entityType: 'product',
      entityId: id,
      entityLabel: `${existing.name} (${existing.sku})`,
      details: `Quick stock adjustment: ${existing.stock} -> ${nextStock} (${sign} units).`,
      actor,
    });
  }
  const row = db.prepare('SELECT * FROM products WHERE id = ?').get(id) as Record<string, unknown>;
  res.json({ product: mapProduct(row) });
});

app.delete('/api/products/:id', requireAuth, requirePermission('manage-products'), (req: AuthedRequest, res: Response) => {
  const actor = req.authUser!;
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid product ID.' });
    return;
  }

  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!password) {
    res.status(400).json({ error: 'Account password is required to delete a product.' });
    return;
  }

  const envPasscode = getEnvAdminPasscode();
  let passwordValid = false;

  if (envPasscode.length > 0 && actor.username === 'admin') {
    passwordValid = safeEqualString(password, envPasscode);
  } else {
    const userRow = db
      .prepare('SELECT password_hash, active FROM users WHERE id = ?')
      .get(actor.id) as { password_hash: string; active: number } | undefined;
    if (userRow && Number(userRow.active) === 1) {
      passwordValid = verifyPassword(password, String(userRow.password_hash));
    }
  }

  if (!passwordValid) {
    res.status(403).json({ error: 'Incorrect password. Product was not deleted.' });
    return;
  }

  const existing = db
    .prepare('SELECT name, sku, category, size, color, stock FROM products WHERE id = ?')
    .get(id) as
    | { name: string; sku: string; category: string; size: string; color: string; stock: number }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Product not found.' });
    return;
  }

  db.prepare('DELETE FROM products WHERE id = ?').run(id);
  recordAuditLog({
    action: 'product_deleted',
    entityType: 'product',
    entityId: id,
    entityLabel: `${existing.name} (${existing.sku})`,
    details: `Deleted ${existing.category} · ${existing.size} · ${existing.color} (last stock: ${existing.stock}).`,
    actor,
  });
  res.json({ deleted: true });
});

// ============================================================================
// CUSTOMERS & CREDIT LEDGER ROUTES
// ============================================================================

app.get('/api/customers', requireAuth, (req: Request, res: Response) => {
  const search = cleanStr(req.query.search, 100);
  let rows: Record<string, unknown>[];
  if (search) {
    const like = `%${search}%`;
    rows = db
      .prepare('SELECT * FROM customers WHERE name LIKE ? OR phone LIKE ? OR address LIKE ? ORDER BY name ASC')
      .all(like, like, like) as Record<string, unknown>[];
  } else {
    rows = db.prepare('SELECT * FROM customers ORDER BY name ASC').all() as Record<string, unknown>[];
  }
  res.json({ customers: rows.map(mapCustomer) });
});

app.post('/api/customers', requireAuth, requireAnyPermission(['customers', 'new-sale']), (req: AuthedRequest, res: Response) => {
  const name = cleanStr(req.body?.name, 100);
  const phone = cleanStr(req.body?.phone, 40);
  const address = cleanStr(req.body?.address, 180);
  const allowWholesale = canViewWholesalePrice(req.authUser);
  const customerType: PriceTier =
    allowWholesale && req.body?.customerType === 'wholesale' ? 'wholesale' : 'retail';

  if (!name) {
    res.status(400).json({ error: 'Customer name is required.' });
    return;
  }
  const info = db
    .prepare(
      `INSERT INTO customers (name, phone, address, customer_type, credit_balance)
       VALUES (?, ?, ?, ?, 0)`
    )
    .run(name, phone, address, customerType);

  const row = db.prepare('SELECT * FROM customers WHERE id = ?').get(info.lastInsertRowid) as Record<string, unknown>;
  res.status(201).json({ customer: mapCustomer(row) });
});

app.put('/api/customers/:id', requireAuth, requirePermission('manage-bills'), (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const name = cleanStr(req.body?.name, 100);
  const phone = cleanStr(req.body?.phone, 40);
  const address = cleanStr(req.body?.address, 180);
  const customerType: PriceTier = req.body?.customerType === 'wholesale' ? 'wholesale' : 'retail';

  if (!Number.isInteger(id) || id <= 0 || !name) {
    res.status(400).json({ error: 'Valid customer ID and name are required.' });
    return;
  }
  const result = db
    .prepare('UPDATE customers SET name = ?, phone = ?, address = ?, customer_type = ? WHERE id = ?')
    .run(name, phone, address, customerType, id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Customer not found.' });
    return;
  }
  const row = db.prepare('SELECT * FROM customers WHERE id = ?').get(id) as Record<string, unknown>;
  res.json({ customer: mapCustomer(row) });
});

app.post('/api/customers/:id/pay-credit', requireAuth, requireAnyPermission(['customers', 'history', 'manage-bills']), (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const amount = cleanNum(req.body?.amount, 0);
  if (!Number.isInteger(id) || id <= 0 || amount <= 0) {
    res.status(400).json({ error: 'Enter a valid payment amount greater than 0.' });
    return;
  }

  const existing = db.prepare('SELECT * FROM customers WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Customer not found.' });
    return;
  }
  const nextCredit = Math.max(0, Number(existing.credit_balance) - amount);
  db.prepare('UPDATE customers SET credit_balance = ? WHERE id = ?').run(nextCredit, id);

  const row = db.prepare('SELECT * FROM customers WHERE id = ?').get(id) as Record<string, unknown>;
  res.json({ customer: mapCustomer(row) });
});

// ============================================================================
// BILLS, HOLD BILLS & CHECKOUT ROUTES
// ============================================================================

app.get('/api/bills', requireAuth, (req: Request, res: Response) => {
  const status = cleanStr(req.query.status, 20);
  const from = cleanStr(req.query.from, 20);
  const to = cleanStr(req.query.to, 20);
  const search = cleanStr(req.query.search, 80);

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
  const billRows = db
    .prepare(`SELECT id FROM bills ${where} ORDER BY datetime(created_at) DESC, id DESC LIMIT 200`)
    .all(...params) as Array<{ id: number }>;

  const bills = billRows.map((r) => loadBillWithItems(r.id)).filter((b): b is Bill => b !== null);
  res.json({ bills });
});

app.get('/api/bills/:id', requireAuth, (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid bill ID.' });
    return;
  }
  const bill = loadBillWithItems(id);
  if (!bill) {
    res.status(404).json({ error: 'Bill not found.' });
    return;
  }
  res.json({ bill });
});

app.post('/api/bills', requireAuth, (req: AuthedRequest, res: Response) => {
  const user = req.authUser!;
  const status: BillStatus = req.body?.status === 'hold' ? 'hold' : 'completed';
  if (status === 'hold' ? !hasPermission(user, 'hold') && !hasPermission(user, 'new-sale') : !hasPermission(user, 'new-sale')) {
    res.status(403).json({ error: 'You do not have permission to create bills.' });
    return;
  }
  const holdBillId = req.body?.holdBillId ? Number(req.body.holdBillId) : null;
  const customerId = req.body?.customerId ? Number(req.body.customerId) : null;
  let customerName = cleanStr(req.body?.customerName, 100) || 'Walking Customer';

  const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
  if (rawItems.length === 0) {
    res.status(400).json({ error: 'Add at least one product to the bill.' });
    return;
  }

  const discount = cleanNum(req.body?.discount, 0);
  const labour = cleanNum(req.body?.labour, 0);
  const tax = cleanNum(req.body?.tax, 0);
  const notes = cleanStr(req.body?.notes, 240);
  const autoPrint = req.body?.autoPrint !== false;
  const paperWidth: PaperWidth = req.body?.paperWidth === '58mm' ? '58mm' : getSettingsRow().defaultPaperWidth;

  const paymentMethodInput = cleanStr(req.body?.paymentMethod, 20);
  const paymentMethod: PaymentMethod = ['cash', 'bank', 'credit', 'split'].includes(paymentMethodInput)
    ? (paymentMethodInput as PaymentMethod)
    : 'cash';

  if (customerId) {
    const cust = db.prepare('SELECT name FROM customers WHERE id = ?').get(customerId) as { name: string } | undefined;
    if (cust) customerName = cust.name;
  }

  // Validate and normalize items against database
  const normalizedItems: Array<Omit<BillItem, 'id'> & { costPrice: number }> = [];
  let subTotal = 0;

  const allowWholesale = canViewWholesalePrice(req.authUser);
  for (const raw of rawItems) {
    const productId = Number(raw?.productId);
    const qty = Math.floor(cleanNum(raw?.qty, 0));
    const unitPrice = cleanNum(raw?.unitPrice, 0);
    const priceTier: PriceTier =
      allowWholesale && raw?.priceTier === 'wholesale' ? 'wholesale' : 'retail';
    const packed = Boolean(raw?.packed);

    if (!Number.isInteger(productId) || productId <= 0 || qty <= 0) {
      res.status(400).json({ error: 'Each bill item must have a valid product and quantity >= 1.' });
      return;
    }

    const prod = db.prepare('SELECT * FROM products WHERE id = ?').get(productId) as Record<string, unknown> | undefined;
    if (!prod) {
      res.status(404).json({ error: `Product #${productId} no longer exists.` });
      return;
    }
    if (status === 'completed' && Number(prod.stock) < qty) {
      res.status(400).json({
        error: `Insufficient stock for ${String(prod.name)}. Available: ${Number(prod.stock)}.`,
      });
      return;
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
      rack: String(prod.rack),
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

  let paidAmount = status === 'completed' ? cleanNum(req.body?.paidAmount, 0) : 0;
  if (paymentMethod === 'credit') {
    paidAmount = Math.min(paidAmount, grandTotal);
  } else {
    paidAmount = Math.min(paidAmount, grandTotal);
  }
  const creditAmount = status === 'completed' ? Number(Math.max(0, grandTotal - paidAmount).toFixed(2)) : 0;

  const settings = getSettingsRow();
  let createdBillId = 0;
  let createdPrintJobId: number | null = null;

  const runTx = db.transaction(() => {
    if (holdBillId) {
      db.prepare("DELETE FROM bills WHERE id = ? AND status = 'hold'").run(holdBillId);
    }

    const billNumber = generateBillNumber();
    const billRes = db
      .prepare(
        `INSERT INTO bills (
          bill_number, status, customer_id, customer_name,
          sub_total, discount, labour, tax, grand_total,
          payment_method, paid_amount, credit_amount, notes,
          created_by_id, created_by_name
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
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
        user.id,
        user.displayName
      );

    createdBillId = Number(billRes.lastInsertRowid);

    const insertItem = db.prepare(
      `INSERT INTO bill_items (
        bill_id, product_id, product_name, sku, size, color, rack,
        price_tier, unit_price, cost_price, qty, packed, line_total
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const decrementStock = db.prepare(
      "UPDATE products SET stock = MAX(0, stock - ?), updated_at = datetime('now') WHERE id = ?"
    );

    for (const item of normalizedItems) {
      insertItem.run(
        createdBillId,
        item.productId,
        item.productName,
        item.sku,
        item.size,
        item.color,
        item.rack,
        item.priceTier,
        item.unitPrice,
        item.costPrice,
        item.qty,
        item.packed ? 1 : 0,
        item.lineTotal
      );
      if (status === 'completed') {
        decrementStock.run(item.qty, item.productId);
      }
    }

    if (status === 'completed' && customerId && creditAmount > 0) {
      db.prepare('UPDATE customers SET credit_balance = credit_balance + ? WHERE id = ?').run(creditAmount, customerId);
    }

    if (status === 'completed' && autoPrint) {
      const fullBill = loadBillWithItems(createdBillId)!;
      const payload = buildReceiptPayload(fullBill, settings);
      const printRes = db
        .prepare(
          `INSERT INTO print_jobs (bill_id, bill_number, paper_width, status, payload_json, requested_by)
           VALUES (?, ?, ?, 'pending', ?, ?)`
        )
        .run(createdBillId, billNumber, paperWidth, JSON.stringify(payload), user.displayName);
      createdPrintJobId = Number(printRes.lastInsertRowid);
    }
  });

  runTx();

  const bill = loadBillWithItems(createdBillId)!;
  let printJob: PrintJob | null = null;
  if (createdPrintJobId) {
    const jobRow = db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(createdPrintJobId) as Record<string, unknown>;
    printJob = mapPrintJob(jobRow);
    broadcastPrintJob('new_job', printJob);
  }

  res.status(201).json({ bill, printJob });
});

app.delete('/api/bills/:id', requireAuth, requirePermission('hold'), (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid bill ID.' });
    return;
  }
  const result = db.prepare("DELETE FROM bills WHERE id = ? AND status = 'hold'").run(id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Hold bill not found.' });
    return;
  }
  res.json({ deleted: true });
});

app.post('/api/bills/:id/cancel', requireAuth, requirePermission('manage-bills'), (req: AuthedRequest, res: Response) => {
  const actor = req.authUser!;
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid bill ID.' });
    return;
  }
  const bill = loadBillWithItems(id);
  if (!bill) {
    res.status(404).json({ error: 'Bill not found.' });
    return;
  }
  if (bill.status !== 'completed') {
    res.status(400).json({ error: 'Only completed bills can be cancelled.' });
    return;
  }

  const tx = db.transaction(() => {
    db.prepare("UPDATE bills SET status = 'cancelled' WHERE id = ?").run(id);
    const restoreStock = db.prepare("UPDATE products SET stock = stock + ?, updated_at = datetime('now') WHERE id = ?");
    for (const item of bill.items) {
      if (item.productId) {
        restoreStock.run(item.qty, item.productId);
      }
    }
    if (bill.customerId && bill.creditAmount > 0) {
      db.prepare('UPDATE customers SET credit_balance = MAX(0, credit_balance - ?) WHERE id = ?').run(
        bill.creditAmount,
        bill.customerId
      );
    }
  });
  tx();

  const cur = getSettingsRow().currencySymbol || 'Rs.';
  recordAuditLog({
    action: 'bill_cancelled',
    entityType: 'bill',
    entityId: bill.id,
    entityLabel: bill.billNumber,
    details: `Cancelled bill for ${bill.customerName} (${cur} ${bill.grandTotal.toLocaleString()}, ${bill.items.length} line item(s) restored to stock).`,
    actor,
  });

  res.json({ bill: loadBillWithItems(id) });
});

app.post('/api/bills/:id/settle', requireAuth, requireAnyPermission(['history', 'customers', 'manage-bills']), (req: AuthedRequest, res: Response) => {
  const actor = req.authUser!;
  const id = Number(req.params.id);
  const amount = cleanNum(req.body?.amount, 0);
  if (!Number.isInteger(id) || id <= 0 || amount <= 0) {
    res.status(400).json({ error: 'Valid bill ID and payment amount required.' });
    return;
  }
  const bill = loadBillWithItems(id);
  if (!bill || bill.status !== 'completed') {
    res.status(404).json({ error: 'Completed bill not found.' });
    return;
  }
  if (bill.creditAmount <= 0) {
    res.status(400).json({ error: 'This bill has no outstanding credit balance.' });
    return;
  }

  const applied = Math.min(amount, bill.creditAmount);
  const tx = db.transaction(() => {
    db.prepare('UPDATE bills SET paid_amount = paid_amount + ?, credit_amount = MAX(0, credit_amount - ?) WHERE id = ?').run(
      applied,
      applied,
      id
    );
    if (bill.customerId) {
      db.prepare('UPDATE customers SET credit_balance = MAX(0, credit_balance - ?) WHERE id = ?').run(
        applied,
        bill.customerId
      );
    }
  });
  tx();

  const cur = getSettingsRow().currencySymbol || 'Rs.';
  const remaining = Math.max(0, Number((bill.creditAmount - applied).toFixed(2)));
  recordAuditLog({
    action: 'credit_settled',
    entityType: 'bill',
    entityId: bill.id,
    entityLabel: bill.billNumber,
    details: `Collected ${cur} ${applied.toLocaleString()} credit from ${bill.customerName} (remaining due: ${cur} ${remaining.toLocaleString()}).`,
    actor,
  });

  res.json({ bill: loadBillWithItems(id) });
});

app.post('/api/bills/:id/record-print', requireAuth, (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid bill ID.' });
    return;
  }

  const result = db.transaction(() => {
    const existing = db
      .prepare('SELECT id, print_count FROM bills WHERE id = ?')
      .get(id) as { id: number; print_count: number } | undefined;
    if (!existing) return null;
    const prevCount = Number(existing.print_count ?? 0);
    const nextCount = prevCount + 1;
    db.prepare('UPDATE bills SET print_count = ? WHERE id = ?').run(nextCount, id);
    return { printCount: nextCount, isDuplicate: prevCount > 0 };
  })();

  if (!result) {
    res.status(404).json({ error: 'Bill not found.' });
    return;
  }

  res.json(result);
});

// ============================================================================
// 7-DAY PRODUCT RETURNS ROUTES
// ============================================================================

const RETURN_WINDOW_DAYS = 7;

function parseSqliteUtcMs(ts: string): number {
  if (!ts) return 0;
  const iso = ts.includes('T') ? ts : `${ts.replace(' ', 'T')}Z`;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function generateReturnNumber(): string {
  const now = new Date();
  const y = now.getFullYear().toString().slice(-2);
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const prefix = `RET-${y}${m}${d}`;
  const countRow = db
    .prepare('SELECT COUNT(*) as c FROM returns WHERE return_number LIKE ?')
    .get(`${prefix}-%`) as { c: number };
  const seq = String(countRow.c + 1).padStart(3, '0');
  return `${prefix}-${seq}`;
}

function loadReturnRecord(returnId: number): ReturnRecord | null {
  const row = db.prepare('SELECT * FROM returns WHERE id = ?').get(returnId) as Record<string, unknown> | undefined;
  if (!row) return null;
  const itemRows = db
    .prepare('SELECT * FROM return_items WHERE return_id = ? ORDER BY id ASC')
    .all(returnId) as Record<string, unknown>[];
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
      rack: String(it.rack),
      unitPrice: Number(it.unit_price),
      qty: Number(it.qty),
      lineTotal: Number(it.line_total),
    })),
  };
}

function buildReturnLookupBill(bill: Bill): ReturnLookupBill {
  const billMs = parseSqliteUtcMs(bill.createdAt);
  const elapsedMs = Math.max(0, Date.now() - billMs);
  const daysSinceSale = Math.floor(elapsedMs / (1000 * 60 * 60 * 24));
  const withinReturnWindow = elapsedMs <= RETURN_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  const daysRemaining = withinReturnWindow ? Math.max(0, RETURN_WINDOW_DAYS - daysSinceSale) : 0;

  const returnedMap = new Map<number, number>();
  const retRows = db
    .prepare(
      `SELECT ri.bill_item_id, COALESCE(SUM(ri.qty), 0) as returned_qty
       FROM return_items ri
       JOIN returns r ON r.id = ri.return_id
       WHERE r.bill_id = ?
       GROUP BY ri.bill_item_id`
    )
    .all(bill.id) as Array<{ bill_item_id: number; returned_qty: number }>;

  for (const r of retRows) {
    returnedMap.set(Number(r.bill_item_id), Number(r.returned_qty));
  }

  // Proportionally reflect bill-level discount so refunds never exceed paid merchandise value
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
      rack: it.rack,
      priceTier: 'retail',
      unitPrice: it.unitPrice,
      qty: it.qty,
      lineTotal: it.lineTotal,
    })),
  };
}

app.get('/api/returns/lookup', requireAuth, requirePermission('returns'), (req: Request, res: Response) => {
  const query = cleanStr(req.query.query, 100);
  if (!query) {
    res.json({ bills: [] });
    return;
  }

  const like = `%${query}%`;
  const matchedIds = db
    .prepare(
      `SELECT DISTINCT b.id
       FROM bills b
       LEFT JOIN bill_items bi ON bi.bill_id = b.id
       WHERE b.status = 'completed'
         AND (b.bill_number LIKE ? OR bi.sku LIKE ? OR bi.product_name LIKE ?)
       ORDER BY datetime(b.created_at) DESC, b.id DESC
       LIMIT 20`
    )
    .all(like, like, like) as Array<{ id: number }>;

  const bills: ReturnLookupBill[] = [];
  for (const row of matchedIds) {
    const bill = loadBillWithItems(row.id);
    if (bill) {
      bills.push(buildReturnLookupBill(bill));
    }
  }

  res.json({ bills });
});

app.get('/api/returns', requireAuth, requirePermission('returns'), (req: Request, res: Response) => {
  const search = cleanStr(req.query.search, 100);
  let rows: Array<{ id: number }>;
  if (search) {
    const like = `%${search}%`;
    rows = db
      .prepare(
        `SELECT DISTINCT r.id
         FROM returns r
         LEFT JOIN return_items ri ON ri.return_id = r.id
         WHERE r.return_number LIKE ? OR r.bill_number LIKE ? OR r.customer_name LIKE ? OR ri.sku LIKE ?
         ORDER BY datetime(r.created_at) DESC, r.id DESC
         LIMIT 100`
      )
      .all(like, like, like, like) as Array<{ id: number }>;
  } else {
    rows = db
      .prepare('SELECT id FROM returns ORDER BY datetime(created_at) DESC, id DESC LIMIT 100')
      .all() as Array<{ id: number }>;
  }

  const returns = rows
    .map((r) => loadReturnRecord(r.id))
    .filter((rec): rec is ReturnRecord => rec !== null);

  res.json({ returns });
});

app.post('/api/returns', requireAuth, requirePermission('returns'), (req: AuthedRequest, res: Response) => {
  const user = req.authUser!;
  const billId = Number(req.body?.billId);
  const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
  const refundMethodInput = cleanStr(req.body?.refundMethod, 30);
  const refundMethod: RefundMethod = ['cash', 'bank', 'credit_adjustment'].includes(refundMethodInput)
    ? (refundMethodInput as RefundMethod)
    : 'cash';
  const reason = cleanStr(req.body?.reason, 200);
  const restockItems = req.body?.restockItems !== false;
  const autoPrint = req.body?.autoPrint !== false;
  const settings = getSettingsRow();
  const paperWidth: PaperWidth =
    req.body?.paperWidth === '58mm' || req.body?.paperWidth === '80mm'
      ? req.body.paperWidth
      : settings.defaultPaperWidth;

  if (!Number.isInteger(billId) || billId <= 0) {
    res.status(400).json({ error: 'Valid original bill ID is required.' });
    return;
  }
  if (rawItems.length === 0) {
    res.status(400).json({ error: 'Select at least one item quantity to return.' });
    return;
  }

  const bill = loadBillWithItems(billId);
  if (!bill || bill.status !== 'completed') {
    res.status(404).json({ error: 'Original completed bill not found.' });
    return;
  }

  const lookup = buildReturnLookupBill(bill);
  if (!lookup.withinReturnWindow) {
    res.status(400).json({
      error: `Return window expired: this bill is ${lookup.daysSinceSale} days old (returns are accepted within 7 days).`,
    });
    return;
  }

  const itemMap = new Map(lookup.items.map((it) => [it.id, it]));
  const itemsToInsert: Array<Omit<ReturnItem, 'id'> & { priceTier: PriceTier; costPrice: number }> = [];
  let refundAmount = 0;

  const lookupCostStmt = db.prepare(
    `SELECT
       CASE WHEN bi.cost_price > 0 THEN bi.cost_price ELSE COALESCE(p.cost_price, 0) END AS resolved_cost
     FROM bill_items bi
     LEFT JOIN products p ON p.id = bi.product_id
     WHERE bi.id = ?`
  );

  for (const reqItem of rawItems) {
    const billItemId = Number(reqItem?.billItemId);
    const qty = Math.floor(cleanNum(reqItem?.qty, 0));
    if (!Number.isInteger(billItemId) || billItemId <= 0 || qty <= 0) continue;

    const orig = itemMap.get(billItemId);
    if (!orig) {
      res.status(400).json({ error: 'One of the selected items does not belong to this bill.' });
      return;
    }
    if (qty > orig.returnableQty) {
      res.status(400).json({
        error: `Cannot return ${qty} of ${orig.productName}. Maximum returnable quantity is ${orig.returnableQty}.`,
      });
      return;
    }

    const costRow = lookupCostStmt.get(billItemId) as { resolved_cost?: number } | undefined;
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
      rack: orig.rack,
      priceTier: orig.priceTier,
      unitPrice: orig.effectiveUnitPrice,
      costPrice,
      qty,
      lineTotal,
    });
  }

  if (itemsToInsert.length === 0) {
    res.status(400).json({ error: 'Specify at least 1 unit to return.' });
    return;
  }

  refundAmount = Number(refundAmount.toFixed(2));

  let createdReturnId = 0;
  let createdPrintJobId: number | null = null;

  const tx = db.transaction(() => {
    const returnNumber = generateReturnNumber();
    const retRes = db
      .prepare(
        `INSERT INTO returns (
          return_number, bill_id, bill_number, customer_id, customer_name,
          refund_method, refund_amount, reason, restock_items,
          processed_by_id, processed_by_name
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        returnNumber,
        bill.id,
        bill.billNumber,
        bill.customerId,
        bill.customerName,
        refundMethod,
        refundAmount,
        reason,
        restockItems ? 1 : 0,
        user.id,
        user.displayName
      );

    createdReturnId = Number(retRes.lastInsertRowid);

    const insertReturnItem = db.prepare(
      `INSERT INTO return_items (
        return_id, bill_item_id, product_id, product_name, sku, size, color, rack,
        price_tier, unit_price, cost_price, qty, line_total
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const restockProduct = db.prepare(
      "UPDATE products SET stock = stock + ?, updated_at = datetime('now') WHERE id = ?"
    );

    for (const item of itemsToInsert) {
      insertReturnItem.run(
        createdReturnId,
        item.billItemId,
        item.productId || null,
        item.productName,
        item.sku,
        item.size,
        item.color,
        item.rack,
        item.priceTier,
        item.unitPrice,
        item.costPrice,
        item.qty,
        item.lineTotal
      );
      if (restockItems && item.productId) {
        restockProduct.run(item.qty, item.productId);
      }
    }

    if (refundMethod === 'credit_adjustment') {
      const billCreditReduction = Math.min(bill.creditAmount, refundAmount);
      if (billCreditReduction > 0) {
        db.prepare('UPDATE bills SET credit_amount = MAX(0, credit_amount - ?) WHERE id = ?').run(
          billCreditReduction,
          bill.id
        );
      }
      if (bill.customerId) {
        db.prepare('UPDATE customers SET credit_balance = MAX(0, credit_balance - ?) WHERE id = ?').run(
          refundAmount,
          bill.customerId
        );
      }
    }

    const itemsSummary = itemsToInsert.map((it) => `${it.qty}x ${it.productName}`).join(', ');
    recordAuditLog({
      action: 'bill_returned',
      entityType: 'return',
      entityId: createdReturnId,
      entityLabel: `${returnNumber} (Bill ${bill.billNumber})`,
      details: `Refunded ${settings.currencySymbol || 'Rs.'} ${refundAmount.toLocaleString()} via ${refundMethod.replace('_', ' ')} (${restockItems ? 'restocked' : 'not restocked'}): ${itemsSummary}${reason ? ` · Reason: ${reason}` : ''}`,
      actor: user,
    });

    if (autoPrint) {
      const fullReturn = loadReturnRecord(createdReturnId)!;
      const payload = buildReturnSlipPayload(fullReturn, settings);
      const printRes = db
        .prepare(
          `INSERT INTO print_jobs (bill_id, bill_number, paper_width, status, payload_json, requested_by)
           VALUES (?, ?, ?, 'pending', ?, ?)`
        )
        .run(bill.id, fullReturn.returnNumber, paperWidth, JSON.stringify(payload), user.displayName);
      createdPrintJobId = Number(printRes.lastInsertRowid);
    }
  });

  tx();

  const returnRecord = loadReturnRecord(createdReturnId)!;
  let printJob: PrintJob | null = null;
  if (createdPrintJobId) {
    const jobRow = db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(createdPrintJobId) as Record<string, unknown>;
    printJob = mapPrintJob(jobRow);
    broadcastPrintJob('new_job', printJob);
  }

  res.status(201).json({ returnRecord, printJob });
});

// ============================================================================
// ANALYTICS & PDF SALES REPORT ROUTE (DASHBOARD PERMISSION OR ADMIN)
// ============================================================================

app.get('/api/analytics', requireAuth, requirePermission('dashboard'), (req: Request, res: Response) => {
  const today = new Date().toISOString().slice(0, 10);
  const from = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.from || '')) ? String(req.query.from) : today;
  const to = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.to || '')) ? String(req.query.to) : today;
  const year = Number(to.slice(0, 4)) || new Date().getFullYear();

  const rawSalespersonId = Number(req.query.salespersonId);
  const salespersonId = Number.isInteger(rawSalespersonId) && rawSalespersonId > 0 ? rawSalespersonId : null;

  // Build dropdown list of staff (current accounts + any historical bill cashiers)
  const userRows = db
    .prepare('SELECT id, username, display_name, role, role_label FROM users ORDER BY display_name ASC')
    .all() as Array<{ id: number; username: string; display_name: string; role: string; role_label: string }>;

  const peopleMap = new Map<number, SalespersonOption>();
  for (const u of userRows) {
    const label = String(u.role_label || '').trim() || (u.role === 'admin' ? 'Admin' : 'Salesperson');
    peopleMap.set(Number(u.id), {
      id: Number(u.id),
      displayName: String(u.display_name),
      username: String(u.username),
      roleLabel: label,
    });
  }

  const billStaffRows = db
    .prepare('SELECT DISTINCT created_by_id, created_by_name FROM bills WHERE created_by_id > 0')
    .all() as Array<{ created_by_id: number; created_by_name: string }>;
  for (const bs of billStaffRows) {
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

  const completedBillsRows = (
    salespersonId !== null
      ? db
          .prepare(
            `SELECT id FROM bills
             WHERE status = 'completed'
               AND date(created_at) >= date(?)
               AND date(created_at) <= date(?)
               AND created_by_id = ?
             ORDER BY datetime(created_at) DESC, id DESC`
          )
          .all(from, to, salespersonId)
      : db
          .prepare(
            `SELECT id FROM bills
             WHERE status = 'completed'
               AND date(created_at) >= date(?)
               AND date(created_at) <= date(?)
             ORDER BY datetime(created_at) DESC, id DESC`
          )
          .all(from, to)
  ) as Array<{ id: number }>;

  const bills = completedBillsRows.map((r) => loadBillWithItems(r.id)).filter((b): b is Bill => b !== null);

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
    } else if (b.paymentMethod === 'cash' || b.paymentMethod === 'split') {
      cashSale += b.paidAmount;
    } else if (b.paymentMethod === 'credit') {
      cashSale += b.paidAmount;
    }

    for (const item of b.items) {
      totalItemsSold += item.qty;
      if (item.priceTier === 'wholesale') {
        wholesaleSale += item.lineTotal;
      } else {
        retailSale += item.lineTotal;
      }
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

  const invRow = db
    .prepare('SELECT COALESCE(SUM(stock * cost_price), 0) as invCost, COALESCE(SUM(stock * retail_price), 0) as invRetail FROM products')
    .get() as { invCost: number; invRetail: number };

  const monthlyRows = (
    salespersonId !== null
      ? db
          .prepare(
            `SELECT CAST(strftime('%m', created_at) AS INTEGER) as m,
                    COALESCE(SUM(grand_total), 0) as total,
                    COUNT(*) as cnt
             FROM bills
             WHERE status = 'completed' AND strftime('%Y', created_at) = ? AND created_by_id = ?
             GROUP BY m`
          )
          .all(String(year), salespersonId)
      : db
          .prepare(
            `SELECT CAST(strftime('%m', created_at) AS INTEGER) as m,
                    COALESCE(SUM(grand_total), 0) as total,
                    COUNT(*) as cnt
             FROM bills
             WHERE status = 'completed' AND strftime('%Y', created_at) = ?
             GROUP BY m`
          )
          .all(String(year))
  ) as Array<{ m: number; total: number; cnt: number }>;

  const monthLabels = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const monthLookup = new Map(monthlyRows.map((r) => [r.m, r]));
  const monthly = monthLabels.map((label, idx) => {
    const rec = monthLookup.get(idx + 1);
    return {
      monthIndex: idx + 1,
      label,
      totalSale: rec ? Number(rec.total) : 0,
      billsCount: rec ? Number(rec.cnt) : 0,
    };
  });

  const returnsAgg = (
    salespersonId !== null
      ? db
          .prepare(
            `SELECT COUNT(*) as cnt, COALESCE(SUM(r.refund_amount), 0) as total
             FROM returns r
             JOIN bills b ON b.id = r.bill_id
             WHERE date(r.created_at) >= date(?) AND date(r.created_at) <= date(?) AND b.created_by_id = ?`
          )
          .get(from, to, salespersonId)
      : db
          .prepare(
            `SELECT COUNT(*) as cnt, COALESCE(SUM(refund_amount), 0) as total
             FROM returns
             WHERE date(created_at) >= date(?) AND date(created_at) <= date(?)`
          )
          .get(from, to)
  ) as { cnt: number; total: number };

  const returnsCount = Number(returnsAgg.cnt || 0);
  const totalReturns = Number(Number(returnsAgg.total || 0).toFixed(2));
  const netSaleAfterReturns = Number(Math.max(0, totalSale - totalReturns).toFixed(2));

  // Cost-Based Profit & Loss separated into Retail and Wholesale sale tiers
  const tierAccum = {
    retail: { grossRevenue: 0, returnsRefund: 0, costValue: 0, unitsSold: 0 },
    wholesale: { grossRevenue: 0, returnsRefund: 0, costValue: 0, unitsSold: 0 },
  };

  const soldCostRows = (
    salespersonId !== null
      ? db
          .prepare(
            `SELECT
               bi.price_tier,
               bi.qty,
               bi.line_total,
               CASE
                 WHEN bi.cost_price > 0 THEN bi.cost_price
                 ELSE COALESCE(p.cost_price, 0)
               END AS resolved_cost_price,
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
          .all(from, to, salespersonId)
      : db
          .prepare(
            `SELECT
               bi.price_tier,
               bi.qty,
               bi.line_total,
               CASE
                 WHEN bi.cost_price > 0 THEN bi.cost_price
                 ELSE COALESCE(p.cost_price, 0)
               END AS resolved_cost_price,
               b.sub_total,
               b.discount
             FROM bill_items bi
             JOIN bills b ON b.id = bi.bill_id
             LEFT JOIN products p ON p.id = bi.product_id
             WHERE b.status = 'completed'
               AND date(b.created_at) >= date(?)
               AND date(b.created_at) <= date(?)`
          )
          .all(from, to)
  ) as Array<{
    price_tier: string;
    qty: number;
    line_total: number;
    resolved_cost_price: number;
    sub_total: number;
    discount: number;
  }>;

  for (const row of soldCostRows) {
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

  const returnCostRows = (
    salespersonId !== null
      ? db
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
          .all(from, to, salespersonId)
      : db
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
          .all(from, to)
  ) as Array<{
    resolved_tier: string;
    qty: number;
    line_total: number;
    resolved_cost_price: number;
    restock_items: number;
  }>;

  for (const row of returnCostRows) {
    const tier: PriceTier = row.resolved_tier === 'wholesale' ? 'wholesale' : 'retail';
    const qty = Number(row.qty || 0);
    const refund = Number(row.line_total || 0);
    const restocked = Number(row.restock_items) === 1;
    const itemCostTotal = Number(row.resolved_cost_price || 0) * qty;

    tierAccum[tier].returnsRefund += refund;
    tierAccum[tier].unitsSold = Math.max(0, tierAccum[tier].unitsSold - qty);
    if (restocked) {
      tierAccum[tier].costValue -= itemCostTotal;
    }
  }

  function finalizeBucket(acc: {
    grossRevenue: number;
    returnsRefund: number;
    costValue: number;
    unitsSold: number;
  }): ProfitLossBucket {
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
  }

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
      inventoryValue: Number((invRow.invCost > 0 ? invRow.invCost : invRow.invRetail).toFixed(2)),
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

  res.json(report);
});

// ============================================================================
// REMOTE THERMAL PRINT QUEUE & LOCAL PRINT BRIDGE ROUTES
// ============================================================================

app.get('/api/print-jobs', requireAuth, (_req: Request, res: Response) => {
  const rows = db
    .prepare('SELECT * FROM print_jobs ORDER BY id DESC LIMIT 60')
    .all() as Record<string, unknown>[];
  res.json({ jobs: rows.map(mapPrintJob) });
});

app.post('/api/print-jobs', requireAuth, (req: AuthedRequest, res: Response) => {
  const user = req.authUser!;
  const settings = getSettingsRow();
  const paperWidth: PaperWidth = req.body?.paperWidth === '58mm' || req.body?.paperWidth === '80mm'
    ? req.body.paperWidth
    : settings.defaultPaperWidth;

  let billId: number | null = null;
  let billNumber = 'TEST-PRINT';
  let payload: ReceiptPayload;

  if (req.body?.testPrint) {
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
      cashierName: user.displayName,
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
    const requestedBillId = Number(req.body?.billId);
    const bill = loadBillWithItems(requestedBillId);
    if (!bill) {
      res.status(404).json({ error: 'Bill not found for printing.' });
      return;
    }
    billId = bill.id;
    billNumber = bill.billNumber;
    payload = buildReceiptPayload(bill, settings);
  }

  const info = db
    .prepare(
      `INSERT INTO print_jobs (bill_id, bill_number, paper_width, status, payload_json, requested_by)
       VALUES (?, ?, ?, 'pending', ?, ?)`
    )
    .run(billId, billNumber, paperWidth, JSON.stringify(payload), user.displayName);

  const row = db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(info.lastInsertRowid) as Record<string, unknown>;
  const job = mapPrintJob(row);
  broadcastPrintJob('new_job', job);
  res.status(201).json({ job });
});

app.patch('/api/print-jobs/:id', requireAuth, (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const statusInput = cleanStr(req.body?.status, 20);
  const errorMessage = req.body?.errorMessage ? cleanStr(req.body.errorMessage, 240) : null;

  if (!Number.isInteger(id) || id <= 0 || !['pending', 'printing', 'printed', 'failed'].includes(statusInput)) {
    res.status(400).json({ error: 'Invalid print job update.' });
    return;
  }

  const existing = db.prepare('SELECT id, bill_id, status, payload_json FROM print_jobs WHERE id = ?').get(id) as
    | { id: number; bill_id: number | null; status: string; payload_json: string }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Print job not found.' });
    return;
  }

  const printedAt = statusInput === 'printed' ? new Date().toISOString() : null;
  db.transaction(() => {
    db.prepare('UPDATE print_jobs SET status = ?, error_message = ?, printed_at = COALESCE(?, printed_at) WHERE id = ?').run(
      statusInput,
      errorMessage,
      printedAt,
      id
    );
    if (statusInput === 'printed' && existing.status !== 'printed' && existing.bill_id) {
      try {
        const parsed = JSON.parse(String(existing.payload_json || '{}')) as { isReturnSlip?: boolean };
        if (!parsed.isReturnSlip) {
          db.prepare('UPDATE bills SET print_count = print_count + 1 WHERE id = ?').run(existing.bill_id);
        }
      } catch {
        db.prepare('UPDATE bills SET print_count = print_count + 1 WHERE id = ?').run(existing.bill_id);
      }
    }
  })();

  const row = db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(id) as Record<string, unknown>;
  const job = mapPrintJob(row);
  broadcastPrintJob('job_updated', job);
  res.json({ job });
});

// SSE real-time stream for Counter Print Station
app.get('/api/print-jobs/stream', (req: Request, res: Response) => {
  const token = extractBearerToken(req) || cleanStr(req.query.token, 500);
  const user = resolveUserFromToken(token);
  if (!user) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);
  sseClients.add(res);

  const heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(heartbeat);
      sseClients.delete(res);
    }
  }, 25000);

  req.on('close', () => {
    clearInterval(heartbeat);
    sseClients.delete(res);
  });
});

// Outbound Bridge endpoints (authenticated via X-Bridge-Token)
app.get('/api/print-jobs/bridge/next', requireBridgeToken, (_req: Request, res: Response) => {
  let claimedJob: PrintJob | null = null;
  const tx = db.transaction(() => {
    const nextRow = db
      .prepare("SELECT * FROM print_jobs WHERE status = 'pending' ORDER BY id ASC LIMIT 1")
      .get() as Record<string, unknown> | undefined;
    if (!nextRow) return;
    db.prepare("UPDATE print_jobs SET status = 'printing', error_message = NULL WHERE id = ?").run(nextRow.id);
    const updated = db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(nextRow.id) as Record<string, unknown>;
    claimedJob = mapPrintJob(updated);
  });
  tx();

  if (claimedJob) {
    broadcastPrintJob('job_updated', claimedJob);
  }
  res.json({ job: claimedJob });
});

app.post('/api/print-jobs/bridge/:id/ack', requireBridgeToken, (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const status = req.body?.status === 'failed' ? 'failed' : 'printed';
  const errorMessage = req.body?.errorMessage ? cleanStr(req.body.errorMessage, 240) : null;
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid job ID.' });
    return;
  }

  const existing = db.prepare('SELECT id, bill_id, status, payload_json FROM print_jobs WHERE id = ?').get(id) as
    | { id: number; bill_id: number | null; status: string; payload_json: string }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Job not found.' });
    return;
  }

  const printedAt = status === 'printed' ? new Date().toISOString() : null;
  db.transaction(() => {
    db.prepare('UPDATE print_jobs SET status = ?, error_message = ?, printed_at = COALESCE(?, printed_at) WHERE id = ?').run(
      status,
      errorMessage,
      printedAt,
      id
    );
    if (status === 'printed' && existing.status !== 'printed' && existing.bill_id) {
      try {
        const parsed = JSON.parse(String(existing.payload_json || '{}')) as { isReturnSlip?: boolean };
        if (!parsed.isReturnSlip) {
          db.prepare('UPDATE bills SET print_count = print_count + 1 WHERE id = ?').run(existing.bill_id);
        }
      } catch {
        db.prepare('UPDATE bills SET print_count = print_count + 1 WHERE id = ?').run(existing.bill_id);
      }
    }
  })();

  const row = db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (row) {
    const job = mapPrintJob(row);
    broadcastPrintJob('job_updated', job);
    res.json({ job });
    return;
  }
  res.status(404).json({ error: 'Job not found.' });
});

// ============================================================================
// STORE SETTINGS & BRIDGE SCRIPT ROUTES
// ============================================================================

app.get('/api/settings', requireAuth, (_req: Request, res: Response) => {
  res.json({ settings: getSettingsRow() });
});

app.put('/api/settings', requireAuth, requirePermission('printer'), (req: AuthedRequest, res: Response) => {
  const actor = req.authUser!;
  const current = getSettingsRow();
  const storeName = cleanStr(req.body?.storeName, 80) || current.storeName;
  const tagline = cleanStr(req.body?.tagline, 120);
  const address = cleanStr(req.body?.address, 200);
  const phone = cleanStr(req.body?.phone, 50);
  const currencySymbol = cleanStr(req.body?.currencySymbol, 12) || 'Rs.';
  const defaultPaperWidth: PaperWidth = req.body?.defaultPaperWidth === '58mm' ? '58mm' : '80mm';
  const receiptFooter = cleanStr(req.body?.receiptFooter, 220);
  const printerName = cleanStr(req.body?.printerName, 80) || 'Counter Thermal 80mm';
  const barcodeScannerEnabled =
    actor.role === 'admin' && typeof req.body?.barcodeScannerEnabled === 'boolean'
      ? req.body.barcodeScannerEnabled
      : current.barcodeScannerEnabled;

  db.prepare(
    `UPDATE settings
     SET store_name = ?, tagline = ?, address = ?, phone = ?,
         currency_symbol = ?, default_paper_width = ?, receipt_footer = ?,
         printer_name = ?, barcode_scanner_enabled = ?
     WHERE id = 1`
  ).run(
    storeName,
    tagline,
    address,
    phone,
    currencySymbol,
    defaultPaperWidth,
    receiptFooter,
    printerName,
    barcodeScannerEnabled ? 1 : 0
  );

  recordAuditLog({
    action: 'settings_updated',
    entityType: 'settings',
    entityId: 1,
    entityLabel: storeName,
    details: `Updated store branding, contact info, or printer defaults (${defaultPaperWidth}, barcode scanner: ${barcodeScannerEnabled ? 'ON' : 'OFF'}).`,
    actor,
  });

  res.json({ settings: getSettingsRow() });
});

app.patch('/api/settings/barcode-scanner', requireAuth, requireOwnerAdmin, (req: AuthedRequest, res: Response) => {
  const actor = req.authUser!;
  if (typeof req.body?.enabled !== 'boolean') {
    res.status(400).json({ error: 'Field "enabled" (boolean) is required.' });
    return;
  }
  const enabled = req.body.enabled;
  db.prepare('UPDATE settings SET barcode_scanner_enabled = ? WHERE id = 1').run(enabled ? 1 : 0);

  recordAuditLog({
    action: 'settings_updated',
    entityType: 'settings',
    entityId: 1,
    entityLabel: 'Barcode Scanner',
    details: `Owner switched Barcode Scanner ${enabled ? 'ON' : 'OFF'} for New Bill checkout.`,
    actor,
  });

  res.json({ settings: getSettingsRow() });
});

app.post('/api/settings/rotate-bridge-token', requireAuth, requirePermission('printer'), (req: AuthedRequest, res: Response) => {
  const actor = req.authUser!;
  const { rawToken, tokenHash } = generateBridgeToken();
  db.prepare('UPDATE settings SET bridge_token_hash = ? WHERE id = 1').run(tokenHash);
  recordAuditLog({
    action: 'settings_updated',
    entityType: 'settings',
    entityId: 1,
    entityLabel: 'Print Bridge Token',
    details: 'Generated a new Local Print Bridge authentication token.',
    actor,
  });
  res.json({ bridgeToken: rawToken, settings: getSettingsRow() });
});

// ============================================================================
// ADMIN AUDIT LOG ROUTE
// ============================================================================

app.get('/api/audit-logs', requireAuth, requirePermission('audit-log'), (req: Request, res: Response) => {
  const action = cleanStr(req.query.action, 40);
  const username = cleanStr(req.query.username, 60).toLowerCase();
  const search = cleanStr(req.query.search, 100);
  const from = cleanStr(req.query.from, 20);
  const to = cleanStr(req.query.to, 20);
  const page = Math.max(1, Math.floor(cleanNum(req.query.page, 1)));
  const pageSize = Math.min(100, Math.max(5, Math.floor(cleanNum(req.query.pageSize, 20))));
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
  const countRow = db
    .prepare(`SELECT COUNT(*) as total FROM audit_logs ${where}`)
    .get(...params) as { total: number };
  const rows = db
    .prepare(`SELECT * FROM audit_logs ${where} ORDER BY id DESC LIMIT ? OFFSET ?`)
    .all(...params, pageSize, offset) as Record<string, unknown>[];

  const actorRows = db
    .prepare('SELECT DISTINCT actor_username, actor_name FROM audit_logs ORDER BY actor_username ASC')
    .all() as Array<{ actor_username: string; actor_name: string }>;

  res.json({
    logs: rows.map(mapAuditLog),
    total: Number(countRow?.total ?? 0),
    page,
    pageSize,
    actors: actorRows.map((a) => ({ username: a.actor_username, displayName: a.actor_name })),
  });
});

app.get('/api/bridge-script', requireAuth, requirePermission('printer'), (req: Request, res: Response) => {
  const proto = req.headers['x-forwarded-proto'] ? String(req.headers['x-forwarded-proto']).split(',')[0].trim() : req.protocol;
  const host = req.headers['x-forwarded-host'] ? String(req.headers['x-forwarded-host']).split(',')[0].trim() : String(req.get('host') || 'localhost:3000');
  const rawUrl =
    process.env.APP_URL && process.env.APP_URL !== 'MY_APP_URL'
      ? process.env.APP_URL
      : `${proto === 'https' ? 'https' : 'http'}://${host}`;
  let safeServerUrl = 'http://localhost:3000';
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      safeServerUrl = parsed.origin;
    }
  } catch {
    safeServerUrl = 'http://localhost:3000';
  }
  const script = generateBridgeScript(safeServerUrl, 'PASTE_YOUR_BRIDGE_TOKEN_HERE');
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="velvora-print-bridge.mjs"');
  res.send(script);
});

// ============================================================================
// VITE DEV MIDDLEWARE / PRODUCTION STATIC FRONTEND
// ============================================================================

async function startServer(): Promise<void> {
  const httpServer = http.createServer(app);
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    const publicDir = path.resolve(process.cwd(), 'public');
    if (fs.existsSync(publicDir)) {
      app.use(express.static(publicDir));
    }
    app.use(express.static(distDir));
    app.get('*', (req: Request, res: Response, next: NextFunction) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`VelVora POS server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start VelVora POS server:', err);
  process.exit(1);
});
