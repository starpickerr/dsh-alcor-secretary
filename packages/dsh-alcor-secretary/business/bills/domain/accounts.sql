-- Accounts are optional. A historic ledger account_id may predate this registry.
-- Never synthesize a starting balance or imply access to a bank statement.
CREATE TABLE IF NOT EXISTS bill_accounts (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL COLLATE NOCASE,
    kind TEXT NOT NULL,
    currency TEXT NOT NULL,
    opening_minor INTEGER NOT NULL,
    complete INTEGER NOT NULL CHECK(complete IN (0,1)),
    archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1)),
    revision INTEGER NOT NULL DEFAULT 1,
    UNIQUE(name,currency)
);

-- The ledger is the sole source of principal and settlement amounts.
-- References are opaque receipt IDs, not file paths or copies of attachments.
CREATE TABLE IF NOT EXISTS bill_obligation_details (
    event_id TEXT PRIMARY KEY REFERENCES ledger_entries(event_id) ON DELETE CASCADE,
    due_on TEXT,
    proof_refs TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS bill_by_obligation_kind ON ledger_extensions(kind,event_id)
    WHERE kind IN ('advance','lend','borrow');
