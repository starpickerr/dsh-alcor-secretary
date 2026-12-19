# 简报插件适配

用户在「简报设置 → 信息来源」选择要看的账号和范围。邮箱随 Alcor 安装。eLearning 单独安装，未启用时，其他来源仍可独立生成简报。新增信息源的开发者可以在自己的 DSH 插件里实现[来源协议](briefing-providers.md)，无需向 Alcor 添加包依赖或修改生成器。

## 支持范围

| 来源 | 谁管理账号与访问权 | Alcor 如何读取 |
| --- | --- | --- |
| 日程、事务、账单 | Alcor 本机业务服务 | 在指定时间窗口查询已启用的本机来源 |
| 邮箱 | 内置邮箱或仍在运行的旧邮件插件 | 适配现有的 `list_sources` 和 `fetch_messages`，沿用邮箱身份与 IMAP 游标 |
| eLearning | 独立学校插件 | 优先用插件提供的私有只读服务，旧版本通过已授权的课程范围和 MCP 分页读取 |
| 新插件 | 插件自己的服务 | 通过 DSH 动态发现同一前缀的目录与读取工具，按来源、账号和筛选项采集 |

## 原生插件协议

这里使用适配器模式处理已有接口。新来源按统一的 Provider 协议注册到 DSH。开发者先看[可运行的笔记示例](examples/briefing-notes/index.mjs)和[接入步骤](briefing-providers.md#运行独立示例)。

1. [宿主工具适配](../packages/dsh-alcor-plugin-information/src/host-tools.js)从当前 DSH 作用域读取实际可见的工具，兼容 0.2 和 0.3 的目录接口。
2. [来源发现与分页](../packages/dsh-alcor-organizer/src/briefing-sources.js)只查询已声明的目录，按[协议](../packages/dsh-alcor-organizer/src/briefing-protocol.js)校验结果。[已有连接的适配器](../packages/dsh-alcor-organizer/src/briefing-connectors.js)处理邮箱和课程的专用参数。
3. [来源设置](../packages/dsh-alcor-secretary/src/briefing-sources.jsx)根据目录生成选择项。新插件默认关闭。首次启用时保存当时可见的来源和账号，用户可先选择更小的范围。新增账号不会继承旧账号的选择。
4. [生成器](../packages/dsh-alcor-organizer/src/briefing.js)按选中的范围采集。手动更新、对话与 DSH 自动化共用同一条路径。DSH 负责定时调度，各插件无需设置定时任务。
5. [简报存储](../packages/dsh-alcor-secretary/business/briefing/domain/incremental.py)把内容、来源窗口和游标一起提交。同一天的多次采集合并到同一份日报中。原文、来源标识和关联事项仍然独立。

## 授权与执行

- 浏览目录只读取元数据。用户选择范围后，生成时才读取内容。插件负责源端授权和账号校验，Alcor 在分页、模型调用和提交前复核选择。撤权会阻止后续读取和提交，已发送的内容无法撤回。
- 访问范围取插件授权与用户选择的交集。插件卸载后不再显示该来源的设置，保留已保存的偏好和历史。账号或资源标识改变时需重新选择。
- 单个来源采集失败时，其余来源仍能生成标明未覆盖范围的简报。失败的来源不推进游标。所有来源失败时保留历史结果。
- 只读接口是开发契约。DSH 插件仍是本机可执行代码，安装前需核对插件来源。简报不会向插件传递其他来源的账号、凭据或正文。

## 验证

[示例插件测试](tests/briefing-provider-example.test.mjs)覆盖发现、启停、文件夹选择、分页和增量读取。[来源适配测试](tests/briefing-adapter.test.mjs)验证身份、范围和异常目录。[生成与重启测试](tests/briefing-runs.test.mjs)覆盖三种来源共同生成、失败恢复及游标隔离。[桌面测试](tests/briefing-runs-check.py)使用独立合成插件和模拟模型检查任务生命周期。
