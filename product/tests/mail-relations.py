"""Mailbox and briefing share a durable source identity. No real accounts or Apple writes."""

from datetime import datetime
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "packages/dsh-alcor-secretary"))
from business.worker import Business
from business.briefing.domain.actions import entity_key

MAIL = dict(
    source="email",
    account_id="imap-example",
    mailbox="a",
    source_id="<report@school.test>",
    title="合成课程报告",
    occurred_at="2026-12-12T09:00:00+08:00",
    thread_id="",
)


class MailLinks(unittest.TestCase):
    def setUp(self):
        home = tempfile.TemporaryDirectory()
        self.addCleanup(home.cleanup)
        self.app = Business(home.name)

    def link(self, message=MAIL, **command):
        return self.app.mail_relation(message, command)

    def test_mail_and_briefing_share_one_task_including_later_replies(self):
        self.assertIsNone(self.link()["todo"])
        first = self.link(kind="todo", operation="create", title="合成课程报告")
        identity = first["todo"]["target_id"]
        self.assertTrue(identity)
        self.assertEqual(self.link(open="todo")["todo"]["view_id"], identity)
        self.assertEqual(identity, self.link(kind="todo", operation="create")["todo"]["target_id"])
        reply = dict(MAIL, source_id="<new@school.test>", thread_id=MAIL["source_id"])
        self.assertEqual(self.link(reply)["todo"]["target_id"], identity)
        self.assertIsNone(self.link(dict(MAIL, account_id="other"))["todo"])
        snapshot = dict(MAIL, id="briefing-row", section="action")
        self.app.briefing.actions.prepare({"items": [snapshot]})
        receipt = self.app.briefing.actions.view([snapshot])[snapshot["id"]]["todo"]
        self.assertEqual(receipt["target_id"], identity)
        self.assertEqual(receipt["entity_key"], entity_key(MAIL))
        self.assertEqual(len(self.app.tasks.list_todos()), 1)

    def test_calendar_requires_exact_confirmation_and_updates_in_place(self):
        created = self.link(
            kind="calendar",
            operation="create",
            title="合成讨论",
            start_at="2026-12-17T10:00:00+08:00",
            end_at="2026-12-17T11:00:00+08:00",
        )
        target = created["calendar"]["target_id"]
        self.assertEqual(self.link()["calendar"]["target_id"], target)
        command = dict(
            kind="calendar",
            operation="confirm_update",
            start_at="2026-12-17T11:00:00+08:00",
            end_at="2026-12-17T12:00:00+08:00",
        )
        with self.assertRaises(ValueError):
            self.link(**command)
        with self.assertRaisesRegex(ValueError, "已变化"):
            self.link(**command, target_id=target, confirmed=True, expected_start_at="stale")
        updated = self.link(
            **command,
            target_id=target,
            confirmed=True,
            expected_start_at=created["calendar"]["business"]["start_at"],
            expected_end_at=created["calendar"]["business"]["end_at"],
        )
        self.assertEqual(updated["calendar"]["target_id"], target)
        self.assertEqual(
            datetime.fromisoformat(updated["calendar"]["business"]["start_at"]),
            datetime.fromisoformat(command["start_at"]),
        )
        self.assertEqual(len(self.app.calendar.list_events()), 1)

    def test_next_briefing_never_applies_a_meeting_proposal_without_confirmation(self):
        original = dict(start_at="2026-12-17T10:00:00+08:00", end_at="2026-12-17T11:00:00+08:00")
        calendar = self.link(kind="calendar", operation="create", title="合成讨论", **original)["calendar"]
        proposal = dict(
            MAIL,
            source_id="<proposal@school.test>",
            thread_id=MAIL["source_id"],
            occurred_at="2026-12-13T10:20:00+08:00",
            id="offer",
            section="action",
            payload=dict(start_at="2026-12-17T15:00:00+08:00", end_at="2026-12-17T16:00:00+08:00"),
        )
        self.app.briefing.actions.sync({"items": [proposal]}, "calendar")
        pending = self.link()["calendar"]
        self.assertEqual(pending["state"], "conflict")
        self.assertEqual(pending["business"]["start_at"], calendar["business"]["start_at"])
        # The owner may choose a different time from the suggestion and open
        # the editor from the earlier message of the same conversation.
        chosen = dict(start_at="2026-12-17T13:00:00+08:00", end_at="2026-12-17T14:00:00+08:00")
        confirmed = self.link(
            kind="calendar",
            operation="confirm_update",
            confirmed=True,
            target_id=calendar["target_id"],
            expected_start_at=calendar["business"]["start_at"],
            expected_end_at=calendar["business"]["end_at"],
            **chosen,
        )["calendar"]
        self.assertEqual(confirmed["target_id"], calendar["target_id"])
        self.assertEqual(
            datetime.fromisoformat(confirmed["business"]["start_at"]),
            datetime.fromisoformat(chosen["start_at"]),
        )
        self.assertEqual(len(self.app.calendar.list_events()), 1)

    def test_invoice_requires_save_and_reuses_the_same_ledger(self):
        self.assertFalse(self.link()["invoice"])
        payload = dict(
            name="测试机票",
            currency="CNY",
            amount_minor=7300,
            entry_type="expense",
            occurred_at=MAIL["occurred_at"],
        )
        result = self.link(kind="invoice", operation="create", payload=payload)
        key = result["invoice"]
        self.assertEqual(key, self.link(kind="invoice", operation="create", payload=payload)["invoice"])
        self.assertEqual(len(self.app.bills.list_ledger(2026, 12)), 1)
        self.assertEqual(self.app.mail_invoice_source(key)["source_id"], MAIL["source_id"])
        self.assertEqual(self.app.bills.get_ledger(key)["name"], "测试机票")
        self.assertFalse(self.link(dict(MAIL, source_id="different"))["invoice"])


if __name__ == "__main__":
    unittest.main()
