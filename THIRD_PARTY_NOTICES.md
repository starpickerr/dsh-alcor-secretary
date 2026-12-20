# Source attribution

Stella is independently developed from [CowAgent](https://github.com/zhayujie/CowAgent), formerly `chatgpt-on-wechat`, created by zhayujie and contributors. The inherited code includes the Agent runtime, model adapters, tool and skill systems, memory and knowledge foundations, and messaging integrations.

Stella adds its desktop client and business workflows, including tasks, calendars, bills, briefings, application services, and security management. Upstream capabilities continue to inform the project; contributors retain their original authorship.

The repository [LICENSE](LICENSE) preserves the MIT terms and both copyright notices:

- Copyright (c) 2022 zhayujie
- Copyright (c) 2026 starpickerr

Third-party Python and npm packages retain their respective licenses. Their versions are recorded in the dependency manifests and lockfile; the repository's MIT license does not replace their license terms.

## CowAgent knowledge graph

Alcor's [knowledge graph renderer](packages/dsh-alcor-secretary/src/knowledge-graph.jsx)
adapts the D3 layout and interactions from
[CowAgent at `4d0ee4d2`](https://github.com/zhayujie/CowAgent/blob/4d0ee4d2c5a709562551b8f209dfe679fa7c2094/channel/web/static/js/views/knowledge.js#L850-L999).
The plugin ships the [upstream MIT license](packages/dsh-alcor-secretary/vendor/COWAGENT-GRAPH-LICENSE.txt).

## OpenAI Codex

`core/security/process_environment.py` adapts the platform Core environment lists,
case-insensitive selection and Windows PATHEXT fallback from
[`codex-rs/protocol/src/shell_environment.rs`](https://github.com/openai/codex/blob/ac558e2a3264e1025fd8025fdd71d03dfbe8c86e/codex-rs/protocol/src/shell_environment.rs),
on official `main` at `ac558e2a3264e1025fd8025fdd71d03dfbe8c86e`.
The Rust policy implementation was reduced to a fixed Python allowlist for Stella;
configurable inheritance and overrides were not ported.

Copyright 2025 OpenAI. This adapted file is licensed under Apache-2.0;
see [license](licenses/codex/LICENSE) and the retained upstream [NOTICE](licenses/codex/NOTICE).
The repository MIT license does not replace these terms. No Ratatui code was copied.

## DeepSeek Harness design reference

The plugin instance ownership and stale-load publication rules were informed by
[`vendor/cordis/src/{registry,fiber,utils}.ts`](https://github.com/deepseek-ai/deepseek-harness/tree/8bd073392eef6f54e921a093b95076248eb08cbb/vendor/cordis/src),
official `master` at `8bd073392eef6f54e921a093b95076248eb08cbb`.
Stella retains its Python RPC runtime; no Harness/Cordis source or dependency was copied.
Harness uses MIT (Copyright 2026 DeepSeek); its vendored Cordis license is MIT
(Copyright 2021-present Shigma). Source comparisons and adaptation decisions are
recorded in [runtime reference integration](docs/architecture/runtime-reference-integration.md).

## DeepSeek Harness product prototype

The isolated Stella/DSH product prototype directly uses the official
`@deepseek-ai/dsh@0.2.2-alpha.3` distribution and adapts Desktop/Client source from
`dsh-v0.2.2-alpha.3@05b1cae8db6e674c5685101494d4eec24652424a`.
This is separate from the earlier Python-runtime design reference above.
See [source and patch attribution](product/NOTICE.md), the retained
[MIT license](product/DSH-LICENSE.txt), and [build and limitations](product/README.md).

The optional secretary bundle incorporates Stella first-party business services;
their origins are listed in [business provenance](packages/dsh-alcor-secretary/business/README.md).
It retains the Stella MIT license as `business/STELLA-LICENSE.txt`.
The independent [Apple sync bundle](packages/alcor-apple-sync/README.md) carries
the adapted sync managers and EventKit bridge with its own retained MIT license.

## Mac knowledge library evaluation only

The production implementation uses Python's standard library and Apple system frameworks.
These projects were evaluated without copying source, weights or binaries into the plugin.
No upstream patches are maintained.

| Project and authors | Reference | License and evaluation |
| --- | --- | --- |
| [MarkItDown](https://github.com/microsoft/markitdown) by Microsoft and contributors | 0.1.10 | MIT. Compared local Word, PowerPoint and Excel text extraction and location fidelity. |
| [Docling](https://github.com/docling-project/docling) and [Docling Parse](https://github.com/docling-project/docling-parse) by the Docling contributors | 2.159.1 dependency review, docling-parse 7.29.1 and docling-core 2.110.0 local test | MIT for code. Only the PDF parser was exercised. Model assets have separate terms and were neither downloaded nor shipped. |
| [sqlite-vec](https://github.com/asg017/sqlite-vec) by Alex Garcia and contributors | 0.1.9 | MIT or Apache-2.0. Compared normalized-vector search in an isolated benchmark. |
| [QMD](https://github.com/tobi/qmd) by Tobi Lütke and contributors | Design documentation consulted 2026-12-20 | MIT. Design reference for query expansion, hybrid retrieval and reranking. |
