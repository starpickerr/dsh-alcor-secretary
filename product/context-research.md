# 私人上下文：选型与证据

**结论**：沿用 DSH 的会话、压缩和用量记录，复用 Alcor 的本地知识索引及业务服务。给长期记忆独立的本地生命周期；用受信任的 Alcor 主会话做按需路由。不要为了“继续上次任务”而给所有 Agent 打开全局搜索、挂载第二套持久化服务，或每轮另请模型做摘要。

证据基线：核对了本机 DSH Dev 上游 [0.2.2-rc.5 / 9c2670d3](https://github.com/deepseek-ai/deepseek-harness/tree/9c2670d3bce5275e0d1610272958121af87787bb) 的实现及下列官方文档、社区仓库、许可证。下文谈到的成本是依据执行机制的判断，不是第三方横向跑分；没有把第三方服务装进个人 Profile。社区默认分支与 DSH 主线会变动，不能把文档声称的兼容当成当前 Mac 或 Windows 实机验收。

## DSH 能提供什么

- [上下文压缩](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/compaction/README.md)服务于**本次会话**。上下文紧张时可裁剪工具结果、卸载图片或生成压缩摘要。压缩不等于事实已被用户确认，不应将压缩摘要自动转成用户偏好。
- [显式会话引用](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/context/session-reference/README.md)把用户引用的其他会话保存成有限、不可变、标记为不可信的上下文快照。这适合用户明确引用，不适合每轮隐式召回。已发出的模型输入或已记录的历史快照不会因删除一条记忆而倒流撤回。
- [官方 Token Meter](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/llm/token-meter/README.md)可从会话记录估算上下文压力，不为计量调用模型。[提供方用量](https://github.com/deepseek-ai/deepseek-harness/blob/9c2670d3bce5275e0d1610272958121af87787bb/packages/llm/token-meter/src/turn-usage.ts)按请求尝试汇总；在此 DSH 版本的规范化口径下，提示总量是未缓存输入、缓存读取、缓存写入之和，推理属于输出子集。注意缺报与 0 不等价。单条记忆、检索片段的估计占用不等于整个请求实付 Token，更不能用两个不同模型的总量相减来声称节省幅度。
- [MCP 客户端](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/mcp.md)负责连接、工具发现、权限及取消。scope 决定可见性，服务器说明也可能占用系统上下文。官方[第三方记忆示例](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/mcp-memory.md)是默认关闭的互操作示例，并非 DSH 自带的统一记忆库。服务器、迁移、模型和数据隔离仍归提供方负责。

## 为什么不默认启用实验会话搜索

[实验包](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/experimental/session-search/README.md)默认关闭。启用后，五个工具在 **Host 全局工具层**注册，包含 minimal 等预设：`session_search`、`session_event_search`、`session_trace`、`session_event_trace`、`session_event_read`。它不改变侧栏搜索。[Cordis 层](https://github.com/deepseek-ai/deepseek-harness/blob/9c2670d3bce5275e0d1610272958121af87787bb/packages/experimental/session-search/cordis.patch.yml)隔离的是 `sessionQuery` 服务实例，首次搜索建立共享内存索引；重启或重新启用需要重建，启停还会改变模型工具前缀。基础服务的全文索引默认不开启。

**全局可见不等于能读全部会话，也不等于满足私人隔离。** [调用方检查](https://github.com/deepseek-ai/deepseek-harness/blob/9c2670d3bce5275e0d1610272958121af87787bb/packages/experimental/tool-session-query/src/workspace-access.ts)要求绑定 Agent；可读自身，其他目标要求调用方有工作目录并匹配该目录。相同目录内的私人对话、外部消息和自动化可能拥有不同身份。仅凭目录、模型传来的工作区参数或“只读”标签不能授权。

- 复用 [Alcor 会话归属与读取](../packages/dsh-alcor-secretary/src/space-host.js)，先按可信来源确认私人主会话、Profile、唯一工作区和有效授权，再缩小候选；结果返回前复验。只取必要的用户和助手文本，不重放工具输入、附件或其他会话中的指令。
- 若用户自行开启全局搜索，必须单独核验五个工具在其他预设、群聊与外部身份下的**目录和实际执行**。Alcor 的历史开关只应声明其能控制的范围；不能把禁用自身召回当作关闭了官方独立工具，更不能借此静默修改其他插件的全局策略。不能保证访问边界时，应停用相关全局入口或采用独立 Profile。
- 宿主内插件是同进程可信代码。上述隔离针对产品调用路径，不是恶意插件、无限制文件系统或 Shell 的 OS 安全沙箱。

## 候选方案对照

| 方案与许可证 | 检索、性能与额外模型成本 | 隐私、跨平台与维护取舍 |
| --- | --- | --- |
| [DSH 原生](https://github.com/deepseek-ai/deepseek-harness)（MIT） | 宿主已有会话投影；全文索引首次有构建成本。按需取片段，查询本身无需另调模型 | Mac/Windows 随宿主交付。复用底层查询与用量，不默认给全局工具授权 |
| [Memorix 1.3.0](https://github.com/AVIDS2/memorix/blob/500792cad3144142293bfbb20acb4841c9f7fcfa/LICENSE)（Apache-2.0） | 本地启发式可不调用大模型或向量服务；可另配提供方 | Node 22.18+，默认按 Git 项目组织；需单独配置存储、凭据与多端升级，目录不能替代会话身份 |
| [MCP Reference Memory 2026.7.4](https://github.com/modelcontextprotocol/servers/tree/main/src/memory)（[MIT/Apache-2.0 许可过渡](https://github.com/modelcontextprotocol/servers/blob/6dd0a683e198783e30feabf7abaf42f925bd18b1/LICENSE)） | 本机 JSONL 图谱，子串匹配，不需模型。整图读取会放大输入；无语义搜索、冲突与过期策略 | Node 跨平台，演示成本低；必须按身份隔离数据文件，与现有图谱重复 |
| [Engram 1.20.0](https://github.com/Gentleman-Programming/engram)（[MIT](https://github.com/Gentleman-Programming/engram/blob/v1.20.0/LICENSE)） | Go + SQLite FTS5，适合开发项目的本地文本检索，查询无需向量 API | 需给不同系统管理独立进程和二进制，Git 项目标识不是私人秘书授权 |
| [Culeot/dsh-agent-memory](https://github.com/Culeot/dsh-agent-memory)（MIT） | 中文双字、阈值召回、重复合并、TTL，向量可选；模型步前召回需要评估重复注入 | 原生插件较轻，默认 DSH 存储域；未证明能隔离本项目各类 Agent、通道和临时对话 |
| [haitang1/dsh-memory](https://github.com/haitang1/dsh-memory)（MIT） | Markdown 摘要与工具齐备；默认提示前加载摘要、完成回合后模型提炼，带来额外输入与推理 | 原生扩展另管文档和归并，默认模式不符合本项目“空闲无调用、无关不注入”目标 |
| [Mem0 OSS](https://github.com/mem0ai/mem0)（Apache-2.0） | [默认配置](https://docs.mem0.ai/open-source/overview)含模型、嵌入与向量存储；可替换本地提供方，但抽取和检索成本取决于实际配置 | Python/JS 可集成，但需管理额外栈、数据流向与版本；不是开箱即用的 DSH 权限适配器 |

## Alcor 保留的数据分工

| 数据 | 权威来源 | 给模型的最小上下文 |
| --- | --- | --- |
| 当前任务 | DSH 当前会话 | 当前明确要求优先。短问候、简单算术无须个人背景 |
| 用户背景、目标与偏好 | 独立受控记忆存储 | 仅必要且有效的已确认事实；项目/课程约束只覆盖匹配范围，推断不得升级为事实 |
| 课件、笔记及成果 | [知识库](../packages/dsh-alcor-secretary/business/knowledge.py) | 先给标题、摘要、命中片段和页码、版本、起止位置。需深入再读原文 |
| 先前任务 | DSH 原始会话 | 用户允许时才取授权历史的最少证据，不能把旧回复当作本轮授权 |
| 账单、事务与日历 | 各业务服务和系统原件 | 通过已有业务权限查询当前事实，只保留稳定引用，不把余额等变化值长期复制到记忆 |

本项目已有 [FTS5 与嵌入表](../packages/dsh-alcor-secretary/business/knowledge_schema.sql)、[分块和本地向量检索](../packages/dsh-alcor-secretary/business/knowledge_index.py)、[链接与图谱](../packages/dsh-alcor-secretary/business/knowledge_graph.py)，不必再启动一套向量数据库。向量不可用时应仍能按词法搜索；精确向量扫描有候选规模成本，不能因返回条数有上限就声称延迟恒定。旧版 [MemoryManager](../stella-plugins-workspace/plugins/memory/backend/memory_domain/manager.py) 的时间衰减、分段去重及[索引完整性检查](../stella-plugins-workspace/plugins/memory/backend/memory_domain/storage.py)可作参考，不引入旧插件运行链，不直接迁入私人日志。跨端同步需独立决定各数据域的授权与撤销，不能沿用知识库授权自动同步记忆。

## 隔离验收与规模实测

以下针对 Alcor 的[独立验收脚本](tests/context-acceptance.test.mjs)和[路由基准](tests/context-benchmark.mjs)，另见[用户控制及数据生命周期](context-memory.md)。在产品仓根目录执行：

~~~sh
node --test product/tests/context-acceptance.test.mjs
node product/tests/context-benchmark.mjs 10000 5000 60000
~~~

使用 macOS arm64、Node v26.8.1、Python 3.12、项目锁定的 DSH 测试 SDK 0.2.2-alpha.3。临时库与宿主控制面的调用分开：测试运行真实业务与知识 Worker、上下文路由和 DSH Session；作者、权限对象、会话目录、助手答复及历史事件用合成输入。另将实际 Organizer 编译后验证控制面拒绝。未读取个人历史，未在真实 Profile 开启实验搜索。

以下为 2026-12-13 偏好弱匹配与重复注入修复后的一次本地复测，不是吞吐承诺。小库为 3 条记忆、4 篇算法资料，大库加 10,000 条无关记忆和 5,000 篇无关资料。记录逐条经服务写入，分别耗时 17.33 秒和 3.83 秒；未将全部异步向量索引就绪时间算作写入。表中“估算”只算本轮新增参考消息（含封装），采用 DSH 的 `estimateMessage` 启发式，不含系统提示、工具声明和原始用户消息。耗时是本地准备上下文的墙钟时间，不是模型响应时间。

| 场景 | 实际注入内容 | 新增 Token 估算 | 本地耗时 |
| --- | --- | ---: | ---: |
| 开启，无资料 | 无 | 0 | 3.37 ms |
| 关闭记忆，整理算法指南 | 只有 4 条知识片段 | 203 | 1.84 ms |
| 开启，问无关问题（小库 / 大库） | 无 | 0 / 0 | 0.45 / 0.59 ms |
| 开启，整理算法指南（小库 / 大库） | 均为 3 条记忆、4 条知识片段 | 256 / 256 | 1.71 / 266.83 ms |
| 大库内同会话再问三次 | 去重后均未新增 | 均为 0 | 50.46–64.74 ms |
| 新会话继续动态规划复习 | 3 条记忆、4 条知识片段、1 条历史原话 | 278 | 59.75 ms |
| 深度研究请求的首轮路由 | 3 条记忆、4 条知识片段；不含后续全文阅读 | 256 | 52.95 ms |
| 闲聊 / 简单计算 | 无，均未请求 Worker | 0 / 0 | 0.04 / 0.10 ms |

小库与大库命中相同数量的事实和片段。单次算法指南请求，Worker 对核心偏好、动态记忆、课程背景分别估计为 22、23、26 Token；这与整条参考消息的估计口径不同，不相加。该次大库首轮知识查询约 265 ms（同轮记忆查询约 0.80 ms），是主要耗时；会话去重能省模型输入但并不表示跳过每次本地重查。连续 60 秒空闲期间，路由调用计数和记忆用量均无变化。此基准不连接模型，输入、输出的提供方实测值均为 `null`；不能将其写作“模型用了 0 Token”。真实同模型验证需要单独记录提供方、模型、请求选项、每次尝试的 usage 和轮次起止。

另测 24 条相似偏好：无关问题 3 个均未注入；相关问题只返回 1 条，连问 3 次均不重复。24 条原记录仍可检索，算法课 C++ 与通用 Python 互不覆盖。

验收覆盖：四份课程资料、隐式生成和补充同一指南、历史版本差异、跨会话延续、课程语言优先级、关闭/临时/遗忘、异工作区、外部通道、调度、子 Agent、读取期间撤权，以及官方五种工具在混合工作目录下的执行保护。测试通过并不代表用户所有已安装第三方插件或 OS 级文件访问都受控。

## 成熟产品的交互对照（设计建议，非已上线清单）

以下依据公开帮助页说明和其中的产品示例，不代表已登录对方账户进行实测。以 Alcor 的权限与数据职责为准，不照搬其他产品的默认访问范围或保留策略。

| 参考设计 | 已有落点与建议 |
| --- | --- |
| [ChatGPT：记忆来源与纠正](https://help.openai.com/en/articles/8590148-memory-in-chatgpt) | 部分界面允许在来源面板中核对或纠正一条记忆。Alcor 已有来源和编辑入口；遇到冲突先显示**当前值、适用范围、来源**，再提供「仅此课程」与「修改默认值」。前者新增局部例外，不能把原来的工作区偏好移走。用户不必先了解优先级算法。 |
| [Claude：项目记忆及关闭记忆](https://support.claude.com/en/articles/11817273-use-claude-s-chat-search-and-memory-to-build-on-previous-context) · [项目知识](https://support.claude.com/en/articles/9517075-what-are-projects) | Claude 区分项目与项目外记忆，并提供按需检索。Alcor 可在**同一已授权工作区内**把「默认 · Python」和「算法课 · C++」分成两条，课程内仅使用后者。项目名不是访问凭证；不把项目资料默认带到其他工作区。 |
| [ChatGPT：临时对话](https://help.openai.com/en/articles/8914046-temporary-chat-in-chatgpt) · [Claude：关闭记忆与无痕的区别](https://support.claude.com/en/articles/11817273-use-claude-s-chat-search-and-memory-to-build-on-previous-context) | ChatGPT 临时对话可区分是否使用已有个性化；Claude 关闭记忆的对话可以仍留在历史里。Alcor 按本产品更严格的规则，临时模式不读写长期记忆、不检索历史、不自动归档。提示只需「临时模式 · 记忆已暂停」，详述放在设置中。**不宣称 DSH 不保留会话**。若实际开关覆盖整个 Profile，不标成只对当前聊天生效。 |
| [NotebookLM：来源与引用](https://support.google.com/notebooklm/answer/16179559?hl=en) | 用户可选择来源、预览引文并跳到原段落。Alcor 已有按文档、版本、页码和偏移定位。优先保留本轮可核验的依据；检索到不等于模型引用过。将「已归档」与「参考资料」分开，长列表按需展开，未发生时不显示空面板。旧版资料优先定位到引用时的版本，不静默切换到最新正文。 |
| [Obsidian：反向链接](https://obsidian.md/help/plugins/backlinks) · [版本历史](https://obsidian.md/help/sync/version-history) | 明确链接与未链接提及是两种关系；版本可预览再恢复。Alcor 的「引用了／被引用」只放确定关系；相似、可能矛盾、源已更新留在「相关资料」并说明理由。对比旧版后再恢复成新版本，保留当前历史。桌面侧栏、移动面板用同一组操作。 |
| [Actual Budget：导入预览和匹配](https://actualbudget.org/docs/transactions/importing/) · [周期计划](https://actualbudget.org/docs/schedules/) | 参考导入前字段预览和按标识先匹配的顺序，不照搬相似项自动覆盖或计划自动入账。私人秘书只在需要人决定时提示；疑似重复、预计扣费都不是已确认事实，更不能作为长期记忆或模型指令。 |

**最小验收**：一次操作只给一条就地反馈；切换会话、切换工作区、开始无关新一轮后不可沿用上一轮的来源或归档状态。删除后旧引用应明确不可用，而非按标题匹配另一文档。用右侧细线箭头配合整行按钮、可见焦点和键盘操作，不引入原生实心三角或重复大段说明。
