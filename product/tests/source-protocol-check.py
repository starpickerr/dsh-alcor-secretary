"""Probe installed frozen servers without fetching personal or network data."""
from package_names import PUBLIC_NAMES
import asyncio
import json
import re
from jsonschema import validate
import sys
import tempfile
from pathlib import Path
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client


async def main():
    for package, binary, env_key, value, names in [
        ('elearning', 'elearning-mcp', 'ALCOR_ELEARNING_CREDENTIAL', {'username': 'synthetic', 'password': 'synthetic-school-secret'}, {'list_courses', 'fetch', 'list_files', 'download_file', 'get_assignment', 'submit_assignment'}),
        ('mail', 'email-mcp', 'ALCOR_EMAIL_CREDENTIAL', {'accounts': [{'id': 'synthetic', 'host': 'imap.example.com', 'user': 'test@example.com', 'password': 'synthetic-mail-secret', 'port': 993, 'folder': 'INBOX', 'enabled': True}]}, {'list_accounts', 'list_sources', 'get_cursors', 'fetch_messages', 'test_connection', 'list_folders', 'download_attachment', 'send_email'}),
    ]:
        modules = Path(sys.argv[1]).resolve()
        # Local combined archives; historical release locks still reference the old names.
        root = modules / PUBLIC_NAMES[package] / 'server'
        if not root.parent.exists():
            root = modules / f'@alcor/{package}/server'
        assert not any(path.is_symlink() for path in root.rglob('*'))
        with tempfile.TemporaryDirectory(prefix='source-protocol-') as data:
            parameters = StdioServerParameters(command=str(root / binary), args=['--data-dir', data, '--dsh-credentials'], cwd=data,
                env={'HOME': data, env_key: json.dumps(value)})
            async with stdio_client(parameters) as (read, write):
                async with ClientSession(read, write) as session:
                    result = await asyncio.wait_for(session.initialize(), 20)
                    assert result.serverInfo.version == json.loads((root / 'source.json').read_text())['version']
                    tools = await session.list_tools()
                    assert {row.name for row in tools.tools} == names
                    for row in tools.tools:
                        assert row.annotations.readOnlyHint == (row.name not in {'download_file', 'submit_assignment', 'download_attachment', 'send_email'})
                    if package == 'elearning':
                        assert 'cursors' in next(row for row in tools.tools if row.name == 'fetch').inputSchema['properties']
                    skill = root.parent / 'skills' / ('alcor-' + package) / 'SKILL.md'
                    examples = [json.loads(raw) for raw in re.findall(r'```json\n([\s\S]*?)\n```', skill.read_text(encoding='utf-8'))]
                    method_names = ['fetch', 'list_files', 'download_file', 'get_assignment', 'submit_assignment'] if package == 'elearning' else ['fetch_messages', 'download_attachment', 'send_email']
                    assert len(examples) == len(method_names)
                    for method, example in zip(method_names, examples):
                        validate(example, next(row for row in tools.tools if row.name == method).inputSchema)
                    if package == 'mail':
                        sources = await session.call_tool('list_sources', {})
                        assert sources.structuredContent['value'][0]['mailbox_id'] == 'synthetic'
                    rejected = await session.call_tool('save_account', {'payload': {'password': 'never-write'}})
                    assert rejected.isError
            assert not any(b'synthetic-mail-secret' in path.read_bytes() or b'synthetic-school-secret' in path.read_bytes() for path in Path(data).rglob('*') if path.is_file())
    print('PASS: frozen source servers run outside development paths; exact tools, read/write annotations, skill schemas and versions; no plaintext business secrets')


if __name__ == '__main__':
    asyncio.run(main())
