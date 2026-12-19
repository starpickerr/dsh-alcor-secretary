<p align="center"><img src="packages/dsh-alcor-secretary/src/assets/alcor-avatar.svg" alt="Alcor" width="112" /></p>

# Alcor

[English](README.md) · [中文](product/README.md) · [繁體中文（舊版）](docs/zh/README-Hant.md) · [日本語（旧版）](docs/ja/README.md)

Alcor is a personal assistant plugin for the official DeepSeek Harness (DSH) desktop app on Apple Silicon Macs. It adds tasks, a calendar, bills, briefings and automation, with its own bear branding and sidebar. Its leftmost icon rail opens Alcor apps and logs next to the native DSH workspace sidebar.

Both views share the same running host, profile, models, conversations, workspaces, configuration and plugin directory. Alcor installs through the standard plugin manager and leaves the official app, signature and updater intact. DSH can update independently; compatibility is checked for each supported release.

## A look inside

| Tasks | Message channels |
| --- | --- |
| ![Alcor tasks beside the native workspace](docs/images/alcor-tasks-sidebar.png) | ![QQ and WeChat channels beside the same workspace](docs/images/alcor-channel-sidebar.png) |

Both captures are from official DSH 0.2.2-rc.5 on macOS with Alcor 0.1.173, Message Channels 0.13.1 and a disposable test profile.

## Desktop installation

The dual sidebar has been verified on official DSH 0.2.2-rc.5 for macOS Apple Silicon with Alcor 0.1.173 and Message Channels 0.13.1. Earlier component versions are documented in the [rc.5 compatibility record](product/compatibility/dsh-0.2.2-rc.5.md) and [release history](product/releases.md).

New Alcor builds target macOS on Apple Silicon only. Independent plugins have their own requirements. See the [tested scope](product/README.md#平台与验证范围) and [host identities](product/desktop-release.lock.json) for historical results.

1. Open the plugin manager in an initialized DSH profile and enter `@starpickerr/dsh-alcor-secretary`. No npm account or custom registry is needed. For existing installations, see the [migration notes](product/releases.md).
2. Install any optional plugins you need from the table below.
3. Reopen DSH to see the Alcor icon rail at the far left and the DSH workspace sidebar beside it in the same window.

Use the plugin manager to enable, disable or uninstall Alcor, then reopen DSH. Existing Stella or separate Alcor environments need a backed-up, verified migration before reuse; installing a bundle does not automatically transfer their data. See the [installation and data guide](product/README.md#安装与数据).

| Plugin | What it adds |
| --- | --- |
| `@starpickerr/dsh-alcor-secretary` | Manage tasks and subtasks, view events, record bills, generate briefings and schedule updates. The macOS development build includes Apple Calendar and Reminders; no separate sync plugin is needed. |
| `@starpickerr/dsh-fudan-elearning` | Connect a Fudan eLearning account to read courses, assignments and announcements. |
| Built-in mail | Manage IMAP and SMTP accounts in Alcor settings. No separate DSH mail plugin required. |
| `@starpickerr/dsh-message-channels` | Open QQ and WeChat conversations and configure their accounts in the app rail. |

The optional AuraBot desktop pet has its own package; see the [channel guide](product/channels.md) and [bear artwork](assets/desktop-pet/README.md).

## Local development

Install Node.js 24.9 or later, Python 3.9 or later and Xcode Command Line Tools on an Apple Silicon Mac. From the repository root, run the following commands.

```sh
npm ci --ignore-scripts
npm run product:build
npm test
npm run dev
```

The web preview uses a separate development profile and does not replace official desktop acceptance. To build the secretary plugin, run `npm run product:pack`; its `.tgz` is written to `.local/artifacts/`. Only the optional school connector requires an adjacent checkout. Build the embedded mail runtime from packages/dsh-alcor-mail with its locked Python dependencies; see the [connector guide](product/mcp-connections.md).

Native plugin sources live under `packages/`, build scripts under `scripts/product/`, and integration tests under `product/tests/`. The earlier standalone Python/Electron application is documented in the [legacy guide](docs/guide.md).

Run `make audit` for the complete current plugin build and test suite. Every applicable PR checks current plugin tests, builds and safety boundaries. Before merging or releasing, run Native CI manually on the exact candidate commit for complete native packages, frozen connector protocols and a temporary macOS Keychain; verify installation, upgrade, restart and data retention in an isolated official DSH profile on the same Mac build. Historical Python/Electron audits run weekly or manually with `make audit-legacy`, while relevant changes retain automatic Linux safety checks. See the [CI coverage map](docs/development/ci-coverage.md) for triggers, preserved coverage, verified results and the desktop installation gaps.

The [candidate evidence](docs/development/ci-coverage.md#候选验收记录) records checks for previous releases. Verify each new candidate using its own archive.

## Source and license

Alcor is independently developed from [CowAgent](https://github.com/zhayujie/CowAgent) (formerly `chatgpt-on-wechat`) by zhayujie and contributors. It reuses the upstream Agent, model, tool, skill, memory, and messaging foundations, and adds desktop workflows plus shared business services for tasks, calendars, bills, briefings, and security management.

See [third-party notices](THIRD_PARTY_NOTICES.md) for source attribution and the [MIT license](LICENSE) for license terms.

## A note from the author

This is the first open-source project I completed on my own. Thanks to Codex and Cursor for help during development. There is still work to do; suggestions and bug reports through [Issues](https://github.com/starpickerr/dsh-alcor-secretary/issues) are welcome.
