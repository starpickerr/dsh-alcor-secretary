-- Device-local receipts: no file contents, credentials or real full paths. External
-- ownership stays in the existing peer-compatible bill_import_sources table.
CREATE TABLE IF NOT EXISTS bill_import_batches (
    batch_id TEXT PRIMARY KEY, created_at TEXT NOT NULL, files TEXT NOT NULL,
    raw_count INTEGER NOT NULL, imported INTEGER NOT NULL, duplicates INTEGER NOT NULL,
    skipped INTEGER NOT NULL, refunds INTEGER NOT NULL, status TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS bill_batch_time ON bill_import_batches(created_at DESC);
CREATE TABLE IF NOT EXISTS bill_import_rows (
    review_id TEXT PRIMARY KEY,
    batch_id TEXT NOT NULL REFERENCES bill_import_batches(batch_id),
    file TEXT NOT NULL, row INTEGER NOT NULL, kind TEXT NOT NULL,
    state TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '',
    external_key TEXT, original_key TEXT, entry_id TEXT, revision INTEGER,
    candidates TEXT NOT NULL DEFAULT '[]', payload TEXT NOT NULL DEFAULT '{}',
    before_change TEXT, target_id TEXT, digest TEXT, source TEXT NOT NULL,
    owns_entry INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS bill_batch_rows ON bill_import_rows(batch_id);
CREATE INDEX IF NOT EXISTS bill_batch_review ON bill_import_rows(state,original_key);
CREATE INDEX IF NOT EXISTS bill_batch_entry ON bill_import_rows(entry_id);
CREATE INDEX IF NOT EXISTS bill_batch_external ON bill_import_rows(external_key);
CREATE INDEX IF NOT EXISTS bill_batch_owner ON bill_import_sources(ledger_id);
CREATE INDEX IF NOT EXISTS bill_batch_multimatch ON ledger_entries(occurred_at,entry_type);
CREATE INDEX IF NOT EXISTS bill_import_near_time ON ledger_entries(unixepoch(occurred_at),entry_type) WHERE status='posted';
CREATE TABLE IF NOT EXISTS bill_reconcile_operations (
    id TEXT PRIMARY KEY, digest TEXT NOT NULL, result TEXT NOT NULL
);
