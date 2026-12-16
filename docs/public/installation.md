# 安装与升级 / Installation and upgrades

## 从 2.2.0 升级到 2.3.0

升级前请先导出要保留的结果。Mac 需配备 Apple Silicon 芯片并运行 macOS 14.0 或更高版本。Windows 仅支持 Windows 11 x64。

1. 打开 2.2.0 的「设置」，展开「更新与版本」，点击「检查更新」。
2. 确认显示的是 2.3.0，在更新说明下方点击「下载更新」。
3. Windows 用户点击「安装更新」，确认退出后按向导操作。Mac 用户点击「显示安装文件」，退出页隐，打开 DMG，将页隐拖入「应用程序」并替换旧版。

## 手动下载安装

从 [GitHub 发行页面](https://github.com/WaterGauge/redactera/releases)或[腾讯源发行页面](https://cnb.cool/redactera/mirror/-/releases)下载对应系统的正式安装包。安装前先退出旧版。

从 2.1.2 升级至 2.2.0 时，请在上述任一页面手动下载并安装。2.1.2 的 GitHub 源仍可提示新版本，应用内的腾讯源有可能查不到 2.2.0。腾讯源发行页面可直接下载。

如需核对手动下载的文件，可用 `gh release verify-asset v版本号 文件路径 --repo WaterGauge/redactera` 对照 GitHub 的正式附件，或将本机计算的 SHA-256 与同版 GitHub 附件的 SHA-256 比对。 [GitHub 核验说明](https://docs.github.com/zh/code-security/how-tos/secure-your-supply-chain/secure-your-dependencies/verify-release-integrity)

### Windows 11 x64

运行离线 Setup。GitHub 提供的安装包未签名。安装向导默认只为当前用户安装。Microsoft Visual C++ 运行库随应用部署。选择全机安装时，请按系统提示授权。安装可能因系统策略耗时数分钟。需要计算文件摘要时，可在命令提示符中运行 `certutil -hashfile "安装包文件名.exe" SHA256`。

新装默认勾选「创建桌面快捷方式」，覆盖升级时可在安装选项页勾选，默认关闭。勾选后补建缺失的入口，已有快捷方式保持原状。按用户安装使用自己的桌面，全机安装使用公共桌面。静默新装默认省略桌面入口，可加 `-quiet DesktopShortcut=1` 创建。

从正式版 1.2.0、2.0.0 或 2.0.1 升级时，请使用原安装账户运行 2.1.2 安装向导。按向导提示验证设置和凭据、移除旧版后，再安装最新版。打开同版 Setup 可进入修复或卸载流程。使用条款和隐私说明可在安装前离线阅读。 [2.1.2 过渡版](https://github.com/WaterGauge/redactera/releases/tag/v2.1.2)

### Apple Silicon Mac（macOS 14.0 及以上）

打开 arm64 DMG，将应用拖到「应用程序」。需要计算文件摘要时，可运行 `shasum -a 256 "安装包文件名.dmg"`。法律文件可在映像中离线阅读。首次打开和从旧名版本升级见 [macOS 专用说明](../handbook/mac-signing-notarization.md)。

## English

### Upgrading from 2.2.0 to 2.3.0

Export any results you want to keep. Version 2.3.0 requires Windows 11 x64 or macOS 14.0 or later on Apple Silicon.

1. In 2.2.0, open **设置** (Settings), expand **更新与版本** (Updates and version) and select **检查更新** (Check for updates).
2. Check that the offered version is 2.3.0. Select **下载更新** (Download update) below the release notes.
3. On Windows, select **安装更新** (Install update), confirm that the app can close and follow the installer. On Mac, select **显示安装文件** (Reveal installer), quit Redactera, open the DMG and drag Redactera to Applications to replace the previous version.

### Manual installation

Download the installer for your system from [GitHub releases](https://github.com/WaterGauge/redactera/releases) or the [Tencent mirror](https://cnb.cool/redactera/mirror/-/releases). Close the older app before installing.

To upgrade from 2.1.2 to 2.2.0, download and install the new version manually from either release page. The GitHub check in 2.1.2 can still announce the update. Its Tencent Mirror check may miss 2.2.0. The installer is available directly from the Tencent Mirror release page.

For optional verification of a manual download, run `gh release verify-asset vVERSION FILE --repo WaterGauge/redactera` or compare the SHA-256 you calculate locally with the digest of the matching GitHub release asset. [GitHub verification guide](https://docs.github.com/en/code-security/how-tos/secure-your-supply-chain/secure-your-dependencies/verify-release-integrity)

On **Windows 11 x64**, run the offline Setup. The GitHub installer is unsigned. Setup defaults to your account. The Microsoft Visual C++ runtime is bundled with the app. Windows requests administrator approval for an all-users install. Some system policies can extend installation by several minutes. Use the same Setup for repair or uninstallation. To calculate the file digest, run `certutil -hashfile "installer.exe" SHA256`.

To upgrade from 1.2.0, 2.0.0, or 2.0.1, first run the 2.1.2 setup wizard from the original Windows account. Follow the wizard to verify your settings and credentials and remove the old app, then install the latest version. [2.1.2 transition release](https://github.com/WaterGauge/redactera/releases/tag/v2.1.2)

The desktop shortcut option is selected for a fresh install and cleared for an upgrade. Selecting it creates a missing shortcut. Setup preserves any existing shortcut. An install for all users uses the public desktop. For a quiet fresh install, add `-quiet DesktopShortcut=1` to create the shortcut.

On an **Apple Silicon Mac**, open the arm64 DMG and drag the app to Applications. To calculate the file digest, run `shasum -a 256 "installer.dmg"`. For first launch and upgrades from the old app name, see the [macOS guide](../handbook/mac-signing-notarization.md).

The installers provide offline access to the legal documents. Open Settings in the app to read them again.
