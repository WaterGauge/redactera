# 安装与升级 / Installation and upgrades

从 GitHub 或腾讯源下载与你的系统对应的正式安装包。升级前先退出旧版。 [GitHub 发行](https://github.com/WaterGauge/redactera/releases) · [腾讯源发行](https://cnb.cool/redactera/mirror/-/releases)

从 2.1.2 升级至 2.2.0 时，请在上述任一页面手动下载并安装。2.1.2 的 GitHub 源仍可提示新版本，应用内的腾讯源有可能查不到 2.2.0。腾讯源发行页面可直接下载。

如需核对手动下载的文件，可用 `gh release verify-asset v版本号 文件路径 --repo WaterGauge/redactera` 对照 GitHub 的正式附件，或将本机计算的 SHA-256 与同版 GitHub 附件的 SHA-256 比对。 [GitHub 核验说明](https://docs.github.com/zh/code-security/how-tos/secure-your-supply-chain/secure-your-dependencies/verify-release-integrity)

## Windows 11 x64

运行离线 Setup。GitHub 提供的安装包未签名。安装向导默认只为当前用户安装。Microsoft Visual C++ 运行库随应用部署。选择全机安装时，请按系统提示授权。安装可能因系统策略耗时数分钟。需要计算文件摘要时，可在命令提示符中运行 `certutil -hashfile "安装包文件名.exe" SHA256`。

从 2.1.2 起，新装默认勾选「创建桌面快捷方式」，可在安装选项页取消。按用户安装使用自己的桌面，全机安装使用公共桌面。升级沿用现有桌面入口。静默新装默认省略桌面入口，可加 `-quiet DesktopShortcut=1` 创建。

从正式版 1.2.0、2.0.0 或 2.0.1 升级时，新版在原使用账户核对设置及凭据后，向导会询问是否移除旧版。若核对失败，保留旧版，按向导提示重试。打开同版 Setup 可进入修复或卸载流程。使用条款和隐私说明可在安装前离线阅读。

## Apple Silicon Mac

打开 arm64 DMG，将应用拖到「应用程序」。需要计算文件摘要时，可运行 `shasum -a 256 "安装包文件名.dmg"`。法律文件可在映像中离线阅读。首次打开和从旧名版本升级见 [macOS 专用说明](../handbook/mac-signing-notarization.md)。

## English

Download the official installer for your system from GitHub or the Tencent Mirror. Close the older app before upgrading. [GitHub releases](https://github.com/WaterGauge/redactera/releases) · [Tencent Mirror releases](https://cnb.cool/redactera/mirror/-/releases)

To upgrade from 2.1.2 to 2.2.0, download and install the new version manually from either release page. The GitHub check in 2.1.2 can still announce the update. Its Tencent Mirror check may miss 2.2.0. The installer is available directly from the Tencent Mirror release page.

For optional verification of a manual download, run `gh release verify-asset vVERSION FILE --repo WaterGauge/redactera` or compare the SHA-256 you calculate locally with the digest of the matching GitHub release asset. [GitHub verification guide](https://docs.github.com/en/code-security/how-tos/secure-your-supply-chain/secure-your-dependencies/verify-release-integrity)

On **Windows 11 x64**, run the offline Setup. The GitHub installer is unsigned. Setup defaults to your account. The Microsoft Visual C++ runtime is bundled with the app. Windows requests administrator approval for an all-users install. Some system policies can extend installation by several minutes. When upgrading from 1.2.0, 2.0.0, or 2.0.1, Setup checks the original account’s settings and credentials before offering to remove the earlier version. Use the same Setup for repair or uninstallation. To calculate the file digest, run `certutil -hashfile "installer.exe" SHA256`.

Starting with 2.1.2, the desktop shortcut is selected by default for a fresh install. You can clear it on the installation options page. For an all-users install, the shortcut goes on the public desktop. Upgrades preserve the existing desktop shortcut. For a quiet fresh install, add `-quiet DesktopShortcut=1` to create it.

On an **Apple Silicon Mac**, open the arm64 DMG and drag the app to Applications. To calculate the file digest, run `shasum -a 256 "installer.dmg"`. For first launch and upgrades from the old app name, see the [macOS guide](../handbook/mac-signing-notarization.md).

The installers provide offline access to the legal documents. Open Settings in the app to read them again.
