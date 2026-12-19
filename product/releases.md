# 插件版本与 DSH 兼容发布

本页记录 Alcor 的 DSH 兼容验收。版本、Tag 命名和发布流程沿用[工作区开发入口](../AGENTS.md)引用的 Git 规范。Alcor 主仓的产品包为 `@starpickerr/dsh-alcor-secretary`；macOS 的 Apple 日历与提醒事项随 Alcor 一起打包，邮件随 Alcor 一起打包，复旦 eLearning 仍独立发布。此处描述集成开发分支，不改变旧版安装方式。

例如，Tag `secretary-v0.1.171` 对应插件版本 `0.1.171`，Release 标题为「Alcor 0.1.171 · DSH Desktop 0.2.2-rc.5」。标题中的 DSH 版本指已验证的官方宿主，不是插件版本的一部分。

DSH 更新后，先核对官方签名、版本与 app.asar 身份，再运行源码和归档检查、旧 Profile 升级、重启、业务数据及配置保留，以及插件被拦截时原生 DSH 可用检查。实际通过后才扩展精确 `engines.dsh` 与 `desktop-release.lock.json`，不得设置不受限范围或允许版本豁免。

复用[宿主兼容检查](tests/host-compatibility.test.mjs)和[升级检查](tests/upgrade-compatibility-check.py)。复测旧版秘书、独立 Apple、eLearning、邮件的升级兼容性时，用 `ALCOR_CURRENT_ARTIFACTS` 指向本轮四个归档，`ALCOR_PREVIOUS_ARTIFACTS` 指向对应旧归档；其余程序与输出环境变量见[产品说明](README.md)。

仅因 DSH 更新而无需改包时，补充兼容验证记录；涉及接口适配或精确支持范围变更时，由受影响的插件各自发布新版本。不同平台的实际验证不能互相替代。

## GitHub Actions 发布

Alcor 新版本仅支持 Apple Silicon Mac。插件清单和锁文件限定 `darwin-arm64`，归档只收录本机运行组件。通用业务测试并入 Mac 的完整测试；Ubuntu 仅用于校验归档、记录审核和发布，不产出 Linux 客户端。独立插件按各自发布策略执行，历史多平台验收记录不代表当前支持范围。

首次同时内置邮箱与 Apple 的版本正式发布后，执行工作区「旧兼容线退役」清单（`.agents/workflows/dsh-compat.md`）。验证 Mac 旧版升级、停用独立插件后接管及 GitHub、npm 实际分发后，停止旧 Alcor 和独立邮箱、Apple 的兼容发版，删除仅供过渡的独立实现、打包和 CI 路径。保留必要的旧用户数据迁移、防重复写入与历史回滚能力。开发包和预发布不触发。

`develop` 集成日常改动；`main` 只合入通过适用 CI 和候选验收的发布范围，不另外维护长期发布分支。`develop` / `main` 的普通提交、PR 和手动 CI 不创建 Release。小改动按 Patch 发版；`0.x.y` 阶段重要功能或破坏性变更升 Minor，后者说明迁移方式。只在准备发布时改版本。

1. **准备版本与说明。** 同步秘书包的清单及根锁文件，提交 `product/releases/<版本>.md`。首行格式为 `# Alcor <版本> · 适配 DSH <宿主版本>`，正文写变更、平台与已知限制。正式版的目标宿主须在 macOS 官方宿主锁表中、且满足包的 DSH 兼容声明。
2. **推送已验收提交的带注释 Tag。** 需要对外试用时从远端 `develop` 可追溯的提交推 `secretary-vX.Y.Z-rc.N`，也支持 `alpha.N`、`beta.N`。正式版从已包含于远端 `main` 和 `develop` 的提交推 `secretary-vX.Y.Z`。不需要公开试用的更新可直接走正式版；不移动已存在的 Tag。
3. **用 Tag CI 的归档完成最终验收。** [Native Alcor product](../.github/workflows/native-product.yml) 从 macOS 构建和完整测试通过的归档直接生成 `secretary-release`，摘要见该次运行的 Summary。正式发布时，在 macOS 隔离的官方 DSH 中验证**同一份归档**的全新安装、原生版本入口升级、重启启用和合成数据保留；保留 Mac 验收日志。由维护者在 `alcor-stable-release` 的 **Review deployments** 审核时，粘贴 Summary 给出的完整 macOS 验收行（绑定 DSH 版本及 SHA-256）。任一项未通过时拒绝，不提交通过记录。只有环境的审核通过且审核说明与待发包一致时才会继续。
4. **Actions 公开经过核对的草稿。** RC 不走正式验收审批，公开为 `Pre-release`，不设为 `Latest`。正式版在审批后公开，并设置 `Latest`。发布脚本核对远端 Tag、归档和 GitHub 附件摘要；若上传中断，重跑同一运行的失败发布任务可续传其草稿的缺失附件，不覆盖已有文件。历史正式版仍是普通 Release，历史预发布保持原状态。

仓库启用时，在 `alcor-stable-release` 环境配置 Required reviewers。未配置或缺少带验收行的审批，正式发布会失败。`main` 的必需检查仅要求 macOS 的 `native-product`；环境审核用于最终发布，不替代合并前的 PR 验收。旧 Tag 不重推，验证发布流程使用本地样例而非测试生产 Tag。

## 公共 npm 与 DSH 原生版本卡

内置版安装名为 `@starpickerr/dsh-alcor-secretary`，可选学校插件为 `@starpickerr/dsh-fudan-elearning`。消息通道的新安装名是 `@starpickerr/dsh-message-channels`，继续私有交付。第三方插件保留上游名称。本节是发布流程，不是已上线的记录。

主仓的其他工作区包沿用原交付方式：`@starpickerr/dsh-alcor-organizer` 是打入秘书的私有实现，不单独安装；`@starpickerr/dsh-alcor-privacy`、`@starpickerr/dsh-alcor-plugin-information`、`@starpickerr/dsh-alcor-extension`、`@starpickerr/dsh-alcor-launcher` 是对应的凭据、插件信息、客户端扩展和启动器组件。改名不代表它们已公开上传。

GitHub Release 不会移动 npm 的分发标签。维护者用 `npm whoami --registry=https://registry.npmjs.org/` 核对身份，复用同一份已经验收和公开的 Mac 归档，不重新打包。正式版执行 `npm publish <archive.tgz> --access public --tag latest --registry=https://registry.npmjs.org/`；预发布如需走 npm，用 `--tag next`。按 npm 提示完成身份审核，再比对公开 registry 的版本和包摘要，不用 GitHub 发布成功代替 npm 核验。内置邮箱和 Apple 随 Alcor 发布，无需单独发布平台依赖。eLearning 继续按其独立仓库的流程发布。

新用户在 DSH「添加插件」输入公共包名，不需要 npm 账号或自定义更新源。市场收录与发布独立：索引使用 npm 来源，安装确认框中应能看到正确的 npm 包和注册表，而非固定的平台下载链接。

已有 `@alcor/*` 的 Profile 中，新包是另一个插件，不会覆盖旧依赖。待新版发布并通过验证后，在原 Profile **先停用旧包，不卸载**；重启使旧服务退出，再按新包名添加并启用。保留原数据、Cordis 配置和凭据。先核对账单、事务、日程与其他插件，再使用新插件的版本卡；需要回退时先停用新版，再切回旧版。不改写旧安装所依赖的 `plugin-registry` 或 GitHub 历史附件，也不要求用户新设 `.npmrc`。

在 Mac 上分别使用未设更新源的全新隔离 Profile 和从上一正式版建立的隔离 Profile，确认三类业务记录的 ID 与内容，重启并实际点更新。用同一归档核对 npm 官方及国内默认镜像的版本、摘要和实际下载源；回退至 npm 官方源不算镜像成功。隔离本地注册表测试只证明安装和更新机制。

在已验证的官方 macOS 客户端可用 `python3 product/tests/registry_upgrade_check.py --legacy-secretary <旧本地归档> --pair <新名首版归档> <同名下一版本归档>` 复测。此次在官方 macOS 和 Windows 0.2.2-rc.5 的隔离 Profile 上，分别从旧名本地 0.1.171 迁移到新名 0.1.185，实际点击版本卡更新到仅用于测试的 0.1.186，重启后核对了原账单、事务和日程。该结果来自隔离注册表，不是公网发布或国内镜像验收。
