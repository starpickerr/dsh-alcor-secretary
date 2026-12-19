"""Save SMTP settings per mailbox and submit messages using its saved credential."""

import smtplib
import ssl
from email.headerregistry import Address
from email.errors import HeaderParseError
from email.message import EmailMessage
from email.utils import formatdate, make_msgid

from .hosts import normalize_imap_host
from .imap import EmailError


def smtp_settings(row):
    host = row.get("smtp_host", "")
    port = row.get("smtp_port", 465)
    security = row.get("smtp_security", "tls")
    if not isinstance(host, str) or type(port) is not int or not 1 <= port <= 65535 or security not in ("tls", "starttls"):
        raise ValueError("SMTP 连接参数无效")
    try:
        host = normalize_imap_host(host) if host else ""
    except ValueError:
        raise ValueError("请填写有效的 SMTP 服务器名称") from None
    return {"smtp_host": host, "smtp_port": port, "smtp_security": security}


def _address(value):
    if not isinstance(value, str) or len(value) > 320 or any(ord(c) < 32 or ord(c) == 127 for c in value):
        raise EmailError("请填写有效的邮箱地址", code="invalid_message")
    try:
        address = Address(addr_spec=value)
        if address.username and address.domain:
            return address.addr_spec
    except (ValueError, IndexError, HeaderParseError):
        pass
    raise EmailError("请填写有效的邮箱地址", code="invalid_message")


def submit(row, to, subject, body, cancel_event):
    if not row.get("smtp_host"):
        raise EmailError("请在邮箱设置中填写 SMTP 服务器后发信", code="smtp_unconfigured")
    if not isinstance(to, list) or not 1 <= len(to) <= 100:
        raise EmailError("请提供 1 至 100 个收件人地址", code="invalid_message")
    recipients = list(dict.fromkeys(_address(address) for address in to))
    if (not isinstance(subject, str) or not subject.strip() or len(subject) > 998
            or any(ord(c) < 32 or ord(c) == 127 for c in subject)
            or not isinstance(body, str) or not body.strip() or len(body) > 2_000_000):
        raise EmailError("邮件主题或正文无效", code="invalid_message")
    sender = _address(row["user"])
    msg = EmailMessage()
    msg["From"], msg["To"], msg["Subject"] = sender, ", ".join(recipients), subject
    msg["Message-ID"], msg["Date"] = make_msgid(domain=sender.rsplit("@", 1)[1]), formatdate(localtime=True)
    msg.set_content(body)
    context = ssl.create_default_context()
    client = None
    submitting = False
    try:
        endpoint = (row["smtp_host"], row["smtp_port"])
        if row["smtp_security"] == "tls":
            client = smtplib.SMTP_SSL(*endpoint, timeout=30, context=context)
        else:
            client = smtplib.SMTP(*endpoint, timeout=30)
            client.starttls(context=context)
        client.login(row["user"], row["password"])
        if cancel_event and cancel_event.is_set():
            raise EmailError("发信操作已取消", code="cancelled")
        submitting = True
        refused = client.send_message(msg, from_addr=sender, to_addrs=recipients)
    except smtplib.SMTPAuthenticationError:
        raise EmailError("SMTP 登录被拒绝", code="smtp_auth_failed") from None
    except (smtplib.SMTPRecipientsRefused, smtplib.SMTPResponseException, smtplib.SMTPNotSupportedError):
        raise EmailError("SMTP 服务器拒绝本次请求", code="smtp_rejected") from None
    except OSError:
        code = "send_unknown" if submitting else "smtp_connection_failed"
        raise EmailError("无法确认发信结果" if submitting else "SMTP 连接失败", code=code) from None
    finally:
        if client is not None:
            try:
                client.quit()
            except OSError:
                pass
            finally:
                client.close()
    return {"message_id": str(msg["Message-ID"]), "accepted": [r for r in recipients if r not in refused],
            "refused": list(refused)}
