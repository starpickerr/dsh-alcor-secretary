-- Private to one Profile. Plaintext is stored once; index, delivery and usage rows contain no prose.
BEGIN IMMEDIATE;
CREATE TABLE IF NOT EXISTS preferences(singleton INTEGER PRIMARY KEY CHECK(singleton=1),document TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS memories(
    id TEXT PRIMARY KEY, workspace TEXT NOT NULL, scope TEXT NOT NULL, type TEXT NOT NULL,
    text TEXT NOT NULL, fingerprint TEXT NOT NULL, key TEXT NOT NULL, source TEXT NOT NULL,
    sourceId TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('confirmed','inferred','conflict')),
    createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL, expiresAt TEXT, pinned INTEGER NOT NULL,
    version INTEGER NOT NULL, UNIQUE(workspace,scope,type,fingerprint)
);
CREATE INDEX IF NOT EXISTS memories_subject ON memories(workspace,scope,type,key);
CREATE INDEX IF NOT EXISTS preference_recall ON memories(workspace,scope,type,status,pinned DESC,updatedAt DESC);
CREATE INDEX IF NOT EXISTS memories_page ON memories(workspace,pinned DESC,updatedAt DESC,id);
CREATE INDEX IF NOT EXISTS memories_expiry ON memories(workspace,expiresAt) WHERE expiresAt IS NOT NULL;
CREATE TABLE IF NOT EXISTS terms(
    memory TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
    term BLOB NOT NULL, workspace TEXT NOT NULL, scope TEXT NOT NULL,
    PRIMARY KEY(memory,term)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS term_lookup ON terms(workspace,scope,term);
CREATE TABLE IF NOT EXISTS deliveries(
    memory TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
    session TEXT NOT NULL, version INTEGER NOT NULL, at TEXT NOT NULL,
    PRIMARY KEY(memory,session)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS activity(
    seq INTEGER PRIMARY KEY, workspace TEXT NOT NULL, at TEXT NOT NULL, action TEXT NOT NULL,
    bucket TEXT NOT NULL, count INTEGER NOT NULL, estimatedTokens INTEGER NOT NULL,
    actualTokens INTEGER, modelCalls INTEGER NOT NULL, cacheHits INTEGER NOT NULL,
    actualInputTokens INTEGER, actualOutputTokens INTEGER
);
CREATE INDEX IF NOT EXISTS activity_recent ON activity(workspace,seq DESC);
CREATE TABLE IF NOT EXISTS measurements(
    workspace TEXT NOT NULL, bucket TEXT NOT NULL, count INTEGER NOT NULL,
    estimatedTokens INTEGER NOT NULL, actualTokens INTEGER, modelCalls INTEGER NOT NULL,
    cacheHits INTEGER NOT NULL, actualInputTokens INTEGER,
    actualOutputTokens INTEGER, PRIMARY KEY(workspace,bucket)
) WITHOUT ROWID;
PRAGMA user_version=2;
COMMIT;
