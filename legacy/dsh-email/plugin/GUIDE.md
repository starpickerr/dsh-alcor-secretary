# 邮件 DSH 插件

独立安装包为 `@starpickerr/dsh-email`，适配官方 DSH Desktop 0.2.2-rc.5，支持 Windows x64 和 Apple 芯片的 Mac。在 DSH 的插件设置添加 IMAP 邮箱、设置授权码和文件夹，并按邮箱开启或停用收发。在对话中可下载邮件附件。需要发信时，在同一设置页填写 SMTP 服务器并选择 TLS（通常 465）或 STARTTLS（通常 587），使用同一账号与授权码。

凭据仅由 DSH 凭据服务管理，连接设置只供本机账号使用。模型工具通过 DSH 工具权限启用或限制。启用 Alcor 时可在简报中使用同一已配置来源，现有配置和已选范围沿用原来的连接身份。

从 DSH 侧栏进入「邮件」，可选择启用的邮箱，浏览和搜索配置文件夹近 30 天的最近 50 封邮件。正文以纯文本呈现，附件需手动下载。「写邮件」和「回复」均可先手动编辑草稿，也可选择 DSH 模型起草；只有主动生成时，写作要求和编辑中的内容（回复时含原文片段）才会交给所选模型。生成不会发信，核对内容后可手动点击「发送邮件」。发信结果未知时，先到原邮箱核对，不要重复发送。

公共包上线后，在 DSH「添加插件」输入 `@starpickerr/dsh-email`。包管理器会按系统选择组件，不需手动下载对应归档。已安装旧包 `@alcor/mail` 时，在同一 Profile 先停用旧包再添加新包；不要同时启用两者。新包沿用原业务目录和凭据键，不是旧包详情中的直接更新。

独立 MCP 服务的用法见本仓根 README。构建插件时将 Alcor 产品仓克隆到相邻的 `dsh-alcor-secretary/` 目录，或将 `ALCOR_SOURCE` 指向 Alcor 检出目录。使用 Python 3.12 的 Conda 环境或本仓 `.venv`，从本仓根目录运行：

```text
python -m pip install --require-hashes -r requirements.lock
python -m pip install PyInstaller==6.22.3
cd plugin
npm ci
npm run pack:public
npm run pack:platform
```

仓库中的构建清单设为 private；只发布上述命令输出的归档，不从源码目录直接发布。维护者在 Apple Silicon 与 Windows x64 分别构建平台包，在 npm 公开发布两个精确版本的平台包后，再发布一份通用插件包。离线测试可用 `npm run pack:local -- /absolute/output` 生成带服务的单平台归档（不可发布）。
