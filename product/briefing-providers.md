# Alcor 简报信息来源协议

开发者在自己的 DSH 插件里提供目录和分页读取两个只读工具。插件负责账号、资源权限、筛选、原文链接和增量查询。Alcor 展示范围选择，读取已启用的来源并编排简报。DSH 负责工具注册和调度。整体分工见[简报插件适配](briefing-plugin-adapters.md)。

## 运行独立示例

[示例笔记](examples/briefing-notes/index.mjs)只使用合成数据和宿主的工具接口，没有 Alcor 源码依赖。示例目录在主包之外，具备独立的 [DSH 注册文件](examples/briefing-notes/cordis.patch.yml)和[私有包清单](examples/briefing-notes/package.json)。

在 Alcor 仓库根目录运行以下命令，生成单独的本地测试包。

```sh
mkdir -p .local/examples
npm pack ./product/examples/briefing-notes --ignore-scripts --offline --pack-destination .local/examples
```

1. 在隔离的 Mac DSH 测试 Profile 安装 Alcor，再单独安装上一步生成的笔记包并重启。进入「简报设置 → 信息来源」，确认「示例笔记」默认关闭。
2. 打开「示例笔记」，勾选「学习」、取消「工作」并保存范围，再启用来源。生成简报应只收到读书会笔记。停用插件并重启后，来源从目录中消失。
3. 开发自己的插件时，替换示例包名、注册 ID、工具前缀和数据读取逻辑。提供稳定的来源与账号 ID，并在每次读取时校验真实授权。示例没有外部账号，不能直接用作生产授权实现。

## 发现

第三方插件注册同前缀的两个只读 DSH 工具：`notes_briefing_sources` 和 `notes_briefing_fetch`。前缀由 1–64 个英文字母、数字、下划线或连字符组成；使用本插件独有名称，`elearning` 保留给旧课程服务兼容。只提供一个工具不会触发发现。新来源默认关闭，停用后不再显示已卸载插件的设置；已保存的选择仍保留供恢复，不是访问授权。

目录调用传入 `{}`。不要在此时申请身份授权、登录远端、抓正文或启动全量扫描。直接返回以下对象（也兼容 MCP 的 `structuredContent.value`）：

```json
{
  "label": "笔记",
  "description": "最近更新的笔记",
  "incremental": true,
  "link_fields": ["url"],
  "sources": [{
    "id": "inbox",
    "account_id": "notes-local-1",
    "label": "个人笔记",
    "filters": [
      {"key":"folders","label":"文件夹","lazy":true,"options":[]},
      {"key":"kinds","label":"类型","options":[{"id":"note","label":"笔记"},{"id":"todo","label":"待办"}]}
    ],
    "defaults": {"kinds":["note"]}
  }]
}
```

- 来源 ID 在本插件内稳定，由 1–80 个字母、数字或 `._:-` 组成。账号使用稳定的不透明 ID，不放用户名、令牌或路径。每个账号内同一个来源只返回一次。Alcor 用 `plugin:notes:inbox` 与账号 ID 识别该来源，按 `plugin:notes` 统一启停。
- 单个目录最多返回 200 个来源。一次保存的来源配置最多 20 条，单个来源最多 16 组多选过滤项，每组最多 1000 个选项。选项 ID 是字符串；`defaults` 和用户选择均为非空 ID 数组。没有选择的过滤项按插件当前许可范围内的全部处理；清空不等于扩大到全部。关闭整个来源请使用来源开关。
- 声明 `lazy:true` 时，仅在用户进入范围设置后以 `{"source_id":"inbox","account_id":"notes-local-1","include_options":true}` 再调用目录，返回同一结构和授权范围内完整的 `options`。不要向模型开放账号授权管理入口。设置页的选择只能进一步收窄范围。
- 目录只提供元数据，不接受自定义调用名或可执行内容。接口字段与长度校验见 [briefing-protocol.js](../packages/dsh-alcor-organizer/src/briefing-protocol.js)。

## 采集

开启后调用同前缀的 `notes_briefing_fetch`。示例入参：

```json
{"source_id":"inbox","account_id":"notes-local-1","since":"2026-12-12T16:00:00Z","until":"2026-12-13T16:00:00Z","offset":0,"limit":100,"filters":{"folders":["personal"],"kinds":["note"]},"cursors":{"latest":"12"}}
```

仅声明增量能力时传入 `cursors`。首次读取或账号、工具、筛选范围改变后从空对象开始。各页接收本次采集开始时的游标，用 `offset` 翻页。返回的游标是 JSON 对象，各页按键合并，同名键以后页为准。嵌套对象、数字、布尔值和空值在重启后保留原类型，插件的 `until` 键与宿主的时间窗口分开存储。插件复查当前账号、权限及筛选项，校验分页窗口，不能把过期、越界或空选择当成全量授权。只返回本次请求对应的账号与来源。窗口是带时区的绝对时间，不要用截止时间冒充新消息到达时间。示例返回：

```json
{
  "source_id":"inbox",
  "account_id":"notes-local-1",
  "items":[{
    "source_id":"note-13",
    "title":"评审时间变动",
    "occurred_at":"2026-12-13T02:00:00Z",
    "snippet":"评审改为下午三点。",
    "url":"https://example.org/notes/13",
    "payload":{"entity_id":"review-1","briefing_fact":"评审改为下午三点。"}
  }],
  "next_offset":null,
  "cursors":{"latest":"13"},
  "errors":[]
}
```

每页最多 100 条，`next_offset` 必须递增，最后一页为 `null`。返回的游标是提议值，不要在读取时自行提交。失败或部分缺失通过 `errors` 返回简短原因，不包含凭据或原文。失败不等于无新信息，其他可用来源仍可参与收集。来源停用、账号或范围改变后原授权不可复用。

可用稳定的 `payload.entity_id` 关联更新和已有事项。可选的 `payload.briefing_decision` 提供该条的收录依据、栏目、分数、摘要与事实内容，不指定 Alcor 的条目 ID。没有明确判断的内容交由编排模型处理；`briefing_group` 只用于同类非待办提示。

## 兼容路径

内置邮箱和独立 eLearning 保留各自的授权与访问方式，见[兼容适配器](briefing-plugin-adapters.md#支持范围)。学校插件提供 `briefingProvider()` 时，Alcor 调用其 `sources` 和 `fetch` 服务，经相同的目录与页面校验。这样完整课程目录可以留在插件内部。旧版沿用 `elearning` 标识、账号、课程范围与已关联事项，MCP 每页最多读取 50 条。保留旧策略中已明确排除的类型。

## 合约测试

在完成[原生测试依赖准备](../AGENTS.md)的 Alcor 仓库中运行下列命令。测试使用合成来源，无需登录学校或邮箱。

```sh
node --test product/tests/briefing-provider-example.test.mjs product/tests/briefing-adapter.test.mjs product/tests/briefing-source-selection.test.mjs product/tests/briefing-runs.test.mjs
```
