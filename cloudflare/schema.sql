-- VelVora POS — Cloudflare D1 (SQLite) Database Schema
-- Run via CLI:
--   npx wrangler d1 execute velvora-pos-db --remote --file=./cloudflare/schema.sql
-- Or paste into Cloudflare Dashboard -> Storage & Databases -> D1 -> Console

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'salesperson')),
  role_label TEXT NOT NULL DEFAULT '',
  permissions_json TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  base_salary REAL NOT NULL DEFAULT 0,
  commission_rate REAL NOT NULL DEFAULT 0,
  employment_status TEXT NOT NULL DEFAULT 'active',
  resigned_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sku TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  size TEXT NOT NULL,
  color TEXT NOT NULL,
  rack TEXT NOT NULL DEFAULT '',
  retail_price REAL NOT NULL CHECK (retail_price >= 0),
  wholesale_price REAL NOT NULL CHECK (wholesale_price >= 0),
  cost_price REAL NOT NULL DEFAULT 0 CHECK (cost_price >= 0),
  stock INTEGER NOT NULL DEFAULT 0,
  low_stock_threshold INTEGER NOT NULL DEFAULT 5,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  customer_type TEXT NOT NULL DEFAULT 'retail' CHECK (customer_type IN ('retail', 'wholesale')),
  credit_balance REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS bills (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bill_number TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('completed', 'hold', 'cancelled')),
  customer_id INTEGER,
  customer_name TEXT NOT NULL DEFAULT 'Walking Customer',
  sub_total REAL NOT NULL DEFAULT 0,
  discount REAL NOT NULL DEFAULT 0,
  labour REAL NOT NULL DEFAULT 0,
  tax REAL NOT NULL DEFAULT 0,
  grand_total REAL NOT NULL DEFAULT 0,
  payment_method TEXT NOT NULL DEFAULT 'cash' CHECK (payment_method IN ('cash', 'bank', 'credit', 'split')),
  paid_amount REAL NOT NULL DEFAULT 0,
  credit_amount REAL NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '',
  print_count INTEGER NOT NULL DEFAULT 0,
  created_by_id INTEGER NOT NULL,
  created_by_name TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS bill_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bill_id INTEGER NOT NULL,
  product_id INTEGER,
  product_name TEXT NOT NULL,
  sku TEXT NOT NULL,
  size TEXT NOT NULL,
  color TEXT NOT NULL,
  rack TEXT NOT NULL DEFAULT '',
  price_tier TEXT NOT NULL CHECK (price_tier IN ('retail', 'wholesale')),
  unit_price REAL NOT NULL,
  cost_price REAL NOT NULL DEFAULT 0,
  qty INTEGER NOT NULL CHECK (qty > 0),
  packed INTEGER NOT NULL DEFAULT 0,
  line_total REAL NOT NULL,
  FOREIGN KEY (bill_id) REFERENCES bills(id) ON DELETE CASCADE,
  FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS print_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bill_id INTEGER,
  bill_number TEXT NOT NULL,
  paper_width TEXT NOT NULL DEFAULT '80mm' CHECK (paper_width IN ('58mm', '80mm')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'printing', 'printed', 'failed')),
  payload_json TEXT NOT NULL,
  requested_by TEXT NOT NULL,
  error_message TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  printed_at TEXT,
  FOREIGN KEY (bill_id) REFERENCES bills(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS returns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  return_number TEXT NOT NULL UNIQUE,
  bill_id INTEGER NOT NULL,
  bill_number TEXT NOT NULL,
  customer_id INTEGER,
  customer_name TEXT NOT NULL DEFAULT 'Walking Customer',
  refund_method TEXT NOT NULL DEFAULT 'cash' CHECK (refund_method IN ('cash', 'bank', 'credit_adjustment')),
  refund_amount REAL NOT NULL DEFAULT 0 CHECK (refund_amount >= 0),
  reason TEXT NOT NULL DEFAULT '',
  restock_items INTEGER NOT NULL DEFAULT 1,
  processed_by_id INTEGER NOT NULL,
  processed_by_name TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (bill_id) REFERENCES bills(id) ON DELETE CASCADE,
  FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS return_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  return_id INTEGER NOT NULL,
  bill_item_id INTEGER NOT NULL,
  product_id INTEGER,
  product_name TEXT NOT NULL,
  sku TEXT NOT NULL,
  size TEXT NOT NULL,
  color TEXT NOT NULL,
  rack TEXT NOT NULL DEFAULT '',
  price_tier TEXT NOT NULL DEFAULT 'retail',
  unit_price REAL NOT NULL,
  cost_price REAL NOT NULL DEFAULT 0,
  qty INTEGER NOT NULL CHECK (qty > 0),
  line_total REAL NOT NULL,
  FOREIGN KEY (return_id) REFERENCES returns(id) ON DELETE CASCADE,
  FOREIGN KEY (bill_item_id) REFERENCES bill_items(id) ON DELETE CASCADE,
  FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  store_name TEXT NOT NULL,
  tagline TEXT NOT NULL,
  address TEXT NOT NULL,
  phone TEXT NOT NULL,
  currency_symbol TEXT NOT NULL,
  default_paper_width TEXT NOT NULL CHECK (default_paper_width IN ('58mm', '80mm')),
  receipt_footer TEXT NOT NULL,
  printer_name TEXT NOT NULL,
  bridge_token_hash TEXT,
  barcode_scanner_enabled INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL DEFAULT '',
  entity_label TEXT NOT NULL DEFAULT '',
  details TEXT NOT NULL DEFAULT '',
  actor_id INTEGER,
  actor_username TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  actor_role TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS server_keys (
  key_name TEXT PRIMARY KEY,
  key_value TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS salary_records (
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
);

CREATE INDEX IF NOT EXISTS idx_bills_created_at ON bills(created_at);
CREATE INDEX IF NOT EXISTS idx_bills_status ON bills(status);
CREATE INDEX IF NOT EXISTS idx_print_jobs_status ON print_jobs(status);
CREATE INDEX IF NOT EXISTS idx_returns_bill_id ON returns(bill_id);
CREATE INDEX IF NOT EXISTS idx_returns_created_at ON returns(created_at);
CREATE INDEX IF NOT EXISTS idx_return_items_bill_item_id ON return_items(bill_item_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON audit_logs(action);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor_username ON audit_logs(actor_username);
CREATE INDEX IF NOT EXISTS idx_salary_records_user_id ON salary_records(user_id);
CREATE INDEX IF NOT EXISTS idx_salary_records_username ON salary_records(employee_username);
CREATE INDEX IF NOT EXISTS idx_salary_records_released_at ON salary_records(released_at);
-- Speed: loading bill/return line items by parent id
CREATE INDEX IF NOT EXISTS idx_bill_items_bill_id ON bill_items(bill_id);
CREATE INDEX IF NOT EXISTS idx_return_items_return_id ON return_items(return_id);

INSERT OR IGNORE INTO settings (
  id, store_name, tagline, address, phone,
  currency_symbol, default_paper_width, receipt_footer,
  printer_name, bridge_token_hash, barcode_scanner_enabled
) VALUES (
  1,
  'VelVora',
  'Ladies Undergarments Boutique',
  'Shop# 04 Rasheed Market, Quaid-e-Azam Road, Mailsi',
  '+92 326 966 9432',
  'Rs.',
  '80mm',
  'Thank you for shopping at VelVora. Return or exchange within 7 days with receipt.',
  'Counter Thermal 80mm',
  NULL,
  0
);
