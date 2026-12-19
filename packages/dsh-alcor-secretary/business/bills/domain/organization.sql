-- Only organizing metadata. The transaction identity and the sync-visible
-- category string always remain on financial_events.
CREATE TABLE IF NOT EXISTS bill_catalog_versions (version INTEGER PRIMARY KEY);
CREATE TABLE IF NOT EXISTS bill_categories (
    id TEXT PRIMARY KEY,
    entry_type TEXT NOT NULL CHECK(entry_type IN ('income','expense')),
    parent_id TEXT REFERENCES bill_categories(id),
    name TEXT NOT NULL,
    path TEXT NOT NULL,
    sort_order INTEGER NOT NULL,
    icon TEXT NOT NULL,
    color TEXT NOT NULL,
    hidden INTEGER NOT NULL DEFAULT 0,
    revision INTEGER NOT NULL DEFAULT 1,
    retired INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS bill_category_paths ON bill_categories(entry_type, path COLLATE NOCASE) WHERE retired=0;
CREATE TABLE IF NOT EXISTS bill_category_rules (
    id TEXT PRIMARY KEY,
    category TEXT NOT NULL,
    conditions TEXT NOT NULL,
    priority INTEGER NOT NULL,
    enabled INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    retired INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS bill_rule_order ON bill_category_rules(retired, enabled, priority DESC, id);
CREATE TABLE IF NOT EXISTS bill_merchant_preferences (
    merchant TEXT NOT NULL,
    entry_type TEXT NOT NULL,
    category TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (merchant,entry_type)
);
CREATE TABLE IF NOT EXISTS bill_organization_batches (
    batch_id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    updated INTEGER NOT NULL,
    changes TEXT NOT NULL,
    undone INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS bill_organization_receipts (
    operation_id TEXT PRIMARY KEY,
    request_digest TEXT NOT NULL,
    result TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS bill_catalog_changes (
    change_id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    document TEXT NOT NULL,
    undone INTEGER NOT NULL DEFAULT 0
);
