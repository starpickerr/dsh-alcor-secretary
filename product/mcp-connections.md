# Alcor 使用 DSH 的 MCP

2026-11-06：连接使用宿主的 `@deepseek-ai/dsh-mcp-client`，安装与账号配置由 DSH 原生插件管理。Stella 主对话继承当前宿主的工具可见性、访问模式与审批，不另设逐工具白名单。新版本不再创建或读写 `stella_mcp` domain；旧数据在显式迁移核验后归档清理。

## Alcor 内置邮箱

[主机入口](../packages/dsh-alcor-mail/src/index.ts)与界面在同一个 Alcor 包中，沿用宿主 MCP、权限、凭据键及工具名称。运行组件由仓内 [邮件服务](../packages/dsh-alcor-mail/) 冻结后放入 Alcor 归档，不再从 npm 解析独立邮件平台包。旧插件仍启用时内置入口让位，避免重复注册；停用后重启接管。邮箱账号在「邮件 → 齿轮 → 邮箱」管理。测试连接分别显示收信和 SMTP 登录结果，不会发送邮件，简报的邮箱总开关不改变账号授权。开发模式默认使用本地模拟邮件，发送受独立策略限制。

### 阅读、写信与资料范围

- 在「邮件」右上角点齿轮进入「邮箱设置」，可添加、修改、启用或停用邮箱。开发版仅使用模拟邮箱或在「开发环境」中获得的正式版授权。
- 左栏可切换账号，收起后点击头像切换。拖动分隔线或用左右方向键调整栏宽。顶部可筛选全部、未读、附件、已回复和草稿。未读数只统计各账号已加载的邮件，已读与回复标记保存在本机，读取邮件不会写回 IMAP。
- 「所有邮箱」按时间汇总各账号的邮件和草稿，⌘ K 在已加载邮件中搜索。回复使用原邮箱，新写邮件时先选择发件账号。切换到单个邮箱后可以询问 Alcor。
- 未选择模型时显示本地原文提要。在「邮件 AI 设置」选择 DSH 模型，勾选自动总结后才会把已打开的邮件提供给该模型。问答优先使用关键词匹配的邮件，没有匹配时使用当前邮箱已加载的来信，最多 50 封、每封正文前 850 字。返回的引用只能打开候选范围内的邮件。
- 写作助手可以按已知发件人名称或明确地址拟信。同名联系人需要手动确认。选中文字后仅改写选区，采用前先预览，手动改动会使旧建议失效。可选取当前邮箱、知识库与关联事务的摘录，提交前会重新核对。参考空闲时段时只提供日期与可选时段。模型没有工具调用权，不会收到附件内容。AI 复核会使用附件名称。
- 邮件与简报共用同一邮箱和会话对应的事务、日程关系。可直接关联已有事务与日程。新改期提议保留原日程，待对方确认、本人核对并同意后修改原记录。发票可关联已有账单或核对后记一笔，再从账单回看来源邮件。超出收件箱查询范围时显示提示。
- 每个邮箱最多保留 50 份草稿。正文、地址、主题、写作要求与附件随草稿保存在当前 Profile 的私有邮件目录，单个邮箱的工作文件最多 24 MiB，每封最多 10 个附件、合计 6 MiB。切换账号不会转移草稿。停用账号会保留已保存的草稿数据。发件前确认发件地址、收件人、正文和附件。部分收件人被拒绝时，草稿仅保留被拒地址。结果未知时锁定该份草稿，先在原邮箱核对。

在仓库根目录完成打包后，用安装了 Python Playwright 的环境运行以下命令。参数指向经过验证的 Mac Dev 客户端源码目录。脚本新建隔离的临时 Profile，使用模拟邮箱、模拟 EventKit 和本机测试模型，覆盖重启、连续两次停用和重新启用、草稿与附件恢复、选句改写、复核、跨模块跳转和窄窗操作。第二条命令在核验官方客户端签名和版本后执行相同的模拟测试。

```sh
python3 product/tests/smart-mail-ui-check.py "$DSH_DEV_SOURCE/apps/desktop"
STELLA_CHECK_DESKTOP_APP="/Applications/DeepSeek Harness.app" python3 product/tests/smart-mail-ui-check.py
```

### 运行组件与升级边界

内置收件箱要求服务端先按最近 30 天、最多 50 封限定读取。旧独立邮件组件 0.3.1 没有声明 fetch_messages 的 limit，不能用 lookback_days 代替数量上限，也不能先读全量再切片。此时页面明确提示升级；独立的简报采集仍沿用已授权账号的 since、until 与 cursors。连接、附件及发信仍按各自的授权和能力判断。Dev 模拟邮箱不访问真实服务。

MCP 服务版本号相同不等于协议一致。打包时对照 [MCP 版本与源摘要](source-releases.lock.json)、[内置构建脚本](../packages/dsh-alcor-mail/build-runtime.mjs) 和锁定包的完整性。限量读取以运行时工具声明为准；未发布的本地测试运行件不能作为用户已获得该功能的证据。学校插件支持动态来源时由它声明范围与选项；旧版只沿用可验证的现有接口，不把旧授权当作新功能授权。详情见[来源协议](briefing-providers.md)。

### 开发与正式版隔离

在具备快照功能的版本中，从邮件详情手动导出脱敏快照，再到开发版「开发环境 → 模拟邮箱」导入并刷新收件箱。只复制有界的行长、主题长度、附件数和发件人是否为空，不复制文字、时间、地址、附件、会话标识或凭据。模拟只在本机内存中，手动清除或重启后失效。真实操作通过正式版按账号授权，开发版不使用本地邮箱凭据。Apple 沿用独立的 EventKit 授权与诊断回放，不开放正式数据库查询。

### 构建

在仓库根目录为 `packages/dsh-alcor-mail/.venv` 创建 Python 3.12 虚拟环境，按 `packages/dsh-alcor-mail/requirements.lock` 使用 `--require-hashes` 安装依赖并安装 PyInstaller 6.22.3。`npm run product:pack` 只在 Apple Silicon Mac 构建，将本机运行件写入 `native/mail/darwin-arm64/`。CI 验证打包后的 MCP 协议，发布沿用同一归档。[Apple 模块](../packages/dsh-alcor-apple/)管理来源选择、授权界面与原生桥。旧独立插件仅作[兼容验证](../legacy/dsh-apple-sync/)。

## 旧独立插件与 eLearning 兼容说明

eLearning 保持独立开发、安装和更新。构建 Alcor 主包（`npm run product:pack`）无需学校插件源码。主包只通过 DSH 调用已安装并分配给 Alcor 的服务，不携带学校插件、技能或 MCP 运行组件。

跨插件测试仍覆盖独立安装和兼容性。CI 在主包打包后才为这些测试取用 [固定版本](source-releases.lock.json)。在干净的隔离检出中可用 `node scripts/product/checkout-connectors.mjs --with-external` 准备相邻测试目录，已有同名目录时会拒绝覆盖。只接受上游指定提交，核对完整 Git 树和服务源码摘要，取不到时直接报错。省略参数时只校验仓内邮箱。

邮件与复旦 eLearning 的新包名分别为 `@starpickerr/dsh-email`、`@starpickerr/dsh-fudan-elearning`。历史版本的两个插件从 0.2.0 起在各自服务仓的 `plugin/` 目录开发和打包。可在官方 DSH Desktop 0.2.2-rc.5 的原生插件页单独配置。安装 Alcor 后，简报使用原有连接和账号标识。插件沿用 DSH 凭据键与既有存储路径，连接设置仅接受本机所有者的调用。

Alcor 侧栏「插件」直接打开宿主原生插件页面。保留当前 Profile、插件生命周期、配置和 `pluginManager/listBundles` 的访问检查；不另建安装器、账号表单或工具授权列表。

本机 Profile 已完成跨包迁移；安装版本以实际 Profile 为准，每个来源只启用一个版本。此前安装的邮件插件 `@alcor/mail@0.3.0` 冻结 MCP 1.1.0。eLearning 插件 `@alcor/elearning@0.2.2` 冻结 MCP 1.0.14。Bundle 管理安装、启停、配置、原生凭据与 MCP Client，不依赖开发目录或用户另装 Python。学校连接复用现有适配器和课程来源身份，候选凭据键为 `alcor-elearning/account`；邮件候选键为 `alcor-email/accounts`，多邮箱编辑保留其他账号。旧键必须先通过受控离线迁移核验，不能直接安装新包后假设账号已迁入。账号表单始终展开，测试连接位于各表单下方；已保存授权码以固定星号占位，空值保留原授权码。不同表单的未提交编辑保留原版本，冲突时拒绝覆盖并允许撤销修改。两包均不安装 DSH 核心组件。

在原生插件页打开相应包：学校填写学工号和密码；邮件填写邮箱、IMAP SSL 地址、客户端授权码与文件夹。需要发信时填写同一账号的 SMTP 服务器、端口和加密方式。保存仅建立本地 MCP 连接，不登录外部网站或读取正文；用户点击「测试连接」才请求课程列表或测试 IMAP 登录和文件夹。真实网站的额外认证由用户处理。对话使用 DSH 策略；邮箱开启/停用统一控制读取、附件下载与发信，简报还需启用独立来源开关，两层都开启才会采集。

简报设置使用聚合来源卡片和独立启停滑块，Email 多账号聚合为一张；点击卡片进入所属插件。邮箱开关位于邮件插件内，学校课程范围在 eLearning 插件内，本机来源在 Alcor 插件内设置。旧账号、课程范围与游标保留，来源目录只返回必要状态，不回传凭据或自动读取正文。

邮件 DSH 模式发布 `list_accounts`、`list_sources`、`get_cursors`、`fetch_messages`、`test_connection`、`list_folders`、`download_attachment` 和 `send_email`。账号增删由本机设置管理，凭据取自当前 DSH 记录。读取使用只读 IMAP。查询结果的 `items[].payload.attachments` 提供附件名称和 ID，下载返回 Profile 邮件数据目录内的本地文件路径。SMTP 复用该账号的用户名和授权码，支持 TLS 和 STARTTLS。发信回执分别列出服务器接收和拒绝的地址。连接在提交期间中断时返回结果未知，需先核实再重发。停用插件关闭连接、撤销工具，保留凭据与历史数据；移除账号后阻断后续访问。

在任一服务仓的 `plugin/` 中运行 `npm pack`，也可从 Alcor 运行 `npm run product:sources:pack` 构建两个包。`source-releases.lock.json` 固定 Alcor 消费的独立插件提交和 MCP 来源。Alcor CI 在 macOS 上核对锁定的连接器输入并验证冻结后的协议。冻结库在入包时解除符号链接，并保留运行依赖许可证。

构建与复核以 `product/source-releases.lock.json` 中的服务提交、插件提交和源码摘要为准。

## eLearning 账号与凭据

用户明确选择 DSH 原生凭据机制，替代此前试验的 macOS Keychain 读取路线。`@alcor/elearning` 候选包通过 `ctx.authorization` 注册 `alcor-elearning/account` 登录流程，通过 `ctx.credentials` 保存账号密码；已安装旧包使用的 `stella-elearning/account` 是待迁移源。与模型 API Key 共用当前 DSH 凭据 provider；默认原生 local provider 保存到当前 DSH home 的 `.credentials.yaml`，权限 0600，沿用其原子写入、跨进程锁和变更通知。这不是加密文件或系统级隔离。

账号表单始终展开，测试连接位于表单下方；状态仅返回学工号及连接元数据，不回传密码。保存后清除页面中的真实密码，以固定星号占位显示已保存状态；只有输入新密码才能保存替换，未修改时不会提交占位符。账号凭据不进入业务 domain、Profile 配置、模型提示或工具定义。连接采用原生 stdio Client，秘密只在内存中的子进程启动环境传递，不作为 Cordis 子插件的可检查配置。Python 读取后立即移除该环境项，浏览器子进程不继承它。与其他 DSH 同进程可信插件之间不承诺秘密隔离。

每次执行重新读取原生凭据，凭据变更立即阻止后续旧连接调用并重建 MCP；删除凭据关闭连接。重新启动使用 DSH 保存的凭据登录。Cookie 只保留在当前 MCP 进程内存，不保存到旧 session 文件；旧密码、Token、Cookie 或 Keychain 引用均不用于新连接，也不自动复制或删除。复旦登录地址固定，只有在原账号一致时沿用其课程选择。网页登录或学校额外认证要求仍可能阻止自动登录。

下列手动 Profile 方式仅为旧配置兼容；新安装使用独立 Bundle，不需要填写路径。已有同名服务时新 Bundle 沿用它，原手动连接仍由旧 owner 管理；改用随包服务前先停用旧配置。

```yaml
- insert:
    - id: stella-elearning-mcp
      name: '@stella/secretary/elearning'
      config:
        command: /absolute/dsh-fudan-elearning/.venv/bin/python
        cwd: /absolute/dsh-fudan-elearning
        dataDir: /absolute/elearning-data
```

此插件在内部启动 `python -m elearning_mcp.server --data-dir ... --dsh-credentials`，发布 `list_courses`、`fetch`、`list_files`、`download_file`、`get_assignment`、`submit_assignment`。账号管理与游标写入仍不开放。不要再同时配置同名 `elearning` 原生 Client；不要使用依赖旧 Core 的 `--hosted-connector`。普通独立 MCP 模式保持原有行为，新凭据路径仅在显式 DSH 模式生效。

候选包通过 DSH 插件 → @starpickerr/dsh-fudan-elearning 的原生插件页保存账号并测试连接。连接成功后，查询、下载与作业提交工具随宿主目录提供给 Alcor 主对话；简报课程范围在该插件的「课程范围」中设置。连接测试仅读取课程元数据；主对话查询结果会发送给当前模型。

`download_file` 接受课程文件 ID 或 eLearning 文件网页链接，写入明确的本地绝对路径，父目录须存在、不覆盖已有文件、单文件最大 512 MB。`get_assignment` 读取具体作业的要求和当前提交次数，独立于近期简报窗口。`submit_assignment` 支持 Canvas 原生 online_upload 作业，将 1 至 20 个普通文件直接上传到学校指定的 HTTPS 服务器并提交；不向上传服务器转发 Canvas Cookie、Token 或 CSRF 头。提交校验文件格式、锁定状态、允许次数和 expected_attempt。重交可能替换上一轮附件，由用户明确要求；保持既有宿主权限和主动主对话限制，不强制跳转页面确认。

写请求不自动重试；只有已验证的正式提交回执才报告成功。上传成功不等于已交作业，网络中断或 `submission_unknown` 时先查询提交次数和附件，不自动重发。失败可能留下已上传的未提交文件，不擅自删除远端数据。跨浏览器同时提交仍由学校服务最终裁决，本地 attempt 复核不构成远端事务。

## 其他 MCP 与执行边界

其他标准 MCP 同样使用宿主原生 Client、工具目录和策略。凭据由所属插件通过 `ctx.credentials` 管理，不将学校凭据传给其他服务，不推断其他 MCP 为只读。安装 Alcor 不改写宿主权限或默认 Preset。简报通过专用适配层使用独立的内容来源选择；定时与手动简报共用已开启的来源、有效账号及已保存范围，无需逐次手动授权。

Alcor 不再遮罩宿主工具或保存第二套授权。DSH 的工具限制、拒绝、审批后撤销与连接停用继续生效；私人 MCP 保留主动用户主对话的调用主体检查，协作、定时和未知主体不能直接调用私人 MCP；定时简报仅通过专用采集入口读取已选范围。凭据每次执行复核，移除账号阻止后续访问。撤销不撤回已有对话结果或已发送的网络请求。

## 验证

`npm run product:test` 验证宿主工具继承、宿主拒绝与撤销、后注册工具、私人来源上下文、凭据轮换和来源停用。`source-plugins-check.py` 覆盖原生账号配置与生命周期，替代已移除的通用设置账号表单用例。`mcp_check.py` 验证真实 DSH 模型 → MCP → 模型往返、重启及旧白名单文件保持原位且不再生效；使用合成模型与课程。

独立 eLearning 仓库 `tests.test_dsh_credentials` 验证六项工具及读写注解、伪造管理写入拒绝、忽略旧凭据、内存 Cookie、环境移除、真实 MCP 通信上的合成下载和提交及无业务秘密落盘。`test_assignment_transfers` 与 `test_transfer_client` 覆盖不覆盖原文件、符号链接、课程范围、提交次数竞争、multipart 上传、CSRF、拒绝、未知结果与不自动重试。真实账号测试与合成测试分开记录，不把安装或进程运行视为登录成功。

`elearning-transfer-desktop-check.py` 使用官方原版 Desktop 和临时 Profile，仅安装真实 eLearning 发行包，使用合成凭据验证六项冻结工具的宿主发现、插件设置、停用、重启恢复、移除账号撤销与卸载，不发起真实学校查询或提交。0.1.12 已通过此专项检查；独立服务 152 项测试及主仓 49 项相关检查通过。通用 `source-plugins-check.py` 在无关的助手设置窄窗口断言处失败，本轮不将其报告为通过；首次冻结协议初始化曾超过测试的 20 秒截止，后续独立解包与安装后协议检查通过，确切原因未确定。冻结服务退出时出现关闭流诊断输出，具体来源未定位，协议检查退出状态为 0。

仓内邮件模块 `tests.test_dsh_credentials` 验证原生账号环境移除、六只读工具、伪造写入拒绝、无密码落盘及普通模式兼容。`mail-credentials.test.mjs` 覆盖多账号保留、空授权码保留、并发版本冲突、凭据轮换／撤销与重启；`source-remotes.test.mjs` 使用真实 DSH Client Gateway 挂载所有 Alcor Remote，防止方法名与宿主保留接口冲突，并验证沿用旧学校连接。

`source-plugins-check.py` 从未修改的官方 rc.1 Desktop 安装三个原生包，验证冻结协议、紧凑设置、原生插件导航、合成凭据、来源元数据、停用／重启／恢复／移除与配置保留，包含 390px 页面。
简报仅采集设置中选中的来源与账号。学校 `fetch` 接受可选 `cursors` 并返回建议的 `elearning_state`；首次使用前一天 20:00 的有限窗口，后续从上次成功游标读取。课程范围变更会重建游标，课程文件仅检查近期元数据；简报不下载文件。游标与已生成快照原子保存，失败／取消不推进；当天未变化的筛选和条目报告直接复用，跨天不重复装入历史候选。

插件各自随包提供 DSH 原生 Skill（alcor-elearning、alcor-mail），启用时发现、调用原生 skill 工具时才读取正文，停用即撤销；Skill 不授权额外工具或扩大信息源范围。MCP 查询示例按冻结服务的实际 schema 验证。

随包 Skill 的活动名称已改为 `alcor-*`。历史会话内容保留原样；DSH 按名称精确查找，旧的 `/stella-*` Skill 调用不会自动映射到新名，需要改用对应的 `/alcor-*`。

邮件连接测试保留等待状态，35 秒截止；仅通过白名单诊断码区分登录拒绝、DNS、SSL、网络、文件夹权限及超时，不返回服务器异常原文或授权码。凭据发生变化时丢弃旧测试结果。

2026-11-09 修复：eLearning 独立登录浏览器沿用系统 HTTPS 代理并尊重目标站点代理绕过配置；登录页等待完整加载，最长 60 秒，避免 5 秒学校认证跳转导致通用失败。简报增量采集恢复课程公告、作业、测验、成绩和文件元数据，采集、适配与页面均不固定限制资源类型，由已启用的规则文稿筛选。每个作业保留独立 entity_id；同一作业的更新可关联到该卡片，不跨作业汇总。规则修改后，更新简报会重新评估当前候选，避免复用旧规则的筛选和报告。当前个人 eLearning 规则设为只保留作业、一作业一卡，后续可在「简报设置 → 筛选与写作规则」编辑该规则以纳入公告、文件等。普通对话 fetch 保持原有范围。报告列表仅展示信息卡片，完整条目报告在卡片详情中阅读。
