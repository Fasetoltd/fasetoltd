-- Speed indexes for loading bill / return line items. Safe to run more than once.
-- Apply with: npx wrangler d1 execute velvora-pos-db --remote --file=cloudflare/migrations/0001_speed_indexes.sql
CREATE INDEX IF NOT EXISTS idx_bill_items_bill_id ON bill_items(bill_id);
CREATE INDEX IF NOT EXISTS idx_return_items_return_id ON return_items(return_id);
