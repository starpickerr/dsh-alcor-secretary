# 在官方 DSH 中使用 Alcor

Alcor 作为原生插件运行在官方 DSH Desktop 中。宿主版本与产物身份以[客户端版本清单](desktop-release.lock.json)为准，插件各自发布版本。[DSH 0.2.2-rc.5 兼容验证](compatibility/dsh-0.2.2-rc.5.md) · [插件版本与发布](releases.md)。

ChatGPT 订阅是可选的第三方 DSH 集成：从上游 npm 安装 [dsh-codex-subscription](https://github.com/WSL043/dsh-codex-subscription)，在「设置 → Codex 订阅」登录后，可在同一 Profile 的 Alcor 和 DSH 对话中选择 Codex 模型。不导入其他插件的凭据。

启动 DSH 后，左侧图标栏提供 Alcor 应用与日志。相邻的 DSH 侧栏提供原生会话、工作区、插件和设置。安装信息通道插件后，其入口与事务等应用并列。

两个侧栏使用同一个 Host、Profile、运行环境、模型、工作区和插件目录。

Alcor 使用官方插件接口和公开 UI 插槽，不修改或覆盖官方程序、UI 模块、签名和更新器，也不固定用户的 DSH 版本。官方客户端可以独立更新；插件需按宿主版本适配和验证。已通过的版本不代表未来版本无需适配。

## 安装与数据

1. 安装官方 DSH，完成目标 Profile 的初始化。已验证的桌面版本和产物身份见[版本清单](desktop-release.lock.json)，各插件仍须满足自身 `engines.dsh` 和平台声明。
2. 在 DSH 的「插件」页选择「添加插件」，输入 `@starpickerr/dsh-alcor-secretary`。不需要 npm 账号、自定义更新源或单独的 Alcor 客户端。旧包名用户先在原 Profile 停用旧插件，不用卸载；重启 DSH 后再添加新包，核对账单、事务和日程。 详见[发布说明](releases.md)。
3. 重新打开 DSH，从最左侧图标栏选择事务、日程或其他应用。
4. 按需安装下表中的独立插件，QQ 和微信账号在「信息通道」内配置。

| 安装标识 | 用途与范围 |
| --- | --- |
| `@starpickerr/dsh-alcor-secretary` | Alcor 事务、日程、简报、账单、自动化与专用对话；双层侧栏已在 macOS Apple Silicon 验证。 |
| `@starpickerr/dsh-apple-sync` | Apple 日历和提醒事项的 DSH 独立插件，安装 Alcor 后可选双向同步。源码及权限说明见 [dsh-apple-sync](https://github.com/starpickerr/dsh-apple-sync)。 |
| `@starpickerr/dsh-fudan-elearning` | 复旦 eLearning 课程、作业与公告；平台支持见[MCP 接入](mcp-connections.md)。 |
| `@starpickerr/dsh-email` | 通过 IMAP 查信、下载附件，使用 SMTP 发送邮件，也可作为简报来源。 |
| `@starpickerr/dsh-message-channels` | QQ 与微信的通道会话、Agent 处理过程与账号设置。 |

桌宠来自独立 AuraBot 社区插件。秘书不加载社交人格、长期社交记忆或主动交流队列；小熊形象包与安装边界见[桌宠说明](../assets/desktop-pet/README.md)，通道设置见[QQ 社交与秘书业务](channels.md)。

秘书业务库位于目标 Profile 的 `alcor/business/`。停用或卸载不应作为清空数据的方法；重新安装验收核对原工作区和事务 ID 保留。桌面使用官方 DSH 提供的 Python 解释器，普通用户无需为秘书另装 Python。

已有 Stella Profile 或独立 Alcor 环境不会在安装时自动迁入。迁移需停写、备份、核对业务库及外部来源映射，保留原始环境和恢复材料；不覆盖原生会话、无关配置和凭据，不同时启用两套同步或机器人写入源。离线接续工作区还须保持记录、`global.workspaceIds` 顺序及每个会话唯一归属一致。个人数据盘点、迁移回执和截图留在本机，不进入仓库。[工作区迁移说明](workspace-migration.md)提供相关背景。

## 界面与共享关系

官方 DSH 0.2.2-rc.5 上的事务页与信息通道页共用同一工作区。截图取自 macOS 的隔离测试 Profile。

| 事务 | 信息通道 |
| --- | --- |
| ![Alcor 事务与原生工作区](../docs/images/alcor-tasks-sidebar.png) | ![信息通道与同一工作区](../docs/images/alcor-channel-sidebar.png) |

Alcor 将左侧图标栏挂载到宿主的 `shell.overlay` 插槽。「首页」打开原生对话页，小熊图标保留新建 Alcor 对话的入口。对话列表及其官方展开按钮仅在首页可用，其他页面保留应用图标栏并直接显示内容。窗口较窄时，首页沿用 DSH 的原生抽屉。菜单栏底部的账号头像沿用 DSH 的账号菜单和设置。

新对话使用 Alcor 预设，手动和定时简报共用一个不出现在预设选择器里的执行预设。旧 Stella 预设已退役，不删除会话或简报记录；绑定旧执行会话的未完成简报需重新生成。Agent 删除日程和事务等受保护记录时遵守当前会话权限：仅可查看时拒绝，工作区内修改时要求针对本次目标确认，完全权限允许桌面所有者直接执行宿主允许且已核验的计划。页面手动删除仍由 Alcor 确认；macOS 的 Apple 数据访问授权独立生效。

事务和日程列表可选 2–25 项批量删除，重复日程的范围须单独选择。Host 对每项分别核验并保存回执；结果需要核对时停止剩余项目，界面区分已删除、等待同步、需核对和未开始。

DSH `0.2.2-rc.5` 的开发构建可应用 [窗内删除确认补丁](patches/dsh-dev-alcor-window-delete.patch)，从 DSH 源码编译桌面应用。补丁仅在开发版启用现有隔离确认视图，批准只经主进程与 Host 子进程的私有 IPC 返回；原版 DSH 继续使用现有原生确认。无需修改正式版或 Apple 系统权限。

Mac / Windows Dev 可在窗内删除确认补丁之后应用 [Alcor 菜单栏与托盘补丁](patches/dsh-dev-alcor-menu-bar.patch)。Alcor 启用时，Mac 菜单栏显示小熊头像；Windows 复用现有 DSH 托盘位置，停用 Alcor 后恢复 DSH 图标。两个平台的 Alcor 菜单都只提供「打开 Alcor」和「退出 Alcor」。关闭窗口只隐藏界面，任务和同步继续运行；从菜单退出时会先确认停止 Alcor 与共用的 DSH 后台。该入口依赖 Dev 宿主桥接，未修改的官方宿主仍可正常运行 Alcor。

Alcor 业务页使用 [AppHeader](../packages/dsh-alcor-secretary/src/app-header.jsx)；页头边距、最小高度和动作间距由 [共用样式](../packages/dsh-alcor-secretary/src/business-pages.css) 维护，避免在各页重复定义。视图切换使用 DSH 的 `SegmentedControl` 和 `alcor-view-switch`，按选项数自适应宽度，并继承宿主的浅色、深色及焦点样式。

## 自动化

Alcor 保留自己的自动化管理页，提供每日简报模板、手动创建和「全部／Alcor」查看范围，默认显示全部原生任务。范围切换只筛选显示。新建的 Alcor 任务带有 Alcor owner／preset；DSH 仍使用未覆盖的官方自动化页面。两个入口共享任务 ID、运行历史和唯一的 DSH 调度器。

![Alcor 自动化页面中的每日简报模板和创建表单](../docs/images/alcor-automation-template.png)

模板保存前不调用模型。执行时，任务所选的业务或外部来源内容可能发送给用户配置的模型；DSH 需运行才能调度。Alcor 自有 UI 与官方页面的样式和注册分开，不替换官方 `schedules` 页面。

Alcor 保留删除保护：公开接口无法证明待投递状态时拒绝删除，不以确认框代替安全删除契约，也不绕过保护直接调用原生删除。

## 业务入口

- **事务与日程**：管理清单、子事务、重复任务、分类和日期视图。事务与日程页面中的任务引用同一记录，详情与编辑使用右侧面板；来源只读状态及 Apple 权限继续生效。
- **信息通道**支持 QQ 和微信。选择通道可查看账号资料和连接状态，按全部、联系人或群聊筛选会话。联系人在左，自己的回复在右，Alcor 回复可展开查看执行过程。通道设置在「消息」标题旁。
- **简报**：在「简报 → 设置」选择来源和规则。插件／账号可用性与简报来源开关分别控制，两层有效才采集；失败不推进来源游标。运行、来源和规则按任务记录保存，重启后可显式继续。来源契约见[简报插件适配](briefing-plugin-adapters.md)。
- **账单**：查看流水、月／年报表、分类及币种汇总。对话可按要求导入微信 XLSX／支付宝 CSV，文件须在 DSH 授权范围内；按交易号去重，不覆盖同号冲突流水。每次最多 5 个文件，单个 5 MB、合计 20 MB、每文件 10000 笔。导入工具只返回计数与汇总，不将原文件正文回传模型。
- **对话与自动化**：页面与对话共用领域服务，已授权的操作无需再次到页面确认；宿主必要的权限和破坏性操作确认仍生效。工具范围与文件限制见[页面业务工具](page-tools.md)。

Apple 真实账号、邮件／学校真实服务与合成测试分别留证，不因页面加载成功就宣称外部集成完成。可选 Keychain 包默认停用，其验证边界见[凭据插件说明](../packages/dsh-alcor-privacy/README.md)。

## 开发与打包

开发需要 Node.js >=24.9 和 Python >=3.9。打包秘书插件还需要 Rust 1.95 和系统链接器，用于构建锁定版本的 Iroh 仅中继组件。macOS 构建 Apple 原生桥还需要 Xcode Command Line Tools。在产品仓库根目录运行：

```sh
npm ci --ignore-scripts
npm run product:pack
npm test
```

秘书归档写入 `.local/artifacts/`，文件名包含插件名与版本。记录提交、包版本和归档／客户端摘要，不仅凭版本号判断产物身份。Windows 开发依赖树包含仅 macOS 的工作区包，按现有 CI 使用 `npm ci --force --ignore-scripts`；该选项只用于开发检出，不用于官方 Profile 安装或跳过兼容检查。

| 命令 | 产物或用途 |
| --- | --- |
| `npm run product:pack` | 含当前平台仅中继组件的本机验收包；跨平台发布使用 CI 的 `secretary-universal`。 |
| `npm run product:apple:pack` | macOS Apple 同步插件及原生桥。 |
| `npm run product:sources:pack` | 当前平台的学校／邮件本地完整归档与冻结 MCP；依赖相邻 MCP 仓库，见[MCP 接入](mcp-connections.md)。 |
| `npm run dev` | 使用专用开发 Profile 的 Web 预览；不替代官方桌面验收。 |

源码在 `packages/`，构建脚本在 `scripts/product/`，产品测试在 `product/tests/`。模式读取代码会编入各插件客户端；修改该契约时应重建所有受影响包，并分别遵守平台和宿主版本范围。旧 Python/Electron 路径的 `make test-legacy` 不作为当前原生插件交付证据。

可复用的合成业务数据集中维护在 [seed_test_data.py](tests/seed_test_data.py)。在产品仓根目录运行 `python3 product/tests/seed_test_data.py --tag A --count 6`，每类生成 6 条事务、日程、账单和知识库笔记，另含依赖的知识库文件夹。相同参数生成相同 JSON；不同设备用不同标签。脚本只输出数据，不打开客户端或写入任何 Profile；测试通过各自的隔离入口创建记录。

设备同步保留局域网直连。原「互联网连接」设置在新版中显示为「自动连接」，保留设备和中继配置。新版「互联网连接」仅使用中继，不发布可直连地址，使用该模式前请先更新两台设备。公共测试中继仍须明确选择。

已授权的范围一律双向同步。知识库覆盖目录、笔记、链接和附件原件，搜索索引在各设备本地重建。已有配对不会自动扩大范围；同步知识库前先更新组内所有设备，再由管理设备添加「知识库」范围、由对方确认。

永久删除后，设备不会再发送该资料的旧正文或只属于它的附件。旧版同步协议不能跳过已有因果依赖；尚未取得相关历史的设备可能暂时无法续传知识库，但其他范围仍可同步，已收到的副本也不会被远程抹除。同步来的 PDF 和图片保留原件；需本地提取检索文字时，可重新导入原件。

在「故障诊断」的「来源」中选择「Alcor：设备同步」，可查看连接方式、同步路径、失败原因和按业务划分的待处理数量。日志不含设备地址、邀请或业务正文。

## 平台与验证范围

本次已在官方 macOS Apple Silicon 0.2.2-rc.5 验证双层侧栏、深浅色渐变、窄窗抽屉和共享工作区。安装信息通道后，原生工作区列表及搜索均保留普通会话，并隐藏通道工作会话。当前双层侧栏的 Windows 验收留待后续。

以下历史记录针对 2026-11-12 的秘书 0.1.104。运行检查与真实个人安装分别记录；绿色 CI 不替代桌面交互验收。

| 环境 | 已验证范围 |
| --- | --- |
| 官方 Mac rc.2，临时 Profile、合成数据 | 同窗切换、共享工作区／插件目录、原侧栏、设置、自动化模板与手动创建、范围筛选、Alcor preset 与原生同一任务 ID、热停用／重启用、窄窗抽屉、弹窗阻断、重启和冷停用恢复。1280×540 视口的时区菜单边界、Escape 关闭及焦点返回通过。 |
| 官方 Mac rc.1，个人安装 | 已安装 0.1.104，安装前后 13 个数据文件摘要一致；双向切换、原任务、空创建表单及菜单只读观察通过。个人截图不公开。 |
| 官方 Windows x64 rc.1 → rc.2，临时 Profile | 升级保留任务、工作区和配置；共享自动化模板／手动创建／范围及同一任务 ID、540px 高时区菜单与 Escape、720px 窄窗及原生 Ctrl+B 通过。标题栏真实拖动在 DSH 模式 720px 宽窗口通过；rc.2 Alcor 模式在外宽 720px／1180px（内宽 704px／1164px）均完成真实位移且尺寸不变。右侧两栏外边界 576→700、内部 350/350→422/278 的物理拖动通过，正文仍可见。 |
| 官方 Windows x64 rc.2，个人安装 | 已安装 0.1.104；配置与数据保留，工作区文件字节一致，会话 ID 保留。 |
| 产品自动化检查 | 本地完整产品测试 534 通过、1 个平台跳过、0 失败；Windows 专项 45 通过。测试服务和合成账号不代表真实外部账号验收。 |

**尚未验证**：Mac 真实标题栏拖动与右侧分栏实际拖动，以及本轮 AgentHub 实际开发会话创建。Windows 的最小化／最大化／关闭按钮仅做命中测试，未逐项点击；DSH 模式 1180px 宽窗口的真实拖动未验。当前结果不构成所有插件、所有交互或未来 DSH 版本的兼容保证。

Mac 的共享宿主与插件生命周期验收使用 `product/tests/official-shared-check.py` 和 `product/tests/official_desktop_check.py`，布局、深浅色与窄窗交互使用 `product/tests/sidebar-sections-check.py`。脚本使用已核验的官方程序、可丢弃的独立 Profile 和合成数据。[Windows 验证说明](windows-native.md)记录先前版本的运行环境。

本页的自动化模板图保留自秘书 0.1.104 在官方 Mac rc.2 的合成 Profile 验收。

## DSH 更新与兼容边界

秘书 0.1.106 将业务工具和按需加载的技能注册到插件层，普通 DSH、Alcor 及历史 Stella 主会话均可调用；当前用户来源、宿主拒绝、子会话限制和具体操作审批继续生效。安装插件不把 Alcor 的文件／MCP 策略施加给普通 DSH 预设。事务数据以当前业务工具为准，不直接查询旧归档或 SQLite。此入口已在官方 Mac rc.3 使用隔离数据和模拟模型验证三种预设的实际工具目录、技能读取和事务查询；Windows 0.1.106 的实际对话入口待补验，不能复用下述 0.1.105 的桌面结果宣称通过。入口为 `product/tests/shared-business-tools.test.mjs` 和 `product/tests/shared-business-chat-check.py`。

2026-11-14 补验官方 Mac Apple Silicon rc.3：产品测试 538 通过、1 个平台跳过；同窗切换、自动化、窄窗与弹窗、重启和停用恢复通过。五个插件在 rc.1 上安装旧包后升级到 rc.3，再更新插件并重启，原事务、工作区、启用列表和 owner 文件保留；不兼容旧插件被跳过时，原生 DSH 仍可使用。学校／邮件的冻结协议、配置 UI、原生凭据、来源发现、停用／恢复／卸载检查及秘书卸载重装数据保留通过。以上使用隔离 Profile、合成数据；未运行真实 Apple／学校／邮件账号操作。

同日补验官方 Windows x64 rc.2 → rc.3：秘书 0.1.105、AgentHub 0.1.5 启用与停用恢复，旧事务／自动化任务 ID、工作区和会话关联保留；同窗双向切换、共享插件目录与工作区、自动化模板／手动创建／筛选及原生同一任务、540px 高菜单与 Escape 焦点、宽窄标题栏和右侧两条分隔线的实际拖动通过，Windows 专项 39 项通过。个人官方客户端原地升级后，两插件、原工作区／会话及配置已核对；Mac 专用包不计入 Windows 功能验收。复现与源码测试平台边界见[Windows 验证说明](windows-native.md)。

秘书 0.1.105 的宿主范围为 `0.2.2-alpha.3 || 0.2.2-rc.1 || 0.2.2-rc.2 || 0.2.2-rc.3`。Apple 0.1.20、eLearning 0.1.14、邮件 0.1.13、AgentHub 0.1.5 分别增加精确 rc.3 支持；其他历史范围保持不变。rc.3 本轮验证对象为官方 macOS Apple Silicon 和 Windows x64，具体插件与操作以上述各平台记录为准，不能据此宣称所有历史版本均完成相同验收。

插件使用运行中宿主提供的可选 peer SDK，不把旧 `@deepseek-ai/*` 核心组件安装进 Profile。宿主升级时，须检查配置、业务数据、插件生命周期，以及插件不兼容时官方 DSH 是否仍能启动。不要通过放宽 `engines.dsh`、关闭兼容检查、修改或固定官方程序来维持旧插件运行。

`product/tests/upgrade-compatibility-check.py` 使用四个旧包复现宿主升级后的不兼容状态，再安装当前四个包，核对插件服务、重启、工作区和事务唯一 ID、启用列表及 owner 文件保留。先构建秘书、Apple、学校／邮件包，再设置 `ALCOR_PREVIOUS_DESKTOP_APP`（已验证的旧官方程序）、`ALCOR_PREVIOUS_ARTIFACTS`（不支持新宿主的四个旧包目录）、`STELLA_CHECK_DESKTOP_APP`（新官方程序）和 `STELLA_CHECK_ARTIFACTS`（验证输出目录）执行该脚本；两个程序都必须匹配版本清单。测试只使用独立 Profile 和合成数据。

公开 SDK 的使用也不意味着模块名、插槽 ID、DOM 标记和标题栏布局永久稳定。Alcor 图标栏和原生工作区的布局依赖宿主插槽，发生上游变更时适配插件并重新验证。入口与自动化实现的过程证据见[顶部入口记录](top-overlay-status.md)；更早检查点见[实施记录](official-shared-plan.md)，其中历史状态不替代本页的交付范围。

## 来源说明

Alcor 通过公开插槽注册自有页面和插件组件。包内 MIT 衍生 UI 的来源及摘要见 [`NATIVE-UI-PROVENANCE.json`](../packages/dsh-alcor-secretary/vendor/NATIVE-UI-PROVENANCE.json)、[DSH 来源声明](NOTICE.md)与[第三方声明](../THIRD_PARTY_NOTICES.md)。

插件错误诊断的覆盖范围和验证边界见[错误诊断](plugin-error-diagnostics.md)。
