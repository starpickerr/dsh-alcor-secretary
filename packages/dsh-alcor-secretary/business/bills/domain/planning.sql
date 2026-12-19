-- Append-only local planning revisions. No FK into actual transactions: a
-- forecast is not a charge, and archiving a plan never mutates its evidence.
CREATE TABLE IF NOT EXISTS bill_plan_versions (
    plan_kind TEXT NOT NULL CHECK(plan_kind IN ('budget','subscription')),
    plan_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    document TEXT NOT NULL,
    PRIMARY KEY(plan_kind,plan_id,revision)
);
CREATE TABLE IF NOT EXISTS bill_plan_reviews (
    evidence TEXT PRIMARY KEY,
    topic TEXT NOT NULL,
    decision TEXT NOT NULL CHECK(decision IN ('reviewed','ignore','mute')),
    reviewed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS bill_plan_muted ON bill_plan_reviews(topic,decision);
CREATE TABLE IF NOT EXISTS bill_plan_receipts (
    operation TEXT PRIMARY KEY,
    digest TEXT NOT NULL,
    result TEXT NOT NULL
);
