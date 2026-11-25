export type UserRole = 'admin' | 'salesperson';
export type PriceTier = 'retail' | 'wholesale';
export type BillStatus = 'completed' | 'hold' | 'cancelled';
export type PaymentMethod = 'cash' | 'bank' | 'credit' | 'split';
export type PaperWidth = '58mm' | '80mm';
export type PrintJobStatus = 'pending' | 'printing' | 'printed' | 'failed';

export type PagePermission =
  | 'dashboard'
  | 'new-sale'
  | 'products'
  | 'manage-products'
  | 'returns'
  | 'hold'
  | 'history'
  | 'manage-bills'
  | 'customers'
  | 'printer'
  | 'staff'
  | 'audit-log';

export const ALL_PAGE_PERMISSIONS: readonly PagePermission[] = [
  'dashboard',
  'new-sale',
  'products',
  'manage-products',
  'returns',
  'hold',
  'history',
  'manage-bills',
  'customers',
  'printer',
  'staff',
  'audit-log',
] as const;

export const SALESPERSON_DEFAULT_PERMISSIONS: readonly PagePermission[] = [
  'new-sale',
  'products',
  'returns',
  'hold',
  'history',
  'customers',
] as const;

export const MANAGER_DEFAULT_PERMISSIONS: readonly PagePermission[] = [
  'dashboard',
  'new-sale',
  'products',
  'manage-products',
  'returns',
  'hold',
  'history',
  'manage-bills',
  'customers',
  'printer',
] as const;

export interface PagePermissionMeta {
  key: PagePermission;
  label: string;
  description: string;
  group: 'pos' | 'management';
}

export const PAGE_PERMISSION_CATALOG: readonly PagePermissionMeta[] = [
  {
    key: 'new-sale',
    label: 'New Bill (POS Checkout)',
    description: 'Create retail & wholesale bills and collect counter payments',
    group: 'pos',
  },
  {
    key: 'products',
    label: 'Products (View)',
    description: 'Search products, prices & stock levels',
    group: 'pos',
  },
  {
    key: 'returns',
    label: 'Returns (7-Day)',
    description: 'Look up bills within 7 days and process product returns',
    group: 'pos',
  },
  {
    key: 'hold',
    label: 'Hold Bills',
    description: 'Save, resume, and remove parked hold orders',
    group: 'pos',
  },
  {
    key: 'history',
    label: 'Bill History',
    description: 'View completed bills, reprint receipts & collect due credit',
    group: 'pos',
  },
  {
    key: 'customers',
    label: 'Customers & Credit',
    description: 'Add boutique customers and view or settle credit balances',
    group: 'pos',
  },
  {
    key: 'dashboard',
    label: 'Sales, Profit & Loss & PDF Reports',
    description: 'View daily/custom sales analytics, Cost Profit & Loss & export PDF',
    group: 'management',
  },
  {
    key: 'manage-products',
    label: 'Manage Inventory & Prices',
    description: 'Add, edit, restock, and delete products & cost prices',
    group: 'management',
  },
  {
    key: 'manage-bills',
    label: 'Cancel Bills & Edit Clients',
    description: 'Cancel completed bills (restoring stock) and edit customer info',
    group: 'management',
  },
  {
    key: 'printer',
    label: 'Printer, Bridge & Store Settings',
    description: 'Configure thermal printer queue, Print Bridge & shop address',
    group: 'management',
  },
  {
    key: 'staff',
    label: 'Staff Accounts & Permissions',
    description: 'Create staff logins, promote to Manager, and edit page access',
    group: 'management',
  },
  {
    key: 'audit-log',
    label: 'Audit Log',
    description: 'Inspect sensitive actions: product deletions, stock changes, returns & staff edits',
    group: 'management',
  },
] as const;

export type AccountTier = 'owner' | 'manager' | 'staff';

export type EmploymentStatus = 'active' | 'resigned';
export type SalaryPaymentMethod = 'cash' | 'bank';

export interface AuthUser {
  id: number;
  username: string;
  displayName: string;
  role: UserRole;
  roleLabel: string;
  permissions: PagePermission[];
  active: boolean;
  baseSalary: number;
  commissionRate: number;
  employmentStatus: EmploymentStatus;
  resignedAt: string | null;
  createdAt: string;
}

export interface PayrollEmployeeSummary {
  userId: number;
  username: string;
  displayName: string;
  role: UserRole;
  roleLabel: string;
  active: boolean;
  employmentStatus: EmploymentStatus;
  resignedAt: string | null;
  baseSalary: number;
  commissionRate: number;
  periodFrom: string;
  periodTo: string;
  billsCount: number;
  grossSales: number;
  returnsAmount: number;
  netSales: number;
  commissionEarned: number;
  estimatedTotalPayable: number;
  releasedCountInPeriod: number;
  lastReleasedAt: string | null;
}

export interface SalaryRecord {
  id: number;
  slipNumber: string;
  userId: number | null;
  employeeName: string;
  employeeUsername: string;
  employeeRoleLabel: string;
  employeeStatus: EmploymentStatus;
  payPeriodLabel: string;
  periodFrom: string;
  periodTo: string;
  baseSalary: number;
  billsCount: number;
  grossSales: number;
  returnsAmount: number;
  netSales: number;
  commissionRate: number;
  commissionEarned: number;
  bonus: number;
  deductions: number;
  netPayable: number;
  paymentMethod: SalaryPaymentMethod;
  notes: string;
  releasedById: number | null;
  releasedByName: string;
  releasedAt: string;
}

export interface PayrollEmployeeOption {
  key: string;
  userId: number | null;
  employeeName: string;
  employeeUsername: string;
  employeeRoleLabel: string;
  employeeStatus: EmploymentStatus;
  recordCount: number;
}

export interface SwitchableAccount {
  id: number;
  username: string;
  displayName: string;
  role: UserRole;
  roleLabel: string;
  accountTier: AccountTier;
}

export function getAccountTier(
  user: Pick<AuthUser, 'role' | 'roleLabel'> | null | undefined
): AccountTier {
  if (!user) return 'staff';
  if (user.role === 'admin') return 'owner';
  const label = String(user.roleLabel || '').toLowerCase();
  if (label.includes('owner') || label.includes('admin')) return 'owner';
  if (label.includes('manager')) return 'manager';
  return 'staff';
}

export function getAccountTierLabel(tier: AccountTier): string {
  if (tier === 'owner') return 'Owner';
  if (tier === 'manager') return 'Manager';
  return 'Staff';
}

export function canViewWholesalePrice(
  user: Pick<AuthUser, 'role' | 'roleLabel'> | null | undefined
): boolean {
  const tier = getAccountTier(user);
  return tier === 'owner' || tier === 'manager';
}

export interface SalespersonOption {
  id: number;
  displayName: string;
  username: string;
  roleLabel: string;
}

export interface StoreSettings {
  storeName: string;
  tagline: string;
  address: string;
  phone: string;
  currencySymbol: string;
  defaultPaperWidth: PaperWidth;
  receiptFooter: string;
  printerName: string;
  hasBridgeToken: boolean;
  barcodeScannerEnabled: boolean;
}

export interface Product {
  id: number;
  sku: string;
  name: string;
  category: string;
  size: string;
  color: string;
  rack?: string;
  retailPrice: number;
  wholesalePrice: number;
  costPrice: number;
  stock: number;
  lowStockThreshold: number;
  createdAt: string;
  updatedAt: string;
}

export interface Customer {
  id: number;
  name: string;
  phone: string;
  address: string;
  customerType: PriceTier;
  creditBalance: number;
  createdAt: string;
}

export interface BillItem {
  id?: number;
  productId: number;
  productName: string;
  sku: string;
  size: string;
  color: string;
  rack?: string;
  priceTier: PriceTier;
  unitPrice: number;
  qty: number;
  packed: boolean;
  lineTotal: number;
}

export interface Bill {
  id: number;
  billNumber: string;
  status: BillStatus;
  customerId: number | null;
  customerName: string;
  subTotal: number;
  discount: number;
  labour: number;
  tax: number;
  grandTotal: number;
  paymentMethod: PaymentMethod;
  paidAmount: number;
  creditAmount: number;
  notes: string;
  createdById: number;
  createdByName: string;
  createdAt: string;
  printCount?: number;
  items: BillItem[];
}

export type RefundMethod = 'cash' | 'bank' | 'credit_adjustment';

export interface ReturnItem {
  id?: number;
  billItemId: number;
  productId: number;
  productName: string;
  sku: string;
  size: string;
  color: string;
  rack?: string;
  unitPrice: number;
  qty: number;
  lineTotal: number;
}

export interface ReturnRecord {
  id: number;
  returnNumber: string;
  billId: number;
  billNumber: string;
  customerId: number | null;
  customerName: string;
  refundMethod: RefundMethod;
  refundAmount: number;
  reason: string;
  restockItems: boolean;
  processedById: number;
  processedByName: string;
  createdAt: string;
  items: ReturnItem[];
}

export interface ReturnLookupItem extends BillItem {
  id: number;
  alreadyReturnedQty: number;
  returnableQty: number;
  effectiveUnitPrice: number;
}

export interface ReturnLookupBill extends Omit<Bill, 'items'> {
  daysSinceSale: number;
  daysRemaining: number;
  withinReturnWindow: boolean;
  totalReturnableUnits: number;
  items: ReturnLookupItem[];
}

export interface ReceiptPayload {
  isReturnSlip?: boolean;
  isDuplicate?: boolean;
  originalBillNumber?: string;
  returnReason?: string;
  storeName: string;
  tagline: string;
  address: string;
  phone: string;
  currencySymbol: string;
  receiptFooter: string;
  billNumber: string;
  createdAt: string;
  customerName: string;
  cashierName: string;
  paymentMethod: PaymentMethod | RefundMethod;
  subTotal: number;
  discount: number;
  labour: number;
  tax: number;
  grandTotal: number;
  paidAmount: number;
  creditAmount: number;
  items: Array<{
    name: string;
    sku: string;
    size: string;
    color: string;
    rack?: string;
    priceTier: PriceTier;
    unitPrice: number;
    qty: number;
    lineTotal: number;
  }>;
}

export interface PrintJob {
  id: number;
  billId: number | null;
  billNumber: string;
  paperWidth: PaperWidth;
  status: PrintJobStatus;
  payload: ReceiptPayload;
  requestedBy: string;
  errorMessage: string | null;
  createdAt: string;
  printedAt: string | null;
}

export interface MonthlyPoint {
  monthIndex: number;
  label: string;
  totalSale: number;
  billsCount: number;
}

export interface TopProductStat {
  productId: number;
  productName: string;
  sku: string;
  rack?: string;
  size: string;
  color: string;
  qtySold: number;
  revenue: number;
}

export interface ProfitLossBucket {
  grossRevenue: number;
  returnsRefund: number;
  netRevenue: number;
  costValue: number;
  profitOrLoss: number;
  marginPercent: number;
  unitsSold: number;
}

export interface AnalyticsReport {
  from: string;
  to: string;
  year: number;
  salespersonId: number | null;
  salespersonName: string | null;
  salespeople: SalespersonOption[];
  summary: {
    billsCount: number;
    grossSale: number;
    totalDiscount: number;
    totalSale: number;
    returnsCount: number;
    totalReturns: number;
    netSaleAfterReturns: number;
    inventoryValue: number;
    bankSale: number;
    cashSale: number;
    creditSale: number;
    retailSale: number;
    wholesaleSale: number;
    totalItemsSold: number;
  };
  profitLoss: {
    retail: ProfitLossBucket;
    wholesale: ProfitLossBucket;
    total: ProfitLossBucket;
  };
  monthly: MonthlyPoint[];
  bills: Bill[];
  topProducts: TopProductStat[];
}

export type AuditLogAction =
  | 'product_deleted'
  | 'stock_adjusted'
  | 'product_updated'
  | 'bill_returned'
  | 'bill_cancelled'
  | 'credit_settled'
  | 'staff_created'
  | 'staff_updated'
  | 'staff_resigned'
  | 'staff_deleted'
  | 'salary_released'
  | 'settings_updated';

export interface AuditLogEntry {
  id: number;
  action: AuditLogAction | string;
  entityType: string;
  entityId: string;
  entityLabel: string;
  details: string;
  actorId: number | null;
  actorUsername: string;
  actorName: string;
  actorRole: string;
  createdAt: string;
}

export const VELVORA_LOGO_PATH = '/assets/aistudio/velvora-mark_82803823.svg';
