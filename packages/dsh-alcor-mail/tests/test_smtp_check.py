from unittest.mock import patch
import smtplib
from email_mcp.outgoing import check_smtp


def test_smtp_login_only():
    row = dict(user="test@example.invalid", password="sample", smtp_host="smtp.example.invalid",
               smtp_port=465, smtp_security="tls")
    with patch("email_mcp.outgoing.smtplib.SMTP_SSL") as smtp:
        assert check_smtp({}) == "unconfigured"
        smtp.assert_not_called()
        assert check_smtp(row) == "ready"
        smtp.return_value.login.assert_called_once()
        smtp.return_value.send_message.assert_not_called()
        smtp.return_value.login.side_effect = smtplib.SMTPAuthenticationError(535, b"denied")
        assert check_smtp(row) == "auth_failed"
        assert smtp.return_value.close.call_count == 2
    with patch("email_mcp.outgoing.ProxySMTP") as proxy:
        assert check_smtp(dict(row, smtp_security="starttls", smtp_port=587, proxy_port=7897)) == "ready"
        assert proxy.call_args.kwargs["proxy_port"] == 7897
        proxy.return_value.starttls.assert_called_once()
        proxy.return_value.send_message.assert_not_called()
