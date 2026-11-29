import Database from 'better-sqlite3';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const DEFAULT_DB_PATH = path.resolve(process.cwd(), 'data', 'velvora-pos.db');

export function openDatabase(): Database.Database {
  const dbPath =
    process.env.DB_PATH && process.env.DB_PATH.trim().length > 0
      ? path.resolve(process.env.DB_PATH.trim())
      : DEFAULT_DB_PATH;

  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  db.exec(`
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
      rack TEXT NOT NULL,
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
      rack TEXT NOT NULL,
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
      rack TEXT NOT NULL,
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

    CREATE INDEX IF NOT EXISTS idx_products_rack ON products(rack);
    CREATE INDEX IF NOT EXISTS idx_bills_created_at ON bills(created_at);
    CREATE INDEX IF NOT EXISTS idx_bill_items_bill_id ON bill_items(bill_id);
    CREATE INDEX IF NOT EXISTS idx_return_items_return_id ON return_items(return_id);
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
  `);

  ensureColumnExists(db, 'users', 'role_label', "TEXT NOT NULL DEFAULT ''");
  ensureColumnExists(db, 'users', 'permissions_json', "TEXT NOT NULL DEFAULT ''");
  ensureColumnExists(db, 'users', 'base_salary', 'REAL NOT NULL DEFAULT 0');
  ensureColumnExists(db, 'users', 'commission_rate', 'REAL NOT NULL DEFAULT 0');
  ensureColumnExists(db, 'users', 'employment_status', "TEXT NOT NULL DEFAULT 'active'");
  ensureColumnExists(db, 'users', 'resigned_at', 'TEXT');
  ensureColumnExists(db, 'bills', 'print_count', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumnExists(db, 'bill_items', 'cost_price', 'REAL NOT NULL DEFAULT 0');
  ensureColumnExists(db, 'return_items', 'cost_price', 'REAL NOT NULL DEFAULT 0');
  ensureColumnExists(db, 'return_items', 'price_tier', "TEXT NOT NULL DEFAULT 'retail'");
  ensureColumnExists(db, 'settings', 'barcode_scanner_enabled', 'INTEGER NOT NULL DEFAULT 0');

  seedInitialData(db);
  return db;
}

export function getOrCreateServerSessionSecret(db: Database.Database): string {
  const existing = db
    .prepare("SELECT key_value FROM server_keys WHERE key_name = 'session_secret'")
    .get() as { key_value: string } | undefined;
  if (existing?.key_value && existing.key_value.length >= 32) {
    return existing.key_value;
  }
  const candidate = crypto.randomBytes(32).toString('hex');
  db.prepare("INSERT OR IGNORE INTO server_keys (key_name, key_value) VALUES ('session_secret', ?)").run(candidate);
  const persisted = db
    .prepare("SELECT key_value FROM server_keys WHERE key_name = 'session_secret'")
    .get() as { key_value: string } | undefined;
  return persisted?.key_value || candidate;
}

function ensureColumnExists(
  db: Database.Database,
  tableName: 'users' | 'bills' | 'bill_items' | 'return_items' | 'settings',
  columnName: string,
  columnDefinition: string
): void {
  const columns = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
  const exists = columns.some((c) => c.name === columnName);
  if (!exists) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnDefinition}`);
  }
}

function seedInitialData(db: Database.Database): void {
  const settingsRow = db.prepare('SELECT id FROM settings WHERE id = 1').get();
  if (!settingsRow) {
    db.prepare(`
      INSERT INTO settings (
        id, store_name, tagline, address, phone,
        currency_symbol, default_paper_width, receipt_footer, printer_name, bridge_token_hash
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
        NULL
      )
    `).run();
  }

  const productCount = (db.prepare('SELECT COUNT(*) as c FROM products').get() as { c: number }).c;
  if (productCount === 0) {
    const insertProduct = db.prepare(`
      INSERT INTO products (
        sku, name, category, size, color, rack,
        retail_price, wholesale_price, cost_price, stock, low_stock_threshold
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const starterProducts: Array<[string, string, string, string, string, string, number, number, number, number, number]> = [
      ['VLV-BR101', 'Velvet Lace Balconette Bra', 'Bras', '34C', 'Burgundy', 'Rack A-01', 1850, 1450, 1050, 28, 6],
      ['VLV-BR102', 'Silk Seamless T-Shirt Bra', 'Bras', '32B', 'Warm Ivory', 'Rack A-02', 1450, 1120, 820, 35, 8],
      ['VLV-BR103', 'Cotton Comfort Non-Wired Bra', 'Bras', '36D', 'Blush Rose', 'Rack A-03', 1150, 880, 620, 42, 10],
      ['VLV-BR104', 'Bridal Push-Up Satin Bra', 'Bras', '34B', 'Champagne', 'Rack A-04', 2200, 1750, 1300, 18, 5],
      ['VLV-BF201', 'Modal Seamless Hipster Brief (Pack of 3)', 'Briefs', 'M', 'Assorted Pastel', 'Rack B-01', 1250, 960, 680, 48, 10],
      ['VLV-BF202', 'High-Waist Cotton Lace Brief', 'Briefs', 'L', 'Noir', 'Rack B-02', 550, 410, 280, 60, 12],
      ['VLV-BF203', 'Soft Bamboo Bikini Brief', 'Briefs', 'S', 'Blush Rose', 'Rack B-03', 480, 360, 240, 52, 10],
      ['VLV-LS301', 'VelVora Signature 2-Piece Lace Set', 'Lingerie Sets', '34C / M', 'Velvet Wine', 'Rack C-01', 3450, 2750, 2100, 16, 4],
      ['VLV-LS302', 'Bridal Pearl Embroidered Set', 'Lingerie Sets', '36C / L', 'Ivory Gold', 'Rack C-02', 4200, 3400, 2600, 12, 4],
      ['VLV-SH401', 'Sculpting High-Waist Tummy Shaper', 'Shapewear', 'L', 'Espresso Nude', 'Rack D-01', 2650, 2100, 1550, 22, 5],
      ['VLV-SH402', 'Seamless Full-Body Slip Shaper', 'Shapewear', 'M', 'Noir', 'Rack D-02', 3100, 2450, 1850, 14, 4],
      ['VLV-SL501', 'Satin Trim Night Gown & Robe', 'Sleepwear', 'Free Size', 'Dusty Rose', 'Rack E-01', 3850, 3050, 2350, 15, 4],
      ['VLV-SL502', 'Breathable Cotton Lounge Cami Set', 'Sleepwear', 'M', 'Soft Ivory', 'Rack E-02', 2400, 1880, 1380, 24, 6],
    ];

    const tx = db.transaction(() => {
      for (const p of starterProducts) {
        insertProduct.run(...p);
      }
    });
    tx();
  }

  const customerCount = (db.prepare('SELECT COUNT(*) as c FROM customers').get() as { c: number }).c;
  if (customerCount === 0) {
    const insertCustomer = db.prepare(`
      INSERT INTO customers (name, phone, address, customer_type, credit_balance)
      VALUES (?, ?, ?, ?, ?)
    `);
    insertCustomer.run('Ayesha Boutique Mailsi', '+92 300 412 8891', 'Main Bazar, Mailsi', 'wholesale', 0);
    insertCustomer.run('Hina Garments & Ladies Point', '+92 321 774 5102', 'Vehari Road, Mailsi', 'wholesale', 0);
    insertCustomer.run('Sana Tariq', '+92 333 619 2044', 'Model Town, Mailsi', 'retail', 0);
  }
}
