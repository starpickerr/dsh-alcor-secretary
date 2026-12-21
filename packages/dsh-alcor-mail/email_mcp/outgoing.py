"""Save SMTP settings per mailbox and submit messages using its saved credential."""

import base64
import binascii
import re
import smtplib
import ssl
from email.headerregistry import Address
from email.errors import HeaderParseError
from email.message import EmailMessage
from email.utils import formatdate, make_msgid

from .hosts import normalize_imap_host
from .imap import EmailError
from .network import ProxyError, ProxySMTP, ProxySMTPSSL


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


def _attach_reviewed_files(msg, files):
    # Accept the exact bytes chosen in the desktop editor. Never resolve a path.
    if not isinstance(files, list) or len(files) > 10:
        raise EmailError("最多添加十个附件", code="invalid_message")
    total = 0
    for item in files:
        if not isinstance(item, dict) or set(item) != {"filename", "content"}:
            raise EmailError("附件格式无效", code="invalid_message")
        name, encoded = item["filename"], item["content"]
        if (not isinstance(name, str) or not name.strip() or name.strip() in (".", "..")
                or len(name) > 240 or re.search(r"[/\\\x00-\x1f\x7f]", name)
                or not isinstance(encoded, str) or len(encoded) > 8 * 1024 * 1024):
            raise EmailError("附件名称或大小无效", code="invalid_message")
        try:
            data = base64.b64decode(encoded, validate=True)
        except (ValueError, binascii.Error):
            raise EmailError("附件内容无效", code="invalid_message") from None
        total += len(data)
        if total > 6 * 1024 * 1024:
            raise EmailError("附件合计不得超过 6 MiB", code="invalid_message")
        msg.add_attachment(data, maintype="application", subtype="octet-stream", filename=name)


def submit(row, to, subject, body, cancel_event, attachments=None, in_reply_to=None, thread_root=None):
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
    if in_reply_to is not None or thread_root is not None:
        references = [in_reply_to] if thread_root is None or thread_root == in_reply_to else [thread_root, in_reply_to]
        if any(not isinstance(value, str) or not re.fullmatch(r"<[^\s<>\x00-\x1f\x7f]{1,900}>", value)
               for value in references):
            raise EmailError("原邮件标识无效", code="invalid_message")
        msg["In-Reply-To"] = in_reply_to
        msg["References"] = " ".join(references)
    msg.set_content(body)
    if attachments is not None:
        _attach_reviewed_files(msg, attachments)
    refused = _smtp_session(row, 30, cancel_event, lambda client:
                            client.send_message(msg, from_addr=sender, to_addrs=recipients))
    return {"message_id": str(msg["Message-ID"]), "accepted": [r for r in recipients if r not in refused],
            "refused": list(refused)}


def check_smtp(row):
    """Authenticate without creating or submitting any message."""
    if not row.get("smtp_host"):
        return "unconfigured"
    try:
        _smtp_session(row, 10)
        return "ready"
    except EmailError as error:
        return "auth_failed" if error.code == "smtp_auth_failed" else "query_failed"


def _smtp_session(row, timeout, cancel_event=None, send=None):
    context = ssl.create_default_context()
    client = None
    submitting = False
    try:
        endpoint = (row["smtp_host"], row["smtp_port"])
        proxy = {"proxy_port": row["proxy_port"]} if "proxy_port" in row else {}
        if row["smtp_security"] == "tls":
            smtp = ProxySMTPSSL if proxy else smtplib.SMTP_SSL
            client = smtp(*endpoint, timeout=timeout, context=context, **proxy)
        else:
            smtp = ProxySMTP if proxy else smtplib.SMTP
            client = smtp(*endpoint, timeout=timeout, **proxy)
            client.starttls(context=context)
        client.login(row["user"], row["password"])
        if not send:
            return
        if cancel_event and cancel_event.is_set():
            raise EmailError("发信操作已取消", code="cancelled")
        submitting = True
        return send(client)
    except ProxyError:
        raise EmailError("无法连接本机代理", code="proxy_failed") from None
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
