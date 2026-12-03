# 版本与发布

用户下载、安装、升级及首次打开请见[跨平台安装与升级指南](public/installation.md)。

页隐采用 [SemVer](https://semver.org/lang/zh-CN/) 管理版本。兼容的修复增加修订号，兼容的新功能增加次版本号，影响安装、数据或公开接口兼容性的重大变更增加主版本号并提供迁移说明。

`alpha.N` 用于早期验证，`beta.N` 用于功能基本完成后的测试，`rc.N` 用于发布候选。每个阶段的序号从 1 开始，同阶段依次增加。正式版使用三段版本号，例如 `2.0.0`。Git 标签加小写 `v`，例如 `v2.0.0-rc.1`。预发布标记为 prerelease。历史 debug 构建保留在[变更日志](../CHANGELOG.md)中。

`develop` 是集成分支。稳定版来自 `main` 已验收的提交。稳定版热修复以受影响的稳定源码为基线，发布修订版后再同步到 `develop`。

## 发布检查

1. 定义发布范围，把已验证的用户可见变化归档到[变更日志](../CHANGELOG.md)，补充适用平台和升级步骤。
2. 在源码中设置版本，使 `package.json`、锁文件、应用和后端使用同一版本。发布流程检查标签与源码是否一致，版本不一致时终止。
3. 完成[回归测试](public/testing.md)，用当前源码在 macOS 和 Windows 分别构建原生包。涉及安装或数据迁移时，分别验证旧版升级、凭据读取和卸载。
4. 核对 AGPLv3、实际组件许可和适用对应源码。将校验过的 PyMuPDF、MuPDF、CPython 和 OpenSSL 源码原件与项目源码收入同一个归档。正式安装包使用普通构建。
5. 本机与托管流程共用 `scripts/prepare-release-assets.cjs`，从当期双语更新日志生成正文。GitHub 草稿上传两端安装包、完整对应源码归档及 `SHA256SUMS.txt`，共四项。维护者核对实际内容后批准发布。
6. 从 Release 重新下载附件，核对 SHA256、实际打开和显示版本。按此次变更范围复查处理、升级和更新检查。

从 2.1 起，Windows 11 x64 提供一个完整离线 Setup。WiX Burn 随包提供应用 MSI 与微软 VC++ x64 可再发行组件，支持按用户和全机安装。构建核对共同应用包及实际嵌入的两个安装组件，按 Setup 的 SHA-256 保存回执。项目源码归档包含安装器源码和构建输入锁。 [Windows 安装器构建](../scripts/windows-installer/wix/README.md)

`develop` 上的版本和构建配置变更会构建两端候选并上传到该次 CI 的产物。版本标签触发双端验证。验证通过后，默认由工作流准备 GitHub Release 草稿。采用已验收的本地发行附件时，维护者在推送版本标签前设置 `REDACTERA_RELEASE_ASSET_SOURCE=local`，再用同一套已验收附件准备草稿。

公开发行从 Redactera 2.0.0 开始。2.0.0 及后续版本通过 [WaterGauge/redactera 的公开 Releases](https://github.com/WaterGauge/redactera/releases) 检查更新和下载。测试者可使用获授权的账号下载私有验证产物。

从旧版升级时，请从同一 Releases 页面下载对应平台的安装包，核对 SHA-256 后手动安装。Windows 2.1 向导可从 1.2.0、2.0.0 或 2.0.1 迁移。新版核对原账户的设置和凭据后，可立即移除旧版，也可稍后重新打开向导再移除。macOS 从旧名应用升级时按 [安装指南](handbook/mac-signing-notarization.md#从旧名版本升级)操作。

发布过的标签和安装包对应同一组字节。修复发布问题使用新的修订版或候选号。需要回退时说明已验证的目标版本与设置兼容性。涉及敏感信息残留时，发布说明应写明过去的输出是否需要复查或重新处理。
