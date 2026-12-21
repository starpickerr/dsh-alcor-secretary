"""Local-only routing tests. No external mail server or account required."""
from contextlib import contextmanager
from socketserver import StreamRequestHandler, TCPServer
from threading import Thread
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from email_mcp.dsh_credentials import DshEmailService
from email_mcp.imap import EmailError
from email_mcp.network import tunnel
from email_mcp.outgoing import submit

ACCOUNT = dict(id="a", host="imap.example.invalid", port=993, enabled=True, folder="INBOX",
               user="one@example.invalid", password="synthetic", smtp_host="smtp.example.invalid")


@contextmanager
def local_proxy(status):
    requests = []

    class Proxy(StreamRequestHandler):
        def handle(self):
            self.connection.settimeout(3)
            requests.append(self.rfile.readline())
            while self.rfile.readline() not in (b"\r\n", b""):
                pass
            greeting = b"hello" if status.startswith("200") else b""
            self.wfile.write(f"HTTP/1.1 {status}\r\n\r\n".encode() + greeting)

    with TCPServer(("127.0.0.1", 0), Proxy) as server:
        thread = Thread(target=server.serve_forever, args=(0.02,))
        thread.start()
        try:
            yield server.server_address[1], requests
        finally:
            server.shutdown()
            thread.join()


class NetworkTest(unittest.TestCase):
    def setUp(self):
        root = TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.db = Path(root.name) / "email.db"

    def test_connect_uses_name_and_returns_open_socket(self):
        with local_proxy("200 OK") as (port, requests):
            with tunnel(ACCOUNT["host"], 993, port, 3) as sock:
                with sock.makefile("rb") as stream:
                    self.assertEqual(stream.read(5), b"hello")
            self.assertTrue(requests[0].startswith(b"CONNECT imap.example.invalid:993 HTTP/"))

    def test_proxy_rejection_blocks_all_mail_transports_without_fallback(self):
        with local_proxy("403 Forbidden") as (port, requests):
            row = dict(ACCOUNT, proxy_port=port)
            service = DshEmailService(self.db, [row])
            for action in (lambda: service.test_connection({"id":"a"}),
                           lambda: service.list_folders(account_id="a")):
                with self.assertRaises(EmailError) as stopped:
                    action()
                self.assertEqual(stopped.exception.code, "proxy_failed")
            for security, smtp_port in (("tls",465), ("starttls",587)):
                with self.assertRaises(EmailError) as stopped:
                    submit(dict(row, smtp_security=security, smtp_port=smtp_port),
                           ["two@example.invalid"], "Test", "Hello", None)
                self.assertEqual(stopped.exception.code, "proxy_failed")
            self.assertEqual([line.split()[1] for line in requests],
                             [b"imap.example.invalid:993"]*2 +
                             [b"smtp.example.invalid:465", b"smtp.example.invalid:587"])

    def test_each_mailbox_keeps_its_own_route(self):
        service = DshEmailService(self.db, [ACCOUNT, dict(ACCOUNT, id="b", proxy_port=7897)])
        with patch("email_mcp.imap.imaplib.IMAP4_SSL") as direct, patch("email_mcp.imap.ProxyIMAP") as proxy:
            direct.return_value.capability.return_value = proxy.return_value.capability.return_value = ("OK", [b"IMAP4rev1"])
            for key in ("a", "b"):
                service._source(service._account(key))._connect()
            direct.assert_called_once()
            proxy.assert_called_once()
            self.assertEqual(proxy.call_args.kwargs["proxy_port"], 7897)
            self.assertTrue(proxy.call_args.kwargs["ssl_context"].check_hostname)
        for port in (True, 0, 65536, "999"):
            with self.assertRaises(ValueError):
                DshEmailService(self.db, [dict(ACCOUNT, proxy_port=port)])
