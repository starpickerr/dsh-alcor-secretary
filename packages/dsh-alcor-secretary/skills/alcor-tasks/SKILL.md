---
name: alcor-tasks
description: 管理 Alcor 事务：新增、查询、完成、修改待办和重复任务，检查重复事务，设置截止时间和 Apple 提醒。
---

# 事务

使用 `alcor_business`，`domain="tasks"`。下面 JSON 都是该工具的完整入参；日期、时间和 ID 仅为示例，按用户实际意图填写。工具和页面共用数据，无需让用户到页面重新操作。

事务数据以当前工具返回为准，不搜索旧版 Stella 归档、不读取或修改 SQLite 文件。工具未开放时如实说明，不能以旧技能或直接访问数据库代替。

新增事务的业务字段必须包在 `arguments.payload` 中。日常状态使用 `todo`（未完成）或 `completed`（完成），不要把界面文字“待处理”当枚举。`due_on` 是日期，`due_time` 是当地 HH:MM，`timezone` 是 IANA 时区。

```json
{"domain":"tasks","method":"create_todo","arguments":{"payload":{"title":"每日复习","due_on":"2026-11-06","due_time":"20:00","timezone":"Asia/Shanghai","repeat_frequency":"daily","repeat_interval":1}}}
```

频率：`none` 一次、`daily` 每天、`weekly` 每周、`monthly` 每月、`yearly` 每年。自定义每两周用 `weekly` 和 `repeat_interval:2`；周几用 `repeat_days:[0,2]`（周一、周三；0–6）。重复任务必须有 due_on，可用 repeat_until 指定结束日期。重复事务只创建一个系列。

`due_time` 指截止时间。只要求截止时不要加通知。用户要求每天 20:00 复习、提前 15 分钟提醒时，使用相对截止时间的 `alarms`，偏移量单位是秒，负数表示提前。

```json
{"domain":"tasks","method":"create_todo","arguments":{"payload":{"title":"每日复习","due_on":"2026-11-06","due_time":"20:00","timezone":"Asia/Shanghai","repeat_frequency":"daily","repeat_interval":1,"alarms":[{"offset":-900}]}}}
```

一次性指定通知时间可用 `alarms` 中的 `absolute`，传带时区的 ISO 8601 时间。修改提醒前读取原列表，保留未要求变更的项。只改标题或备注时省略 `alarms` 和 `remind_at`。用户明确移除全部提醒时传 `alarms: []`。不要同时传两种提醒字段。写入后核对返回的 `alarms`，无法核实时说明当前状态，不承诺设备已收到通知。

查询与定位：

```json
{"domain":"tasks","method":"list_todos","arguments":{"include_completed":false}}
```

列表返回 items、total、next_offset。每页默认 20 条，在 arguments 中传 offset 和 limit（1 至 50）翻页。按 ID 查询详情。

检查重复事务时用 `include_completed:true` 查询，按返回的标题、课程或来源、截止时间、重复序列和父子关系核对候选；同名的循环任务历史或不同来源不直接判为重复。先报告候选和依据，用户未要求合并或删除时不修改数据。

从返回结果取得真实 ID。`get_todo` 传 todo_id；`update_todo` 传 todo_id 和 payload（仅修改字段）；`complete_todo` 传 todo_id 和 completed 布尔值。重复事务的完成由服务推进下一次，不把原序列直接改成永久完成。

用 `categories` 查询 Apple 清单，创建时可用 `category_id` 指定可写清单。已有 Apple 提醒的跨清单移动在系统提醒事项中完成。不要向 Apple 写入 `flagged`、`checklist` 或消息通道通知设置。字段不明确时查询单个方法。

```json
{"domain":"tasks","method":"catalog","arguments":{"method":"update_todo"}}
```

修改、删除先定位唯一目标；失败或超时先查已保存对象再决定是否重试，不能重复创建。Apple 来源以服务返回的同步结果为准，保存本地不代表已写入 Apple。
