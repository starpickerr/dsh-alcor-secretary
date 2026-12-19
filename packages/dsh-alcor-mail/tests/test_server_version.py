"""The wire version identifies this service distribution, not its MCP SDK."""
import asyncio
from pathlib import Path
import sys
import tempfile
import tomllib
import unittest

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client


class ServerVersionTest(unittest.IsolatedAsyncioTestCase):
    async def test_initialize_reports_service_distribution_version(self):
        root = Path(__file__).resolve().parents[1]
        expected = tomllib.loads((root / 'pyproject.toml').read_text())['project']['version']
        with tempfile.TemporaryDirectory() as data:
            parameters = StdioServerParameters(
                command=sys.executable,
                args=[str(root / 'mcp_server.py'), '--data-dir', data],
                env={'HOME': data, 'PYTHONDONTWRITEBYTECODE': '1'},
            )
            async with stdio_client(parameters) as (read, write):
                async with ClientSession(read, write) as session:
                    result = await asyncio.wait_for(session.initialize(), timeout=10)
        self.assertEqual(result.serverInfo.name, 'email')
        self.assertEqual(result.serverInfo.version, expected)


def test_email_tool_metadata_belongs_to_the_mail_service():
    import json
    from email_mcp import server

    methods = json.loads(Path(server.__file__).with_name('methods.json').read_text())
    assert set(server.DESCRIPTIONS) <= methods.keys()
    assert set(server.TOOL_TITLES) <= methods.keys()
