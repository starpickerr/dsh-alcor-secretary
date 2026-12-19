"""SQLite persistence for the bills module.

On construct, the store checks whether the database file exists:
- missing file → create parent dirs, apply schema.sql, log a new database
- existing file → apply schema.sql with IF NOT EXISTS (no-op for current tables)
"""

from __future__ import annotations

import sqlite3
import json
from .finance import EXTRA, unpack, validate_link
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Dict, Iterator, List, Optional

import logging
logger = logging.getLogger('stella.bills')

_SCHEMA_PATH = Path(__file__).with_name("schema.sql")

_LEDGER_SELECT = """
SELECT
    e.id,
    e.amount_minor,
    e.currency,
    e.category,
    e.name,
    e.note,
    e.created_at,
    e.updated_at,
    COALESCE(e.revision, 1) AS revision,
    l.entry_type,
    l.txn_type,
    l.counterparty,
    l.occurred_at,
    l.status,
    l.account_id,
    l.planned_payment_id,
    COALESCE(x.kind,l.entry_type) AS kind, COALESCE(x.channel,'') AS channel,
    COALESCE(x.project,'') AS project, x.original_id,x.to_account_id,x.exclude_budget,x.fixed,
    COALESCE(x.tags,'[]') AS tags, COALESCE(x.splits,'[]') AS splits, x.fx,
    CASE WHEN COALESCE(x.kind,l.entry_type) IN ('expense','income') THEN
      (SELECT coalesce(sum(c.amount_minor),0) FROM ledger_extensions y
         JOIN ledger_entries z ON z.event_id=y.event_id AND z.status='posted'
         JOIN financial_events c ON c.id=y.event_id WHERE y.original_id=e.id)
    ELSE 0 END AS refunded_minor,
    CASE WHEN x.kind IN ('advance','borrow','lend') THEN
      (SELECT coalesce(sum(c.amount_minor),0) FROM ledger_extensions y
         JOIN ledger_entries z ON z.event_id=y.event_id AND z.status='posted'
         JOIN financial_events c ON c.id=y.event_id WHERE y.original_id=e.id)
    ELSE 0 END AS settled_minor
FROM financial_events e
JOIN ledger_entries l ON l.event_id = e.id
LEFT JOIN ledger_extensions x ON x.event_id=e.id
WHERE e.event_type = 'ledger_entry'
"""


def load_schema_sql() -> str:
    return _SCHEMA_PATH.read_text(encoding="utf-8")


def _row_dict(row: sqlite3.Row) -> dict:
    return {key: row[key] for key in row.keys()}


class BillStore:
    """SQLite-backed store. Schema is applied on every open so a new file
    is created automatically, and an existing file is left intact."""

    def __init__(self, db_path: Path):
        self._db_path = Path(db_path)
        self._lock = threading.RLock()
        self._tx = threading.local()
        self.created_new = not self._db_path.exists()
        self._init_db()

    def _init_db(self) -> None:
        self._db_path.parent.mkdir(parents=True, exist_ok=True)
        conn = self._raw_connect()
        try:
            # One atomic DDL unit (executescript implicitly commits before starting).
            scripts = [load_schema_sql()]
            for name in ('accounts.sql','organization.sql','imports.sql','planning.sql'):
                path = _SCHEMA_PATH.with_name(name)
                scripts.append(path.read_text(encoding='utf8'))
            conn.executescript('BEGIN IMMEDIATE;\n'+'\n'.join(scripts))
            columns = {
                row[1]
                for row in conn.execute("PRAGMA table_info(financial_events)").fetchall()
            }
            if "revision" not in columns:
                conn.execute(
                    "ALTER TABLE financial_events ADD COLUMN revision INTEGER NOT NULL DEFAULT 1"
                )
            if 'requires_v2' not in {row[1] for row in conn.execute('PRAGMA table_info(ledger_extensions)')}:
                conn.execute('ALTER TABLE ledger_extensions ADD COLUMN requires_v2 INTEGER NOT NULL DEFAULT 0')
            from .category_rules import seed_categories
            seed_categories(conn)
            conn.execute("INSERT OR IGNORE INTO ledger_versions VALUES (1,datetime('now'))")
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()
        if self.created_new:
            logger.info(f"[BillStore] Created new bills database at {self._db_path}")
        else:
            logger.info(f"[BillStore] Using existing bills database at {self._db_path}")

    def table_names(self) -> set:
        with self._conn() as conn:
            rows = conn.execute(
                "SELECT name FROM sqlite_master WHERE type = 'table'"
            ).fetchall()
            return {row[0] for row in rows}

    def _raw_connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self._db_path), timeout=10)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("PRAGMA journal_mode = WAL")
        return conn

    @contextmanager
    def transaction(self) -> Iterator[sqlite3.Connection]:
        """Run several store calls as one commit. Nested calls join the open transaction."""
        current = getattr(self._tx, "conn", None)
        if current is not None:
            yield current
            return
        with self._lock:
            conn = self._raw_connect()
            self._tx.conn = conn
            try:
                yield conn
                if conn.total_changes and conn.execute("SELECT 1 FROM sqlite_master WHERE name='peer_bill_dirty' AND type='table'").fetchone():
                    from business.peer_bills import flush_outbox
                    # Period notes have a sync identity even before the first UI report.
                    if conn.execute('SELECT 1 FROM peer_bill_dirty LIMIT 1').fetchone():
                        self._materialize(sync_only=True)
                    flush_outbox(conn, self._db_path.parent)
                conn.commit()
            except Exception:
                conn.rollback()
                raise
            finally:
                self._tx.conn = None
                conn.close()

    @contextmanager
    def _conn(self) -> Iterator[sqlite3.Connection]:
        current = getattr(self._tx, "conn", None)
        if current is not None:
            yield current
            return
        with self.transaction() as conn:
            yield conn

    # ------------------------------------------------------------------
    # Ledger
    # ------------------------------------------------------------------

    def get_ledger(self, entry_id: str) -> Optional[dict]:
        with self._conn() as conn:
            row = conn.execute(
                _LEDGER_SELECT + " AND e.id = ?", (entry_id,)
            ).fetchone()
            return unpack(row) if row else None

    def list_ledgers(self) -> List[dict]:
        with self._conn() as conn:
            rows = conn.execute(
                _LEDGER_SELECT + " ORDER BY l.occurred_at ASC, e.id ASC"
            ).fetchall()
            return [unpack(row) for row in rows]

    def range_ledgers(self, start, end, currency=None):
        sql = _LEDGER_SELECT+" AND substr(l.occurred_at,1,10) BETWEEN ? AND ?"
        args = [start,end]
        if currency is not None:
            sql += ' AND e.currency=?'
            args.append(currency)
        with self._conn() as db:
            return [unpack(row) for row in db.execute(sql+' ORDER BY l.occurred_at,e.id',args)]

    @staticmethod
    def _dirty(db, uid):
        db.execute("""INSERT OR IGNORE INTO ledger_dirty_periods
            SELECT CAST(substr(l.occurred_at,1,4) AS INTEGER), CASE WHEN is_year THEN 0 ELSE CAST(substr(l.occurred_at,6,2) AS INTEGER) END, e.currency
            FROM financial_events e JOIN ledger_entries l ON e.id=l.event_id CROSS JOIN (SELECT 0 AS is_year UNION ALL SELECT 1)
            WHERE e.id IN (?,(SELECT original_id FROM ledger_extensions WHERE event_id=?))""",(uid,uid))

    def _write_extension(self, db, entry):
        if 'kind' in entry:
            values = [json.dumps(entry[k],ensure_ascii=False) if k in ('tags','splits','fx') else entry[k] for k in EXTRA]
            was_v2 = db.execute('SELECT requires_v2 FROM ledger_extensions WHERE event_id=?',(entry['id'],)).fetchone()
            extended = bool(entry.get('requires_v2') or was_v2 and was_v2[0] or entry['kind']!=entry['entry_type']
                            or any(entry[k] for k in EXTRA if k!='kind'))
            db.execute("""INSERT OR REPLACE INTO ledger_extensions
                (event_id,kind,channel,project,original_id,to_account_id,exclude_budget,fixed,tags,splits,fx,requires_v2)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""", [entry['id'],*values,extended])
        self._dirty(db,entry['id'])

    def _materialize(self, period_type=None, year=None, month=None, currency=None, *, sync_only=False):
        from .service import BillsService
        with self._conn() as db:
            conditions,params=[],[]
            for key,val in [('year',year),('currency',currency)]:
                if val is not None:
                    conditions.append(key+'=?')
                    params.append(val)
            if period_type=='yearly':
                conditions.append('month=0')
            elif period_type=='monthly':
                conditions.append('month>0')
                if month:
                    conditions.append('month=?')
                    params.append(month)
            query = 'SELECT year,month,currency FROM ledger_dirty_periods'
            if conditions:
                query += ' WHERE '+' AND '.join(conditions)
            if not db.execute(query,params).fetchone():
                return
            if not db.in_transaction:
                db.execute('BEGIN IMMEDIATE')
            for y,m,c in db.execute(query,params).fetchall():
                if sync_only:
                    # Peer protocol only carries statement *notes*. Keep existing
                    # identities unless the final eligible row left the period.
                    exists = db.execute('SELECT 1 FROM period_statements WHERE year=? AND coalesce(month,0)=? AND currency=?',(y,m,c)).fetchone()
                    if exists:
                        lo,hi = (m,m) if m else (1,12)
                        if db.execute("""SELECT 1 FROM ledger_entries l INDEXED BY ledger_by_day
                            JOIN financial_events e ON e.id=l.event_id LEFT JOIN ledger_extensions x ON x.event_id=e.id
                            WHERE substr(l.occurred_at,1,10) BETWEEN ? AND ? AND e.currency=? AND l.status='posted'
                            AND coalesce(x.kind,l.entry_type) IN ('income','expense') LIMIT 1""",
                            (f'{y:04d}-{lo:02d}-01',f'{y:04d}-{hi:02d}-31',c)).fetchone():
                            continue
                db.execute('DELETE FROM ledger_dirty_periods WHERE year=? AND month=? AND currency=?',(y,m,c))
                service = BillsService(self)
                if m:
                    service._rebuild_month(y,m,c)
                else:
                    service._rebuild_year(y,c)

    def insert_ledger(self, entry: dict) -> dict:
        with self._conn() as conn:
            if not conn.in_transaction:
                conn.execute('BEGIN IMMEDIATE')
            validate_link(conn,entry)
            conn.execute(
                """
                INSERT INTO financial_events (
                    id, event_type, amount_minor, currency, category, name, note,
                    created_at, updated_at, revision
                ) VALUES (?, 'ledger_entry', ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    entry["id"],
                    entry["amount_minor"],
                    entry["currency"],
                    entry["category"],
                    entry["name"],
                    entry["note"],
                    entry["created_at"],
                    entry["updated_at"],
                    int(entry.get("revision") or 1),
                ),
            )
            conn.execute(
                """
                INSERT INTO ledger_entries (
                    event_id, entry_type, txn_type, counterparty, occurred_at,
                    status, account_id, planned_payment_id
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    entry["id"],
                    entry["entry_type"],
                    entry["txn_type"],
                    entry["counterparty"],
                    entry["occurred_at"],
                    entry["status"],
                    entry.get("account_id"),
                    entry.get("planned_payment_id"),
                ),
            )
            self._write_extension(conn,entry)
            return self.get_ledger(entry["id"])

    def update_ledger(self, entry: dict) -> Optional[dict]:
        with self._conn() as conn:
            if not conn.in_transaction:
                conn.execute('BEGIN IMMEDIATE')
            validate_link(conn,entry)
            self._dirty(conn,entry['id'])
            cur = conn.execute(
                """
                UPDATE financial_events
                SET amount_minor = ?, currency = ?, category = ?, name = ?,
                    note = ?, updated_at = ?, revision = ?
                WHERE id = ? AND event_type = 'ledger_entry'
                """,
                (
                    entry["amount_minor"],
                    entry["currency"],
                    entry["category"],
                    entry["name"],
                    entry["note"],
                    entry["updated_at"],
                    int(entry.get("revision") or 1),
                    entry["id"],
                ),
            )
            if cur.rowcount == 0:
                return None
            conn.execute(
                """
                UPDATE ledger_entries
                SET entry_type = ?, txn_type = ?, counterparty = ?,
                    occurred_at = ?, status = ?, account_id = ?,
                    planned_payment_id = ?
                WHERE event_id = ?
                """,
                (
                    entry["entry_type"],
                    entry["txn_type"],
                    entry["counterparty"],
                    entry["occurred_at"],
                    entry["status"],
                    entry.get("account_id"),
                    entry.get("planned_payment_id"),
                    entry["id"],
                ),
            )
            self._write_extension(conn,entry)
            return self.get_ledger(entry["id"])

    def delete_ledger(self, entry_id: str) -> bool:
        with self._conn() as conn:
            if conn.execute('SELECT 1 FROM ledger_extensions WHERE original_id=?',(entry_id,)).fetchone():
                raise ValueError('已有退款、还款或结算流水，请先核对关联。')
            self._dirty(conn,entry_id)
            cur = conn.execute(
                "DELETE FROM financial_events WHERE id = ? AND event_type = 'ledger_entry'",
                (entry_id,),
            )
            return cur.rowcount > 0

    # ------------------------------------------------------------------
    # Period statements
    # ------------------------------------------------------------------

    def get_statement(self, statement_id: str) -> Optional[dict]:
        self._materialize()
        with self._conn() as conn:
            row = conn.execute(
                "SELECT * FROM period_statements WHERE id = ?", (statement_id,)
            ).fetchone()
            return _row_dict(row) if row else None

    def get_statement_by_period(
        self,
        period_type: str,
        year: int,
        month: Optional[int],
        currency: str,
    ) -> Optional[dict]:
        self._materialize(period_type,year,month,currency)
        with self._conn() as conn:
            if period_type == "yearly":
                row = conn.execute(
                    """
                    SELECT * FROM period_statements
                    WHERE period_type = 'yearly' AND year = ? AND month IS NULL
                      AND currency = ?
                    """,
                    (year, currency),
                ).fetchone()
            else:
                row = conn.execute(
                    """
                    SELECT * FROM period_statements
                    WHERE period_type = 'monthly' AND year = ? AND month = ?
                      AND currency = ?
                    """,
                    (year, month, currency),
                ).fetchone()
            return _row_dict(row) if row else None

    def list_statements(
        self, period_type: Optional[str] = None, year: Optional[int] = None
    ) -> List[dict]:
        self._materialize(period_type,year)
        clauses = []
        args: list = []
        if period_type:
            clauses.append("period_type = ?")
            args.append(period_type)
        if year is not None:
            clauses.append("year = ?")
            args.append(year)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        with self._conn() as conn:
            rows = conn.execute(
                f"""
                SELECT * FROM period_statements {where}
                ORDER BY year DESC, month DESC
                """,
                args,
            ).fetchall()
            return [_row_dict(row) for row in rows]

    def list_statement_items(self, statement_id: str) -> List[dict]:
        with self._conn() as conn:
            rows = conn.execute(
                """
                SELECT * FROM period_statement_items
                WHERE statement_id = ?
                ORDER BY entry_type ASC, amount_minor DESC, name ASC
                """,
                (statement_id,),
            ).fetchall()
            return [_row_dict(row) for row in rows]

    def upsert_statement(self, statement: dict) -> dict:
        with self._conn() as conn:
            conn.execute(
                """
                INSERT INTO period_statements (
                    id, period_type, year, month, start_at, end_at, currency,
                    income_minor, expense_minor, net_minor, status, note,
                    generated_at, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    start_at = excluded.start_at,
                    end_at = excluded.end_at,
                    income_minor = excluded.income_minor,
                    expense_minor = excluded.expense_minor,
                    net_minor = excluded.net_minor,
                    note = excluded.note,
                    generated_at = excluded.generated_at,
                    updated_at = excluded.updated_at
                """,
                (
                    statement["id"],
                    statement["period_type"],
                    statement["year"],
                    statement["month"],
                    statement["start_at"],
                    statement["end_at"],
                    statement["currency"],
                    statement["income_minor"],
                    statement["expense_minor"],
                    statement["net_minor"],
                    statement["status"],
                    statement["note"],
                    statement["generated_at"],
                    statement["created_at"],
                    statement["updated_at"],
                ),
            )
            return _row_dict(conn.execute('SELECT * FROM period_statements WHERE id=?',(statement['id'],)).fetchone())

    def replace_statement_items(self, statement_id: str, items: List[dict]) -> None:
        with self._conn() as conn:
            conn.execute(
                "DELETE FROM period_statement_items WHERE statement_id = ?",
                (statement_id,),
            )
            conn.executemany(
                """
                INSERT INTO period_statement_items (
                    id, statement_id, category, name, entry_type,
                    amount_minor, entry_count
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                [
                    (
                        item["id"],
                        statement_id,
                        item["category"],
                        item["name"],
                        item["entry_type"],
                        item["amount_minor"],
                        item["entry_count"],
                    )
                    for item in items
                ],
            )

    def delete_statement(self, statement_id: str) -> bool:
        with self._conn() as conn:
            cur = conn.execute(
                "DELETE FROM period_statements WHERE id = ?", (statement_id,)
            )
            return cur.rowcount > 0

    def get_operation_receipt(self, operation_id: str) -> Optional[dict]:
        with self._conn() as conn:
            row = conn.execute(
                """
                SELECT operation_id, method, request_digest, status, result_id,
                       error_code, created_at, updated_at
                FROM plugin_operation_receipts WHERE operation_id = ?
                """,
                (operation_id,),
            ).fetchone()
            return _row_dict(row) if row else None

    def put_operation_receipt(self, receipt: dict) -> None:
        with self._conn() as conn:
            conn.execute(
                """
                INSERT INTO plugin_operation_receipts (
                    operation_id, method, request_digest, status, result_id,
                    error_code, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(operation_id) DO UPDATE SET
                    status=excluded.status,
                    result_id=excluded.result_id,
                    error_code=excluded.error_code,
                    updated_at=excluded.updated_at
                """,
                (
                    receipt["operation_id"],
                    receipt["method"],
                    receipt["request_digest"],
                    receipt["status"],
                    receipt.get("result_id"),
                    receipt.get("error_code"),
                    receipt["created_at"],
                    receipt["updated_at"],
                ),
            )


_store_instances: Dict[str, BillStore] = {}
_store_lock = threading.RLock()


def get_bill_store(db_path: Optional[Path] = None) -> BillStore:
    """Return the bills store for ``db_path``, creating the file if missing.

    Omitting ``db_path`` uses the current identity's bills database under
    the agent workspace (``<workspace>/bills/bills.db`` on a single-agent
    install).
    """
    if db_path is None:
        raise RuntimeError("db_path required in plugin worker")
    key = str(Path(db_path).resolve())
    store = _store_instances.get(key)
    if store is not None:
        return store
    with _store_lock:
        store = _store_instances.get(key)
        if store is None:
            store = BillStore(Path(db_path))
            _store_instances[key] = store
        return store


def clear_bill_store_cache() -> None:
    """Forget cached store objects. Intended for tests."""
    with _store_lock:
        _store_instances.clear()
