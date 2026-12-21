"""Opt-in per-connection HTTP CONNECT. Only the loopback port is configurable."""

import http.client
import imaplib
import smtplib


class ProxyError(OSError):
    pass


class TunnelResponse(http.client.HTTPResponse):
    def __init__(self, sock, *args, **kwargs):
        super().__init__(sock, *args, **kwargs)
        # CONNECT may arrive in the same packet as the SMTP greeting.
        # Do not let the disposable HTTP reader buffer any SMTP bytes.
        self.fp.close()
        self.fp = sock.makefile("rb", buffering=0)


def tunnel(host, port, proxy_port, timeout):
    if type(proxy_port) is not int or not 1 <= proxy_port <= 65535:
        raise ProxyError("Invalid local proxy port")
    proxy = http.client.HTTPConnection("127.0.0.1", proxy_port, timeout=timeout)
    try:
        proxy.response_class = TunnelResponse
        proxy.set_tunnel(host, port)
        proxy.connect()
        sock, proxy.sock = proxy.sock, None
        return sock
    except (OSError, http.client.HTTPException) as exc:
        raise ProxyError("Local HTTP CONNECT failed") from exc
    finally:
        proxy.close()


def tls_tunnel(host, port, proxy_port, timeout, context):
    sock = tunnel(host, port, proxy_port, timeout)
    try:
        return context.wrap_socket(sock, server_hostname=host)
    except BaseException:
        sock.close()
        raise


class ProxyIMAP(imaplib.IMAP4_SSL):
    def __init__(self, *args, proxy_port, **kwargs):
        self.proxy_port = proxy_port
        super().__init__(*args, **kwargs)

    def _create_socket(self, timeout):
        return tls_tunnel(self.host, self.port, self.proxy_port, timeout, self.ssl_context)


class ProxySMTP(smtplib.SMTP):
    def __init__(self, *args, proxy_port, **kwargs):
        self.proxy_port = proxy_port
        super().__init__(*args, **kwargs)

    def _get_socket(self, host, port, timeout):
        return tunnel(host, port, self.proxy_port, timeout)


class ProxySMTPSSL(smtplib.SMTP_SSL):
    def __init__(self, *args, proxy_port, **kwargs):
        self.proxy_port = proxy_port
        super().__init__(*args, **kwargs)

    def _get_socket(self, host, port, timeout):
        return tls_tunnel(host, port, self.proxy_port, timeout, self.context)
