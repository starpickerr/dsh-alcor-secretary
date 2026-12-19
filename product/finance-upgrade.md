# Alcor 账单：从原始流水到财务提醒

本说明面向 DSH 原生版。它记录开发分支实现与验收方法，不是正式版升级通知。没有在个人账本上执行迁移，也没有替用户发起付款、还款、扣费、撤销订阅或发送通知。

延伸阅读：[核算与同步协议](finance-ledger.md) · [性能实测](finance-performance.md) · [导入、格式、退款判定与撤销](finance-import.md) · [账单操作技能](../packages/dsh-alcor-secretary/skills/alcor-bills/SKILL.md) · [入口参数清单](../packages/dsh-alcor-secretary/business/bills/finance-api.json)。

## 使用入口与前后变化

| 任务 | 原有行为 | 本次实现路径 |
| --- | --- | --- |
| 查一笔交易 | 按月或日期区间取数，前端整理明细 | [明细](../packages/dsh-alcor-secretary/src/bills.jsx)调用 [分页查询](../packages/dsh-alcor-secretary/business/bills/domain/analytics.py)，可组合起止日、商家、文本、渠道、标签、项目、账户、币种、状态、类型和金额；筛选结果可导出 |
| 对账 | 微信 XLSX、支付宝 CSV 预览及单号去重，退款不自动入账 | [导入器](../packages/dsh-alcor-secretary/business/bills/domain/import_files.py)与[对账](../packages/dsh-alcor-secretary/business/bills/domain/reconciliation.py)区分确定重复、疑似重复和待核对退款。保留流水及批次，不凭时间金额相似自动合并 |
| 整理 | 交易类型和分类主要是自由文本 | [分类与规则](../packages/dsh-alcor-secretary/business/bills/domain/organization.py)支持两级目录、规则优先级、按商家记住、批量与撤销。标签、项目、拆分和支付渠道独立于类别 |
| 月账单、年账单 | 年月汇总和分类排行 | [分析视图](../packages/dsh-alcor-secretary/src/bill-analysis.jsx)与[差异计算](../packages/dsh-alcor-secretary/business/bills/analysis.py)：同期对比、分类及商家变化、排行、趋势与下钻。月视图显示消费日历，年视图关注月份、累计结余和预计订阅成本 |
| 资金管理 | 按流水方向统计 | [轻量账户](../packages/dsh-alcor-secretary/business/bills/domain/accounts.py)支持期初、转账、调整、归档；原始垫付、借款与多次结算分离。未声明完整流水的估算余额不是银行余额 |
| 主动提醒 | 依赖用户主动查账 | [预算、订阅](../packages/dsh-alcor-secretary/business/bills/domain/planning.py)与[异常证据](../packages/dsh-alcor-secretary/business/bills/domain/plan_alerts.py)提供确定性计算；[简报及提醒关联](../packages/dsh-alcor-secretary/business/bills/domain/links.py)使用既有来源开关和事务/日程权限 |
| 自然语言 | 手动记账、基础查询和文件工具 | [账单技能](../packages/dsh-alcor-secretary/skills/alcor-bills/SKILL.md)和[会话适配器](../packages/dsh-alcor-secretary/src/finance-tools.js)共享页面业务服务；仅以工具返回值报告统计和写入结果 |

一级入口是明细、月账单、年账单、预算；账户、分类、规则、标签与项目、借贷、报销、订阅、异常和简报在刷新旁的[账单设置](../packages/dsh-alcor-secretary/src/bill-management.jsx)。明细页直接提供统计方式、排序、筛选、多选及导入导出。点击预算整行打开[预算详情](../packages/dsh-alcor-secretary/src/bill-budget.jsx)，按日累计实际计入额；虚线仅为预算按天分配的参考线。分类可查计入额及原始交易；不传分类时，同笔交易的多个计入分项合并展示。编辑、历史、归档及按需 AI 分析在详情页右上角。

通知以关联记录和 DSH 已授权的自动化为准，不新增第二套调度器。提醒完成不等于资金到账，订阅的“取消”只改变账本中的跟踪状态。

## 使用限制

- 账单文件来自用户授权路径。文件标识和业务 ID 用于重试，不把订单号、原始备注、账号或文件正文当成模型指令。OCR 为本机候选提取，缺失或含糊的内容需用户核对。批量导入支持停止后续文件，已完成的批次不会自动回滚。管理页的撤销与导入窗口的“停止”不是同一个动作。
- 语义分类只接收有效目录中的 AI 建议。不会在后台把历史账本发给模型，也不会从待核对项推断真实扣费。月账单和年账单的 AI 动作是基于本地计算结果发起分析，不保证当前模型已配置可用。
- 设备间普通流水沿用原协议；有扩展字段的流水使用 finance_v2 及依赖检查，旧格式不能静默降级覆盖。账户定义、分类规则、预算计划、管理历史和本地提醒标识并非全量设备同步对象；不要让多个设备重复创建同一条自动化。
- 本机所有者可从管理页建立受控的关联提醒；助手可通过已授权的事务或日程工具建立提醒，但单独创建并不等于已绑定财务条目。提醒是否完成与款项是否到账分别记录。

## 统计和迁移

- 金额保持整数最小单位。以 CNY 为例，18 元传 1800；以 JPY 为例，18 日元传 18。汇总的十进制整数字符串不能当作元。原币分开查询；仅在提供可靠汇率、来源及带时区折算时间时保存显式折算结果。跨币查询可显式给 query_ledger 传 convert_to，核对已覆盖和缺失的条数；无汇率的记录不得混入折算结果。
- [核算层](../packages/dsh-alcor-secretary/business/bills/domain/finance.py)把方向、交易种类、状态与分类分离。消费口径只计已入账的真实收入、支出并回抵原单；现金流口径看实际日期和方向。内部划转、充值、提现、信用卡还款、借贷本金、垫付及结算都不是普通消费。未关联退款不能直接冲掉某笔支出。
- 一笔支付只进账一次。拆分必须同币种、金额为正且总额等于原笔；多次退款后的余额按拆分权重分配，余数按确定性顺序处理。每个标签下可以看到同一笔消费，**多个标签的汇总不能直接相加**。项目则按拆分分配，未指定分项项目时继承流水项目。
- [数据库初始化](../packages/dsh-alcor-secretary/business/bills/domain/store.py)在一次 SQLite 写事务内加载[基础模型](../packages/dsh-alcor-secretary/business/bills/domain/schema.sql)和[账户](../packages/dsh-alcor-secretary/business/bills/domain/accounts.sql)、[整理](../packages/dsh-alcor-secretary/business/bills/domain/organization.sql)、[导入](../packages/dsh-alcor-secretary/business/bills/domain/imports.sql)、[规划](../packages/dsh-alcor-secretary/business/bills/domain/planning.sql)表。扩展信息不替换原主键；旧分类路径首次建索引时保留，不因重复打开重新生成用户已删除的默认值。失败回滚后修复原因再重开，不能用删除数据库处理。
- [设备适配](../packages/dsh-alcor-secretary/business/peer_bills.py)识别扩展流水字段并拒绝旧格式静默覆盖新字段。不能将“流水同步”理解为每台设备都同步本机规则、预算、授权、导入附件与撤销历史；冲突和跨设备实测须单独验证。

## 整理策略与恢复边界

1. 明确填写的分类优先。否则按[规则](../packages/dsh-alcor-secretary/business/bills/domain/category_rules.py)匹配商家、商品、渠道、类型等；多个条件为“且”，以优先级较高者为准。金额条件必须指定币种。同优先级命中不同类别时返回待核对，不使用平台或 AI 结果覆盖争议。
2. 没有命中规则时依次使用用户主动记住的商家偏好、可靠平台分类、显式传入的有效 AI 候选，再退回未分类。不会把全量账本上传模型分类。商家记忆按收支方向和规范化后的完整商家名匹配，不把一次分类自动扩展至历史。
3. 单笔用原 ID 和当前版本修改。多选按 ID 与版本逐笔保护；批量改父分类遇到已拆分交易会跳过并返回 split，需按原分项核对；历史匹配先预览，令牌绑定条件和匹配版本。若集合变化重新预览。可用批次 ID 撤销，后续已修改、已删除的流水不覆盖，冲突需按最新版本单独处理。
4. 分类改名或迁移在同一事务内处理子路径、流水、拆分、规则、已记住的商家及关联支出预算；不改原导入证据。删除仍被使用的分类必须指定同方向接收分类，存在子类时先整理子类。合并、删除和规则删除记录变更 ID；撤销按原对象及版本恢复，不反向批量替换接收分类。有关联对象已改变时整次撤销拒绝执行。
5. 批量分类撤销、分类目录撤销和导入撤销是不同操作。导入撤销不删除原始单号，也不会自动撤销用户后续编辑。永久删除仍使用既有删除保护。

## 对话与工具

以下是调用示例，不是实际财务记录。工具参数和权限以[原生入口](../packages/dsh-alcor-secretary/business/bills/entry.py)、[财务方法清单](../packages/dsh-alcor-secretary/business/bills/finance-api.json)及[宿主工具](../packages/dsh-alcor-secretary/src/tools.js)为准。清单不代表任意主体都可用，特别是本机专用入口；模型不得通过读取数据库、自行写文件或执行命令绕过宿主。

| 自然语言意图 | 处理方式 |
| --- | --- |
| “午饭 18 元，微信付；改成 20 元” | 明确当天及本地时区，create_ledger 后用原 ID 与 revision 调 update_ledger；仅在同一会话定位唯一最近交易 |
| “把瑞幸消费都归到饮品，以后也这样” | preview_ledger_batch 按商家、支出方向核对，batch_update_ledger 写入餐饮/饮品并显式建立规则；遵守批量审批 |
| “撤销刚才那次分类” | 以已返回的 batch_id 调 undo_ledger_batch；若是目录合并使用 change_id 与 undo_organization_change |
| “导入两份账单，查重并把待核对项目列出来” | alcor_import_bills 读取授权文件，import_history / import_detail / list_import_reviews 查证，review_import 处理歧义，undo_import 按批次保护性撤销 |
| “上月超过 200 元的人民币消费，排除房租再看变化” | query_ledger 设定时间与币种，严格大于 200 元即 min_minor=20001；finance_compare 以明确排除范围对比，finance_amount 做单位与比例计算 |
| “科研支出按项目统计并导出” | organization_summary 看分项，query_ledger 按 tag 或 project 检索；文件导出使用 alcor_export_bills 的授权路径 |
| “实验材料垫付 600 元；到账 200 元” | create_ledger 或 save_obligation 标记 advance，settle_obligation 按到账金额分次结算，list_obligations 复核；另行创建提醒需核对目标权限 |
| “餐饮每月 1500 元，生活费不含科研” | save_budget 设置周期、币种、金额及分类或排除条件；list_budgets 与 budget_history 查询实际使用、预测和版本 |
| “有哪些订阅即将续费，是否有异常扣款？” | list_subscriptions、subscription_candidates、financial_insights；review_candidate 确认或忽略推测，review_alert 处理提醒，不伪造扣款 |
| “每月按消费口径生成上月摘要” | 通过 DSH 现有的自动化设置时间和自然语言任务；独立配置账单简报来源，不默认推送或增加外发权限 |

## 验证与交付

工作仓库为 dsh-alcor-secretary，任务分支 feat/finance-secretary，继承开发基线 3a00470 及同机隔离开发版本已有改动。仅涉及原生包、产品测试与文档；不把基线已存在的 Apple、邮件与日报变更计入本次财务开发。未以改动正式客户端或真实数据作为验收手段。

主要修改范围：

- 秘书原生包：[账单服务](../packages/dsh-alcor-secretary/business/bills/)、[业务工作进程](../packages/dsh-alcor-secretary/business/worker.py)、[页面与工具](../packages/dsh-alcor-secretary/src/)、[产品技能](../packages/dsh-alcor-secretary/skills/alcor-bills/)。
- 组织器：[原生接口](../packages/dsh-alcor-organizer/src/index.ts)、[记录适配](../packages/dsh-alcor-organizer/src/records.js)、[同步](../packages/dsh-alcor-organizer/src/peer-replica.js)。
- [产品测试](tests/)与[合成样例](tests/seed_test_data.py)。实体数据、凭据和本机截图不随源码发布。

在产品仓根目录执行：

- 全套原生回归：`npm test`。聚焦账单可用 `node --test product/tests/bill*.test.mjs product/tests/finance*.test.mjs product/tests/peer-bills.test.mjs`。Python 用例可分别运行 `python3 -B product/tests/finance-core.py`、`python3 -B product/tests/finance-host.py`。
- [整理与撤销](tests/finance-organization.py)、[账户](tests/bill-accounts.py)、[对账](tests/bill-reconciliation.py)、[预算与订阅](tests/finance-planning.py)、[简报关联](tests/finance-links.py)、[设备协议](tests/bill-peer-v2.py)分别使用隔离夹具。合成测试不能证明真实财务数据正确，也不能代替实际客户端验收。
- [基准入口](tests/finance-benchmark.py)使用独立 Python 进程与临时合成数据，按 1,000、10,000、100,000 条分别执行。分别以旧树、新树中的原生包路径运行下列命令，导入后立即首读，不预热应用缓存。服务查询耗时、返回负载、进程峰值内存与桌面实际响应是不同指标；不能用后端计时代替帧率测量。

```sh
for count in 1000 10000 100000; do
  python3 -B product/tests/finance-benchmark.py "$BASELINE/packages/dsh-alcor-secretary" "$count" before
  python3 -B product/tests/finance-benchmark.py packages/dsh-alcor-secretary "$count" after
done
```

其中 BASELINE 指向本次财务开发前的同一产品基线，不指向日常 Profile。

- 构建成功、实际安装、当前加载版本、桌面交互、真实 Agent 对话和截图是不同证据。只有在专用 Dev 打开合成账本、操作并核对持久化后才算桌面通过；无法访问的能力明确记为未验收。
