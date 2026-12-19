# Alcor 交互设计对照：减少查找，不增加新的页面

**建议先改能误导判断的状态，再处理视觉密度。** 同一条提醒的时间、当前回答究竟参考了什么、批量操作会影响哪些交易，都比增加新功能入口更重要。

依据：公开产品说明与其中的示例、现有 Alcor 代码，以及本机 DSH Dev 合成截图。截图编号对应验收索引中的「知识库与记忆」「账单」两组；简报为版本栏恢复后的 .18 宽窄窗口。截图来自不同开发版本，不能代表同一构建，截图上没看到某个入口也不等于功能缺失。以下列出复核点和改进建议，不是已发布功能清单。未向外部发送本机图片、代码或业务资料。

## 当前画面最值得调整的地方

| 查找任务 | 本机观察与应保留之处 | 建议及复验方式 |
| --- | --- | --- |
| 今天到底几点截止？ | 事务列表有明确截止时间，月历把事务与日程合并展示。合成周二事务在列表为 09:00；原生时区为 UTC 时，上海月历显示 17:00。 | 两处优先用同一显示时区，异区原时间放进详情，至少标出 UTC。跨午夜时连日期、所属分组一起转换；浮动时间、全天事项不平移。切换视图不应写回原件。 |
| 这次回答参考了什么？ | 知识 #02、#23 的目录、源码切换和定位原文清楚；但文档操作分两行，删除紧挨下载。 | 常用的定位、历史、信息就近保留，低频删除移入更多，保留确认。聊天中的来源按工作区、会话、轮次核对；自动检索命中不直接称作模型已引用。上一轮归档后再说“谢谢”，不能残留上一轮的来源或归档成功信息。 |
| 哪一版变了？ | 简报宽屏右侧保留版次、时间、当前选中；520px 窄屏从右侧打开。知识 #06 可以预览旧版再恢复。 | 保留简报右栏，不移回正文底部。窄屏“版本记录”和“更新历史”合为一个“更新历史 · 2”。知识版本对比默认显示新增、删除的正文，不先显示补丁行号和技术标记；恢复仍生成新版本。 |
| 这次改动会影响几笔？ | 账单 #03 多选一笔 25.80 元时仍可见期间收入、支出和结余；#58 趋势下钻时“已保存”和“已恢复 1 笔”同时出现。 | 批量操作区显示「已选 1 笔 · 支出 ¥25.80」，汇总明确为当前筛选口径。混合币种分列。分清选择本页和全部匹配。查询范围改变后收起旧成功提示，不丢失撤销入口与失败重试。 |
| 预算是否已超支？ | 账单 #48 区分已使用、剩余、可用日均和预测；示例中 130% 显示红色超支文字，但进度条仍和正常项目一样蓝。 | 将条形状态与金额语义同步，实际比例不截成 100%；保留文字“超出 ¥900.19”。预测和实际分开，不额外堆一排说明。#46 已有分类名、金额、占比及焦点边框，保留它们而非只靠图例颜色。 |
| 怎样更正记忆、退出临时模式？ | 记忆 #14、#22 的页头和内容区各有一个刷新，窄屏时第二个图标单占一行；#18 只有“暂停记忆访问”。#20 暗色偏好页分组与细线箭头清楚。 | 只保留一个刷新当前页的入口；暂停状态给「前往偏好」，不直接开回记忆。显示「默认 · Python」与「算法课 · C++」的不同作用范围，“仅此课程”不能覆盖默认。#22 的实测缺失值仍用破折号，不显示成 0。 |

时间样例是展示差异，不是同步失败的证据。[合成数据](../packages/dsh-alcor-secretary/src/dev-samples.json)中提醒为 09:00，[模拟器](../packages/dsh-alcor-secretary/business/eventkit/laboratory.py)默认 UTC、非浮动。[事务徽标](../packages/dsh-alcor-secretary/src/tasks-page.jsx)读取原时间，[月历转换](../packages/dsh-alcor-secretary/src/organizer-forms.js)按时区计算。以 2026-12-08 09:00 UTC 调用现有转换函数，在 Asia/Shanghai 非浮动结果为 17:00，浮动为 09:00。未据截图推断个人账号状态。

## 为什么这样取舍

### 对话与字号

[Slack 消息显示](https://slack.com/help/articles/213893898-Change-how-messages-are-displayed)通过减少留白与头像提高密度；[缩放](https://slack.com/help/articles/236067467-Adjust-your-zoom-level-in-Slack)则另行调整阅读比例。**密度和字号是两个问题。** 不要为了多显示一轮就缩小正文，也不要全局放大 DSH 侧栏、控件与工作区。先比对同一段中文在用户消息、助手正文、知识预览和日报中的实际字号、行高与有效行宽；沿用宿主正文基准，时间和来源才用次级文字。代码、表格可横向滚动，普通文本应换行。现有截图不含完整对话链，不能声称已实测所有对话字号。

可用 [WCAG 文字缩放说明](https://www.w3.org/WAI/WCAG22/Understanding/resize-text.html)作为检查方法：在 100%、125%、150%、200% 逐档查看，中英混排、长 URL、公式、输入框、按钮和聚焦位置均应可达。它不是统一指定某个像素值的依据。

### 简报与版次

[Apple News 的 Today](https://support.apple.com/guide/iphone/see-news-stories-chosen-just-for-you-iph5b557ed3d/27/ios/27)把多个来源的重点合在一处；[Google Docs 版本历史](https://support.google.com/docs/answer/190843?hl=en)将版本选择放在右侧。Alcor 适合借鉴前者的编辑顺序与后者的位置，不照搬无限新闻流：标题和导语之后，优先让人看到要处理的事、时间和已有状态，相关证据按需展开，不按插件强制分栏。日期历史负责选哪天、右栏负责选哪版。真实安排与建议在文字和节点形态上都区分，不能把建议时间自动变成日历事件。

### 账单、筛选与批量

[Actual 报表](https://actualbudget.org/docs/reports/custom-reports/)区分时间范围及统计对象；[筛选](https://actualbudget.org/docs/transactions/filters/)区分过滤总额与选中部分；[批量修改](https://actualbudget.org/docs/transactions/bulk-editing/)先筛选再选择字段。Alcor 的明细、月账单、年账单、预算四个入口足够。图表下钻应继承日期、币种、口径和筛选，返回恢复原滚动位置。不能把拆分的每个子项都按整笔总额计入，也不能仅凭两条时间相近、金额相同的流水自动合并。参考[预算追踪](https://actualbudget.org/docs/getting-started/tracking-budget/)区分实际、预算和预测；不沿用可能自动创建实际流水的[计划交易](https://actualbudget.org/docs/schedules/)。

### 事务与日程

[Apple 日历中的提醒事项](https://support.apple.com/en-in/guide/reminders/remn2ff3b312/7.0/mac/27)允许在日历中操作提醒；[Todoist 的日期与期限](https://www.todoist.com/help/todoist/features/introduction-to-deadlines-in-todoist-uMqbSLM6U)区分计划处理和硬截止时间。保留同一原件和多个视图；“今晚计划处理”不修改“周五截止”。对重复事项，完成后核对原件和下一次实例，未核实不要显示为已完成，也不要自行复制下一条。

### 设置、记忆与文档

[Windows 设置指引](https://learn.microsoft.com/en-us/windows/apps/design/app-settings/guidelines-for-app-settings)与[开关指引](https://learn.microsoft.com/en-us/windows/apps/develop/ui/controls/toggles)强调即时生效和按需显示子项。日常开关成功后用状态本身反馈；失败恢复原状态并在对应行显示原因。清空、删除、外部发送等操作不能因为精简页面而省去必要确认。长说明不抢占首屏。整行展开用右侧细线箭头，依 [WAI-ARIA 展开模式](https://www.w3.org/WAI/ARIA/apg/patterns/disclosure/)支持键盘与读屏，不额外显示原生实心三角。

[记忆与知识交互专项](context-research.md)给出 ChatGPT、Claude、NotebookLM、Obsidian 的产品依据。重点是可以回到来源、局部纠错、历史可比较，而不是把每次后台检索都变成一张通知卡。
