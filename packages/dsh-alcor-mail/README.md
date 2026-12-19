# Alcor 内置邮件

此模块随 Alcor 的 Apple Silicon Mac 归档安装。界面和连接服务在 [src](src/)，本地邮件服务在 [email_mcp](email_mcp/)。打包与账号权限见 [MCP 接入](../../product/mcp-connections.md)。独立插件仅用于[旧版兼容](../../legacy/dsh-email/plugin/)。

An independent local stdio MCP server for multiple IMAP accounts. It provides account and source configuration, mailbox queries and consumer-controlled cursors. It uses read-only IMAP to retrieve bodies and attachments. A configured SMTP server enables outgoing email. The capability description is distributed in `email_mcp/capability.json`.

## Install and start

Python 3.11 or newer is required. From the repository directory:

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python mcp_server.py --data-dir /absolute/private/email --user-id local-default
```

Configure your MCP client to launch the last command over stdio, replacing the Python, script and data paths with absolute paths on your machine. `--data-dir` is required. Use a separate private data directory and process per identity. Startup paths are trusted local configuration and cannot be overridden by tool calls. The optional `--legacy-dir` reads an earlier settings directory for non-destructive adoption; back up and verify its source first.

## Configure and use

In a trusted local MCP client, use `save_account` to configure an IMAP account and `list_accounts` to inspect public settings; passwords are masked. Enter credentials only through a trusted settings interface, not in the repository or chat. In ordinary standalone mode the SQLite database can contain the account password in plaintext; private file permissions do not encrypt it. Protect the data directory and its backups. Use `list_sources`, `list_folders`, `test_connection` and `fetch_messages` as needed. Each message lists its files in `payload.attachments`. Pass the mailbox ID and an attachment ID to `download_attachment`. Its reply gives the saved file path under the private data directory's `attachments/` folder.

To enable outgoing mail on an account, save `smtp_host`, `smtp_port` (default 465) and `smtp_security` (`tls` or `starttls`), using the same username and password as IMAP. Call `send_email` with the mailbox ID, a `to` array of recipient addresses, `subject` and plain-text `body`. The response identifies which addresses the SMTP server accepted or refused. A lost connection during submission can leave delivery uncertain. Check the result before resending.
 Fetching proposes cursors; a consumer calls `set_cursors` only after successful consumption. The client must restrict access to account-management and write operations: MCP read-only annotations are not access control.

## DSH credential mode

A compatible host can start the service with `--dsh-credentials`, supply accounts using its credential provider and manage the connection. This mode exposes `list_accounts`, `list_sources`, `get_cursors`, `fetch_messages`, `test_connection`, `list_folders`, `download_attachment` and `send_email`; it does not expose account management or cursor writes. The host supplies the transient `ALCOR_EMAIL_CREDENTIAL`; `STELLA_EMAIL_CREDENTIAL` remains a migration fallback. If both are present their raw values must match, otherwise startup fails. Both entries are removed before parsing. This mode ignores legacy accounts and cannot be combined with `--legacy-dir` or `--hosted-connector`. Do not put real passwords in a shell command. This repository provides the server mode; verify host plugin distribution and compatibility separately.

## Verification

Run the offline credential-mode tests with:

```sh
.venv/bin/python -B -m unittest tests.test_dsh_credentials -v
```

These tests use synthetic accounts. Actual mailbox access requires user authorization, correct IMAP settings and a reachable provider; an offline test does not validate a real account.

## 错误诊断

DSH 凭据模式的查询失败回执为 `error_code` 和固定的安全 `message`，区分 DNS、TLS、超时、网络中断、登录拒绝、登录后的文件夹拒绝、IMAP 查询失败、资源范围及配置问题。原始服务器异常和凭据不会作为查询错误回传。`test_connection` 保持既有结构化状态契约；登录成功但文件夹不可读时返回 `folder_denied`。

网络错误不能证明授权码错误，也不能证明 DSH 审批拒绝。修复网络、代理或具体邮箱设置后再查询，不要求用户更改审批策略。
