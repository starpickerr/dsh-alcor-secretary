from email.message import EmailMessage
from pathlib import Path
import ssl
from unittest.mock import Mock, patch

import pytest

from email_mcp.dsh_credentials import DshEmailService
from email_mcp.imap import EmailError
from email_mcp.service import EmailService
from test_compatibility import FakeImap

ACCOUNT = dict(id="demo", host="imap.example.test", user="user@example.test", password="test-secret",
               enabled=True, folder="INBOX", port=993)
SMTP = dict(smtp_host="smtp.example.test", smtp_port=587, smtp_security="starttls")


def test_download_exact_part_safely_and_reject_stale_or_other_mailbox(tmp_path):
    msg = EmailMessage()
    msg.set_content("body text")
    for content in [b"hello", b"world"]:
        msg.add_attachment(content, maintype="application", subtype="octet-stream", filename="../合同.pdf")
    imap = FakeImap({11: msg.as_bytes()})
    other = {**ACCOUNT, "id": "other", "user": "other@example.test"}
    service = DshEmailService(tmp_path / "email.db", [ACCOUNT, other], opener=lambda: imap)
    payload = service.fetch_messages("demo")["items"][0]["payload"]
    assert payload["body"] == "body text"
    first, second = payload["attachments"]
    assert first["attachment_id"] != second["attachment_id"]
    for part, content in [(first, b"hello"), (second, b"world")]:
        result = service.download_attachment("demo", part["attachment_id"])
        path = Path(result["path"])
        assert path.name == "合同.pdf" and path.is_relative_to(tmp_path / "attachments")
        assert path.read_bytes() == content and result["size"] == len(content)
    with pytest.raises(ValueError):
        service.download_attachment("other", first["attachment_id"])
    imap.untagged_responses["UIDVALIDITY"] = [b"99"]
    with pytest.raises(ValueError):
        service.download_attachment("demo", first["attachment_id"])
    assert imap.logged_out


@pytest.mark.parametrize("security,port", [("starttls", 587), ("tls", 465)])
def test_send_with_saved_smtp_and_account_credentials(tmp_path, security, port):
    service = EmailService(tmp_path / "email.db")
    saved = service.save_account({**{k: v for k, v in ACCOUNT.items() if k != "id"},
                                  **SMTP, "smtp_security": security, "smtp_port": port})
    mailbox = EmailService(service.db_path).get_account(saved["id"])
    assert mailbox["smtp_host"] == SMTP["smtp_host"]
    assert ACCOUNT["password"] not in str(mailbox)
    smtp = Mock()
    smtp.send_message.return_value = {"bad@example.test": (550, b"private reply")}
    name = "SMTP_SSL" if security == "tls" else "SMTP"
    with patch("smtplib." + name, return_value=smtp) as connect:
        result = service.send_email(saved["id"], ["ok@example.test", "bad@example.test"], "问候", "正文")
    assert connect.call_args.args == ("smtp.example.test", port)
    tls = connect.call_args.kwargs["context"] if security == "tls" else smtp.starttls.call_args.kwargs["context"]
    assert tls.verify_mode == ssl.CERT_REQUIRED and tls.check_hostname
    smtp.login.assert_called_once_with(ACCOUNT["user"], ACCOUNT["password"])
    message = smtp.send_message.call_args.args[0]
    assert str(message["From"]) == ACCOUNT["user"] and str(message["Subject"]) == "问候"
    assert message.get_content().strip() == "正文"
    assert result["accepted"] == ["ok@example.test"] and result["refused"] == ["bad@example.test"]
    assert "private reply" not in str(result)


def test_validate_before_smtp_and_check_enabled_and_resource_scope(tmp_path):
    def account(**changes):
        return DshEmailService(tmp_path / "email.db", [{**ACCOUNT, **changes}])
    args = ("demo", ["ok@example.test"], "hello", "text")
    with patch("smtplib.SMTP_SSL", side_effect=AssertionError("unexpected SMTP")):
        with pytest.raises(EmailError):
            account().send_email(*args)
        configured = account(**SMTP)
        for invalid in (["not-an-address"], ["to@example.test\nBcc: a@b"], []):
            with pytest.raises(ValueError):
                configured.send_email("demo", invalid, "ok", "ok")
        with pytest.raises(ValueError):
            configured.send_email("demo", ["ok@example.test"], "s\nBcc: a@b", "text")
        off = account(enabled=False, **SMTP)
        with pytest.raises(ValueError):
            off.send_email(*args)
        with pytest.raises(ValueError):
            off.download_attachment("demo", "0")
        configured.authorized_resources = [{"kind": "folder", "id": configured.get_account("demo")["source_account_id"]}]
        with pytest.raises(PermissionError):
            configured.send_email(*args)


def test_native_reply_sends_only_reviewed_bytes_without_reading_a_local_path(tmp_path):
    service = DshEmailService(tmp_path / "email.db", [{**ACCOUNT, **SMTP}])
    smtp = Mock()
    smtp.send_message.return_value = {}
    args = ("demo", ["writer@example.test"], "Re: 报告", "请查收。")
    with patch("smtplib.SMTP", return_value=smtp) as connect:
        result = service.send_email(*args, attachments=[{"filename": "摘要.txt", "content": "aGk="}],
                                    in_reply_to="<review@example.test>", thread_root="<topic@example.test>")
        message = smtp.send_message.call_args.args[0]
        assert result["accepted"] == ["writer@example.test"]
        assert message["In-Reply-To"] == "<review@example.test>"
        assert message["References"] == "<topic@example.test> <review@example.test>"
        with pytest.raises(EmailError):
            service.send_email(*args, in_reply_to="<review@example.test>", thread_root="<topic>\nBcc: other@example.test")
        part, = message.iter_attachments()
        assert part.get_filename() == "摘要.txt" and part.get_payload(decode=True) == b"hi"
        for bad in ({"filename": "../../private", "content": "YQ=="}, {"path": "/private/path"},
                    {"filename": "a.txt", "content": "invalid!"}, {"filename": "bad\nheader", "content": "YQ=="}):
            with pytest.raises(EmailError):
                service.send_email(*args, attachments=[bad])
        with pytest.raises(EmailError):
            service.send_email(*args, in_reply_to="<id@example.test>\nBcc: thief@example.test")
        connect.assert_called_once()


def test_native_inbox_preserves_thread_recipients_and_server_flags(tmp_path):
    msg = EmailMessage()
    msg["From"], msg["To"] = "lin@example.test", ACCOUNT["user"]
    msg["References"], msg["Message-Id"] = "<root@example.test>", "<reply@example.test>"
    msg.set_content("合成邮件")

    class Flagged(FakeImap):
        def uid(self, command, *args):
            if command == "FETCH":
                assert args[1] == "(FLAGS BODY.PEEK[])"
                return "OK", [(b"1 (FLAGS (\\Seen \\Answered) BODY[] {n}", msg.as_bytes()), b")"]
            return super().uid(command, *args)

    service = DshEmailService(tmp_path / "email.db", [ACCOUNT], opener=lambda: Flagged({11: msg.as_bytes()}))
    row = service.fetch_messages("demo", limit=50)["items"][0]
    assert row["thread_id"] == "<root@example.test>"
    assert row["payload"]["recipients"] == ACCOUNT["user"]
    assert row["payload"]["unread"] is False and row["payload"]["answered"] is True
