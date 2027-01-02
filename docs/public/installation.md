# 安装与升级 / Installation and upgrades

## 从 2.3.x 升级到新版本

先导出要保留的结果。在「设置」的「更新」页点击「检查更新」。确认显示的是适用于当前系统的新版本后，点击「下载更新」。

- **Windows** 用户点击「安装更新」，确认退出页隐。在向导的「安装选项」页，可以沿用原目录或选择新目录。安装范围保持不变。
- **Mac** 用户点击「显示安装文件」，退出页隐，打开 DMG，将页隐拖入「应用程序」并替换旧版。

## 从 2.2.0 升级到新版本

升级前请先导出要保留的结果。Mac 需配备 Apple Silicon 芯片并运行 macOS 14.0 或更高版本。Windows 仅支持 Windows 11 x64。

1. 打开 2.2.0 的「设置」，展开「更新与版本」，点击「检查更新」。
2. 确认显示的是适用于当前系统的新版本，在更新说明下方点击「下载更新」。
3. Windows 用户点击「安装更新」，确认退出后按向导操作。Mac 用户点击「显示安装文件」，退出页隐，打开 DMG，将页隐拖入「应用程序」并替换旧版。

## 手动下载安装

从 [GitHub 发行页面](https://github.com/WaterGauge/redactera/releases)或[腾讯源发行页面](https://cnb.cool/redactera/mirror/-/releases)下载对应系统的正式安装包。安装前先退出旧版。

从 2.1.2 升级至 2.2.0 时，请在上述任一页面手动下载并安装。2.1.2 的 GitHub 源仍可提示新版本，应用内的腾讯源有可能查不到 2.2.0。腾讯源发行页面可直接下载。

如需核对手动下载的文件，可用 `gh release verify-asset v版本号 文件路径 --repo WaterGauge/redactera` 对照 GitHub 的正式附件，或将本机计算的 SHA-256 与同版 GitHub 附件的 SHA-256 比对。 [GitHub 核验说明](https://docs.github.com/zh/code-security/how-tos/secure-your-supply-chain/secure-your-dependencies/verify-release-integrity)

### Windows 11 x64

当前标准安装包要求原生 x64 的 Windows 11 客户端（21H2，系统内部版本号 22000 或更高），不支持 Windows Server、Windows 10 或 Windows on ARM（包括 x64 模拟运行）。Windows 10 不在正式支持范围；不建议降级至历史安装包绕过检查。

运行离线 Setup。GitHub 提供的安装包未签名。安装向导默认只为当前用户安装。Microsoft Visual C++ 运行库随应用部署。选择全机安装时，请按系统提示授权。安装可能因系统策略耗时数分钟。需要计算文件摘要时，可在命令提示符中运行 `certutil -hashfile "安装包文件名.exe" SHA256`。

新装时，向导默认勾选「创建桌面快捷方式」。升级时，已有页隐桌面快捷方式就默认勾选，没有则默认不勾选。你可以更改选择。勾选后，向导会创建或保留快捷方式，并让它指向所选安装目录。取消勾选会移除原有的页隐桌面快捷方式。

仅为当前用户安装时，向导使用个人桌面。全机安装时使用公共桌面。静默新装默认省略桌面快捷方式，可加 `-quiet DesktopShortcut=1` 创建。

从正式版 1.2.0、2.0.0 或 2.0.1 升级时，请使用原安装账户运行 2.1.2 安装向导。按向导提示验证设置和凭据、移除旧版后，再安装最新版。打开同版 Setup 可进入修复或卸载流程。使用条款和隐私说明可在安装前离线阅读。 [2.1.2 过渡版](https://github.com/WaterGauge/redactera/releases/tag/v2.1.2)

### Apple Silicon Mac（macOS 14.0 及以上）

打开 arm64 DMG，将应用拖到「应用程序」。需要计算文件摘要时，可运行 `shasum -a 256 "安装包文件名.dmg"`。法律文件可在映像中离线阅读。首次打开和从旧名版本升级见 [macOS 专用说明](../handbook/mac-signing-notarization.md)。

## English

### Upgrading from 2.3.x to a newer release

Export any results you want to keep. In **设置** (Settings), open **更新** (Updates) and select **检查更新** (Check for updates). Confirm that the offered version is compatible with your system, then select **下载更新** (Download update).

- On **Windows**, select **安装更新** (Install update) and confirm that Redactera can close. On the **Installation options** page, keep the existing folder or choose a new one. The installation scope stays the same.
- On **Mac**, select **显示安装文件** (Reveal installer), quit Redactera, open the DMG and drag Redactera to Applications to replace the older version.

### Upgrading from 2.2.0 to a newer release

Export any results you want to keep. The current releases officially support Windows 11 x64 or macOS 14.0 or later on Apple Silicon.

1. In 2.2.0, open **设置** (Settings), expand **更新与版本** (Updates and version) and select **检查更新** (Check for updates).
2. Check that the offered version is compatible with your system. Select **下载更新** (Download update) below the release notes.
3. On Windows, select **安装更新** (Install update), confirm that the app can close and follow the installer. On Mac, select **显示安装文件** (Reveal installer), quit Redactera, open the DMG and drag Redactera to Applications to replace the previous version.

### Manual installation

Download the installer for your system from [GitHub releases](https://github.com/WaterGauge/redactera/releases) or the [Tencent mirror](https://cnb.cool/redactera/mirror/-/releases). Close the older app before installing.

To upgrade from 2.1.2 to 2.2.0, download and install the new version manually from either release page. The GitHub check in 2.1.2 can still announce the update. Its Tencent Mirror check may miss 2.2.0. The installer is available directly from the Tencent Mirror release page.

For optional verification of a manual download, run `gh release verify-asset vVERSION FILE --repo WaterGauge/redactera` or compare the SHA-256 you calculate locally with the digest of the matching GitHub release asset. [GitHub verification guide](https://docs.github.com/en/code-security/how-tos/secure-your-supply-chain/secure-your-dependencies/verify-release-integrity)

On **Windows 11 x64**, run the offline Setup. The current standard installer requires native x64 Windows 11 client (21H2, OS build 22000 or later). It does not support Windows Server, Windows 10, or Windows on ARM (including x64 emulation). Windows 10 is outside the supported scope; do not downgrade to an older installer to bypass checks. The GitHub installer is unsigned. Setup defaults to your account. The Microsoft Visual C++ runtime is bundled with the app. Windows requests administrator approval for an all-users install. Some system policies can extend installation by several minutes. Use the same Setup for repair or uninstallation. To calculate the file digest, run `certutil -hashfile "installer.exe" SHA256`.

To upgrade from 1.2.0, 2.0.0, or 2.0.1, first run the 2.1.2 setup wizard from the original Windows account. Follow the wizard to verify your settings and credentials and remove the old app, then install the latest version. [2.1.2 transition release](https://github.com/WaterGauge/redactera/releases/tag/v2.1.2)

The wizard selects **Create a desktop shortcut** by default for a fresh install. During an upgrade, the wizard selects it only if you already have a Redactera desktop shortcut. You can change the selection. Selecting it creates or keeps the shortcut and points it to the chosen installation folder. Clearing it removes the existing Redactera desktop shortcut.

Setup uses your desktop for a per-user installation and the public desktop for an all-users installation. A quiet fresh install omits the shortcut by default. Add `-quiet DesktopShortcut=1` to create it.

On an **Apple Silicon Mac**, open the arm64 DMG and drag the app to Applications. To calculate the file digest, run `shasum -a 256 "installer.dmg"`. For first launch and upgrades from the old app name, see the [macOS guide](../handbook/mac-signing-notarization.md).

The installers provide offline access to the legal documents. Open Settings in the app to read them again.
