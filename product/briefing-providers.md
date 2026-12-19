# Alcor 简报信息来源协议

提供方负责账号授权、业务范围、筛选、原文链接和增量查询。Alcor 负责展示配置、组合已启用的来源、收集、编排与展示；不加载插件提供的脚本或 HTML，不给插件配置定时器。自身的工具/服务仍由官方 DSH 管理。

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

- 来源 ID 在本插件内稳定，1–80 个字母、数字或 `._:-`；账号使用稳定不透明 ID，不放用户名、令牌或路径。每个账号内同一个来源只返回一次。Alcor 用 `plugin:notes:inbox` 与账号 ID 识别该来源，按 `plugin:notes` 统一启停。
- 目录最多 200 个来源，单个来源最多 16 组多选过滤项，每组最多 1000 个选项。选项 ID 是字符串；`defaults` 和用户选择均为非空 ID 数组。没有选择的过滤项按插件当前许可范围内的全部处理；清空不等于扩大到全部。关闭整个来源请使用来源开关。
- 声明 `lazy:true` 时，仅在用户进入范围设置后以 `{"source_id":"inbox","account_id":"notes-local-1","include_options":true}` 再调用目录，返回同一结构和授权范围内完整的 `options`。不要向模型开放账号授权管理入口。设置页的选择只能进一步收窄范围。
- 目录只提供元数据，不接受自定义调用名或可执行内容。接口字段与长度校验见 [briefing-protocol.js](../packages/dsh-alcor-organizer/src/briefing-protocol.js)。

## 采集

开启后调用同前缀的 `notes_briefing_fetch`。示例入参：

```json
{"source_id":"inbox","account_id":"notes-local-1","since":"2026-12-12T16:00:00Z","until":"2026-12-13T16:00:00Z","offset":0,"limit":100,"filters":{"folders":["personal"],"kinds":["note"]},"cursors":{"latest":"12"}}
```

仅声明增量能力时传入 `cursors`。插件复查当前账号、权限及筛选项，校验分页窗口，不能把过期、越界或空选择当成全量授权。只返回本次请求对应的账号与来源。窗口是带时区的绝对时间，不要用截止时间冒充新消息到达时间。示例返回：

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

eLearning 作为首个课程实现，使用已安装的 Cordis 连接对象提供 `briefingProvider().sources(...)` 和 `fetch(...)`，经同一目录和页面校验。此传输避免将完整课程目录变成模型工具。保留原 `elearning` 来源与账号标识、原课程授权和关联关系。旧策略中明确排除的类型默认关闭，模型模式仍交给模型；公告、作业、测验、单项成绩、课程总评、文件可独立选择。课程权限由学校插件管理，简报限定的课程不可超出插件授权。MCP 分页上限为 50。模拟开发环境使用本地课程，不连接真实账号。

内置邮件与旧 eLearning 通过[兼容适配器](../packages/dsh-alcor-organizer/src/briefing-connectors.js)读取；不会对所有 MCP 工具执行通配发现。已安装的旧连接仍受账号启停、产品权限和简报来源开关约束。

检查：在 Alcor 仓运行 `node --test product/tests/briefing-adapter.test.mjs product/tests/briefing-source-selection.test.mjs`，在 eLearning 仓运行 `node --test tests/briefing-provider.test.mjs tests/dev-school.test.mjs`。均使用模拟服务。
