# 插件版本与 DSH 兼容发布

本页记录 Alcor 的 DSH 兼容验收。版本、Tag 命名和发布流程沿用[工作区开发入口](../AGENTS.md)引用的 Git 规范。Alcor 主仓的产品包为 `@starpickerr/dsh-alcor-secretary`；Apple 日历与提醒事项、复旦 eLearning 和邮件在独立仓库维护，各自发布。

例如，Tag `secretary-v0.1.171` 对应插件版本 `0.1.171`，Release 标题为「Alcor 0.1.171 · DSH Desktop 0.2.2-rc.5」。标题中的 DSH 版本指已验证的官方宿主，不是插件版本的一部分。

DSH 更新后，先核对官方签名、版本与 app.asar 身份，再运行源码和归档检查、旧 Profile 升级、重启、业务数据及配置保留，以及插件被拦截时原生 DSH 可用检查。实际通过后才扩展精确 `engines.dsh` 与 `desktop-release.lock.json`，不得设置不受限范围或允许版本豁免。

复用[宿主兼容检查](tests/host-compatibility.test.mjs)和[升级检查](tests/upgrade-compatibility-check.py)。做包含秘书、Apple、eLearning、邮件的整套升级验证时，用 `ALCOR_CURRENT_ARTIFACTS` 指向本轮四个归档，`ALCOR_PREVIOUS_ARTIFACTS` 指向对应旧归档；其余程序与输出环境变量见[产品说明](README.md)。

仅因 DSH 更新而无需改包时，补充兼容验证记录；涉及接口适配或精确支持范围变更时，由受影响的插件各自发布新版本。不同平台的实际验证不能互相替代。

## 公共 npm 与 DSH 原生版本卡

发布后的安装名为 `@starpickerr/dsh-alcor-secretary`、`@starpickerr/dsh-apple-sync`、`@starpickerr/dsh-email` 和 `@starpickerr/dsh-fudan-elearning`。消息通道的新安装名是 `@starpickerr/dsh-message-channels`，继续私有交付。第三方插件保留上游名称。本节是发布流程，不是已上线的记录。

主仓的其他工作区包沿用原交付方式：`@starpickerr/dsh-alcor-organizer` 是打入秘书的私有实现，不单独安装；`@starpickerr/dsh-alcor-privacy`、`@starpickerr/dsh-alcor-plugin-information`、`@starpickerr/dsh-alcor-extension`、`@starpickerr/dsh-alcor-launcher` 是对应的凭据、插件信息、客户端扩展和启动器组件。改名不代表它们已公开上传。

维护者用 `npm whoami --registry=https://registry.npmjs.org/` 核对发布身份。使用验收提交的 CI 产物 `secretary-universal`，不要用单平台本机包发布。通用归档包含 macOS 确认工具和各构建平台的 Iroh 仅中继组件；Windows 不运行 macOS 确认工具。核对包名、版本、内容与完整性，确认同一归档跨平台可用后，对该归档执行 `npm publish <archive.tgz> --access public --registry=https://registry.npmjs.org/`。邮件和 eLearning 要先发布同版本的平台依赖，再发布公共入口；Apple 同步只支持 macOS。

新用户在 DSH「添加插件」输入公共包名，不需要 npm 账号或自定义更新源。市场收录与发布独立：索引使用 npm 来源，安装确认框中应能看到正确的 npm 包和注册表，而非固定的平台下载链接。

已有 `@alcor/*` 的 Profile 中，新包是另一个插件，不会覆盖旧依赖。待新版发布并通过验证后，在原 Profile **先停用旧包，不卸载**；重启使旧服务退出，再按新包名添加并启用。保留原数据、Cordis 配置和凭据。先核对账单、事务、日程与其他插件，再使用新插件的版本卡；需要回退时先停用新版，再切回旧版。旧 `plugin-registry` 与 GitHub Releases 是旧安装的历史来源，不改写其元数据，也不要求用户新设 `.npmrc`。

验收分别使用未设更新源的全新 Windows Profile 和旧本地 0.1.171 Profile，确认三类业务记录的 ID 与内容，重启并实际点更新。用同一归档核对 npm 官方及国内默认镜像的版本、摘要和实际下载源；回退至 npm 官方源不算镜像成功。隔离本地注册表测试只证明安装和更新机制。

在已验证的官方 macOS 客户端可用 `python3 product/tests/registry_upgrade_check.py --legacy-secretary <旧本地归档> --pair <新名首版归档> <同名下一版本归档>` 复测。此次在官方 macOS 和 Windows 0.2.2-rc.5 的隔离 Profile 上，分别从旧名本地 0.1.171 迁移到新名 0.1.185，实际点击版本卡更新到仅用于测试的 0.1.186，重启后核对了原账单、事务和日程。该结果来自隔离注册表，不是公网发布或国内镜像验收。
