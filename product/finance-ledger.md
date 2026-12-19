# 个人账单：流水、汇总与升级

本文针对原生 Alcor 账单所有者，不涉及旧桌面实现。这里说明的是程序的统计口径，不是银行对账单或税务意见。实现入口为[业务服务](../packages/dsh-alcor-secretary/business/bills/domain/service.py)、[计算规则](../packages/dsh-alcor-secretary/business/bills/domain/finance.py)、[查询与分析](../packages/dsh-alcor-secretary/business/bills/domain/analytics.py)。

## 一笔流水有几个维度

- `amount_minor` 是正整数，方向由 `entry_type`（income 入账、expense 出账）给出；`kind` 表示业务语义。原有 `txn_type`、`category` 仍保留原值，不因自由文本包含“退款”等字样就修改旧交易。
- `status=posted` 才入账。pending、reversed 可以查询，不参与报告、预算或清偿；reversed 是作废，不代表实际另有一笔退款。真实返款要另记流水。
- `channel` 是支付途径，`account_id` 是资金账户，`to_account_id` 是转入端。未启用轻量账户也能记账。期初余额与完整性由用户声明，缺少历史时只列估计值。
- 分类描述用途，项目和多个标签提供其他视角。拆分项记在原流水上，不插入额外付款。拆分金额必须精确等于原金额；多个标签可以分别命中同一交易，不能将标签小计相加当作总支出。
- 原币种不变。JPY 等按 0 位、CNY/USD 等按 2 位、KWD 等按 3 位、CLF/UYW 按 4 位处理。金额不作浮点数运算。单笔上限为 SQLite 有符号 64 位正整数；汇总使用任意精度整数，向界面返回十进制字符串。旧快照表超出整数范围时拒绝存储，不能截断；请用新版分析接口。

## 记账与预算

下表以 posted 为前提。现金流口径按发生日的入/出方向分别计数，消费口径按原交易归属。结余 = 实际收入 − 实际消费，净支出 = 实际消费 − 实际收入。账户间的同一笔转移只有一条流水；查看转入账户时方向为入账，查看转出账户时为出账；全账现金流展示原始流水方向，不表示净资产变动。

| kind | 收入或消费 | 预算 | 账户及未结清事项 |
| --- | --- | --- | --- |
| income | 实际收入增加 | 不占用 | 账户增加 |
| expense | 实际消费增加 | 默认计入，可逐笔排除 | 账户减少 |
| transfer、topup、withdrawal、credit_repayment | 均不计收入或消费 | 不占用 | 双端转移一减一增；单边导入只计已知方向 |
| refund | 不作收入；若关联，抵扣原始支出 | 冲减原预算占用 | 退款当日流入，未匹配时不猜测原单 |
| lend、loan_collection | 本金不计消费或收入 | 不占用 | 借出为流出、债权增加；还入时流入、关联后减少债权 |
| borrow、loan_repayment | 本金不计收入或消费 | 不占用 | 借入为流入、债务增加；还款时流出、关联后减少债务 |
| advance、reimbursement | 代垫不计个人消费，报销不计收入 | 不占用 | 垫付流出、待报销增加；到账流入、关联后减少待报销 |
| adjustment | 不计消费或收入 | 不占用 | 按方向调整账面余额 |
| reversal | 已关联时反向冲减原收入或支出 | 关联支出后冲减原预算 | 按反向流水入账；未关联时不调整消费 |

同币种结算通过 `original_id` 关联本机原流水。原单与结算都在同一写事务校验，累计不得超过原始金额，修改原单金额、类型、状态或币种时也复核关联。已关联原单不能直接删除。分次、跨期退款按剩余金额比例分摊各拆分项，余数从大到小分配，保证最小单位之和不变。例：12 月消费 50 元，次年 1 月退回 15 元与 5 元；12 月实际消费为 30 元，12 月现金流出为 50 元，1 月现金流入为 20 元，1 月实际收入不增加。

## 查询口径

- `query_ledger` 接受闭区间 start/end、q、counterparty、category、tag、project、account_id、channel、currency、status、kind、entry_type、min_minor、max_minor、fixed、exclude_budget、sort、offset、limit。分页最多 500 条，汇总按筛选后的全部记录。分类与项目同时筛选时必须在同一拆分项匹配；明细仍展示完整原单，汇总只计匹配部分。
- `basis=consumption` 为消费口径，`cash` 为现金流口径；`budget_minor` 始终按实际预算消费。默认以流水原始日期为准；显式传 IANA 时区时，将带偏移时间转换到该时区，历史未携带偏移的本地时间按原墙钟保留。月、年报告未结束时比较上月、上年同等进度，月末截取至当月最后一天，闰日同比对齐至上年 2 月末。
- `finance_report` 返回当前及上期范围、趋势、累计结余、分类变化、商户、大额明细、分类细项、固定与可变支出、日均与月均。`ledger_periods` 只列有流水的年月与币种，不读取整份历史报告。各币种默认独立。
- 可选 `fx={currency:"CNY",rate:"0.0500",at:"2024-02-01T00:00:00+08:00",source:"用户提供"}`，即一单位原币兑换多少目标币。使用精确分数，最后在目标币最小单位四舍五入。未传、无时区、缺来源、错误币种或非正十进制字符串不作推断。变更原币种时必须清除或重设汇率。`query_ledger(convert_to="CNY")` 在原币分组之外额外给出已覆盖笔数、缺失笔数、折算小计与报价来源（前 50 组及总数）；只计 posted，只用同币原值或该笔直接报价，不借用其他流水汇率，不联网。来源字段是用户提供的依据，系统不为其真实性背书。

## 迁移与恢复

[SQLite 表定义](../packages/dsh-alcor-secretary/business/bills/domain/schema.sql)和[存储事务](../packages/dsh-alcor-secretary/business/bills/domain/store.py)在明确的业务库上执行。新建和旧库升级共用幂等 DDL 和单次写事务；检查列后补 revision、requires_v2，版本记录在 ledger_versions。老流水不要求存在扩展行，查询时按旧方向与空扩展读取。原表、ID、原始文本、来源去重键、账单备注与操作回执不改写；不读取个人 Profile 自动做迁移演练。

| 本机数据 | 职责 |
| --- | --- |
| financial_events、ledger_entries、planned_payments | 保留原有事件和计划，不将预测自动变为已付款 |
| ledger_extensions | 与 ledger_entries 一对一，承载业务类型、关联、账户对端、标签、项目、渠道、拆分、汇率、固定/预算标记 |
| ledger_epoch、ledger_dirty_periods | 事务提交后缓存失效、按受影响年月与币种延迟重算兼容快照 |
| bill_import_sources、bill_import_batches、bill_import_rows | 原始身份、批次与核对历史，参见[导入说明](finance-import.md) |
| bill_categories、bill_category_rules、bill_merchant_preferences、bill_organization_batches | 分类、规则、商户选择与批量修改回执 |
| bill_accounts、bill_obligation_details | 账户与未结事项详情 |
| bill_plan_versions、bill_plan_reviews | 预算、订阅的本机版本与风险处理状态 |

失败会回滚同一事务中的结构和写入。重试前确认同一个库的 integrity_check、foreign_key_check、账单 ID 集合与导入关联；不要删除数据库或以启动旧版写库作为回滚。升级前如需备份，使用 SQLite 一致性备份，勿单独复制仍有 WAL 写入的主文件。恢复需先停写，核对备份完整性与恢复点之后的新交易。正式数据未用于测试。

## 多设备边界

[账单复制适配](../packages/dsh-alcor-secretary/business/peer_bills.py)与[设备协商](../packages/dsh-alcor-organizer/src/peer-replica.js)保留原有授权、签名、回执及冲突检查。无扩展的普通旧账事件不改变形状；新扩展随流水放入 finance_v2，关联导入流水用 import:来源键重定位，不假设两端本地随机 ID 相同。先到的结算等原单到达后重试。多端并发更改已扩展流水时不能用旧版无扩展内容覆盖新语义。

新端通过 roster 返回支持版本，接收端仅在双方支持时请求扩展。旧设备继续收普通事件，扩展事件不降级投递，新端提示不兼容；升级后使用独立的 bills:v2 游标重放，原事件 ID 去重。旧设备可能看不到退款、调整等新交易，不宜在升级前据其历史统计做决策。同步的是已授权账单域交易事实，不是账号凭据、设备提醒、导入原始文件或完整业务库。分类规则、预算及订阅计划、账户定义、附件与批次历史仍为本机配置；连同流水传输的是分类/标签值及账户引用而非完整账户定义。

验证使用[合成账单](tests/finance-core.py)、[双库复制](tests/bill-peer-v2.py)、[旧协议回归](tests/peer-bills.test.mjs)和[本机双端协商](tests/peer-replica.test.mjs)。这些不能代替两台不同系统的真实设备联调，也不代表已升级正式客户端。
