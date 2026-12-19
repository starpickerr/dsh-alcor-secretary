"""Owner-initiated relations use the same per-account entity as the briefing."""

from datetime import datetime
import hashlib
import json
from uuid import UUID

from business.briefing.domain.actions import entity_key


def _digest(parts):
    encoded = json.dumps(parts, ensure_ascii=False, separators=(",", ":")).encode()
    return hashlib.sha256(encoded).hexdigest()


def invoice_source(worker, ledger_id):
    row = worker.meta.execute(
        "SELECT document FROM settings WHERE key=?", ("mail-invoice-source:" + ledger_id,)
    ).fetchone()
    return json.loads(row[0]) if row else None


def _invoice(worker, message, command):
    identity = _digest([message["account_id"], message["source_id"]])
    mapping = "mail-invoice:" + identity
    row = worker.meta.execute("SELECT document FROM settings WHERE key=?", (mapping,)).fetchone()
    ledger_id = json.loads(row[0]) if row else str(UUID(identity[:32], version=4))
    existing = worker.bills.get_ledger(ledger_id)
    if command.get("kind") != "invoice":
        return ledger_id if existing else None
    if not existing:
        if command.get("operation") == "link":
            ledger_id = command["target_id"]
            if worker.bills.get_ledger(ledger_id) is None:
                raise ValueError("关联的账单已不存在。")
        elif command.get("operation") == "create":
            # The ledger id survives a crash between inserting the entry and saving the return link.
            worker.bills.create_ledger(
                dict(command["payload"], id=ledger_id), idempotency_key="mail:" + identity
            )
        else:
            raise ValueError("请确认保存或选择已有账单。")
    source = {key: message[key] for key in ("mailbox", "account_id", "source_id")}
    with worker.meta:
        worker.meta.execute(
            "INSERT OR REPLACE INTO settings VALUES (?,?)", (mapping, json.dumps(ledger_id))
        )
        worker.meta.execute(
            "INSERT OR IGNORE INTO settings VALUES (?,?)",
            ("mail-invoice-source:" + ledger_id, json.dumps(source)),
        )
    return ledger_id


def relation(worker, message, command):
    if message.get("source") != "email" or not all(
        message.get(k) for k in ("mailbox", "account_id", "source_id")
    ):
        raise ValueError("邮件标识不完整。")
    service = worker.briefing
    actions = service.actions
    key = entity_key(message)
    alias = "mail:" + _digest(key)
    kind = command.get("kind")
    with service.store._conn() as db:
        related = db.execute(
            """SELECT i.item_id, b.briefing_id FROM briefing_entity_items i
            LEFT JOIN briefing_items b ON b.id=i.item_id WHERE i.entity_key=?
            ORDER BY b.occurred_at DESC LIMIT 1""",
            (key,),
        ).fetchone()
        prior = actions._receipt(db, key, kind) if kind in ("todo", "calendar") else None
    if kind in ("todo", "calendar"):
        op = command.get("operation")
        if op not in ("link", "create", "confirm_update"):
            raise ValueError("不支持的关联操作。")
        if op == "confirm_update" and (
            kind != "calendar"
            or not command.get("confirmed")
            or not prior
            or not prior["target_id"]
            or prior["target_id"] != command.get("target_id")
        ):
            raise ValueError("请先确认需要更新的原日程。")
        if op == "confirm_update":
            current = prior.get("business") or {}
            if (
                not current
                or current.get("unresolved")
                or any(
                    command.get("expected_" + field) != current.get(field)
                    for field in ("start_at", "end_at")
                )
            ):
                raise ValueError("原日程已变化或不可用，请刷新邮件后重新核对。")
        if not (op == "create" and prior and prior["target_id"]):
            fields = {}
            if kind == "calendar" and op != "link":
                for field in ("start_at", "end_at"):
                    fields[field] = command.get(field, "")
                    if not fields[field] or datetime.fromisoformat(fields[field]).tzinfo is None:
                        raise ValueError("请选择带时区的开始和结束时间。")
                if datetime.fromisoformat(fields["end_at"]) <= datetime.fromisoformat(fields["start_at"]):
                    raise ValueError("结束时间须晚于开始时间。")
            # Only explicit decisions create tracking records. Reading or drafting
            # never changes a briefing, or writes an event, task or reminder.
            if not related:
                item = dict(message, id=alias, section="action", payload=fields)
                actions.prepare({"items": [item]})
                item_id = alias
            else:
                item_id = related["item_id"]
            details = {
                k: v
                for k, v in command.items()
                if k in ("kind", "operation", "title", "target_id", "start_at", "end_at")
            }
            receipt = actions.decide(item_id, details, from_mail=True)
            if receipt["state"] != "succeeded":
                raise ValueError(receipt.get("error") or "关联未完成，请核对原记录。")
    result = {
        "invoice": _invoice(worker, message, command),
        "briefing": related["briefing_id"] if related else None,
    }
    with service.store._conn() as db:
        for name in ("todo", "calendar"):
            receipt = actions._receipt(db, key, name)
            if not receipt or not receipt["target_id"]:
                result[name] = None
                continue
            row = receipt.get("business") or {}
            result[name] = {
                "target_id": receipt["target_id"],
                "state": receipt["state"],
                "business": {
                    k: row[k]
                    for k in (
                        "title",
                        "status",
                        "completed",
                        "completed_at",
                        "start_at",
                        "end_at",
                        "unresolved",
                    )
                    if k in row
                },
            }
            if name == "todo" and command.get("open") == "todo" and row and not row.get("unresolved"):
                # The durable briefing id is deliberately independent of the current
                # EventKit revision. Only resolve a live UI handle on explicit open.
                result[name]["view_id"] = (
                    actions.todos.current(receipt["target_id"])["id"]
                    if worker.apple_native
                    else receipt["target_id"]
                )
    return result
