import os
from pathlib import Path
import runpy
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from email_mcp import server


class PackagedTlsTest(unittest.TestCase):
    def test_only_frozen_macos_without_configured_trust_needs_the_bundled_ca(self):
        for frozen, default_file, env, expected in (
            (True, None, {}, "bundled.pem"),
            (True, "system.pem", {}, None),
            (True, None, {"SSL_CERT_FILE": "custom.pem"}, "custom.pem"),
            (True, None, {"SSL_CERT_DIR": "custom"}, None),
            (False, None, {}, None),
        ):
            with self.subTest(frozen=frozen, default_file=default_file, env=env):
                with (
                    patch.object(server, "cli", side_effect=lambda: self.assertEqual(os.getenv("SSL_CERT_FILE"), expected)),
                    patch.object(sys, "platform", "darwin"),
                    patch.object(sys, "frozen", frozen, create=True),
                    patch.dict(os.environ, env, clear=True),
                    patch("ssl.get_default_verify_paths", return_value=SimpleNamespace(cafile=default_file, capath=None)),
                    patch("certifi.where", return_value="bundled.pem"),
                ):
                    runpy.run_path(str(Path(__file__).resolve().parents[1] / "mcp_server.py"), run_name="__main__")
