# Alcor 内置 Apple 来源

- [来源归属](src/host.js)由 Host 判断，不能靠客户端参数指定。旧独立插件已运行或已选中时，继续走原有服务，不启动另一条直连路径。停用旧版并重启后，由 Mac 内置模块接管。历史数据保持原样。
- [授权界面](src/settings.jsx)和[原生 EventKit 实现](native/)随 Alcor 构建，不是另一个 DSH 插件。Mac 仅使用 Apple 原件，清单与日历访问范围仍可收窄；没有授权时不把操作改投其他数据源。
- [业务适配器](../dsh-alcor-secretary/business/apple_provider.py)与事务、日程业务进程同生命周期，管理子事务、映射和并发校验。存在旧关联或未完成操作时，保持迁移保护，不能靠移除旧入口清空映射。
- [旧独立实现](../../legacy/dsh-apple-sync/)仅供升级与回归验证，不打入新包。Dev 只用隔离样例做自动化测试，不读取日常 Profile。
