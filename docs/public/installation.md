# 安装与升级 / Installation and upgrades

从 [正式发行](https://github.com/WaterGauge/redactera/releases) 下载与你的系统对应的安装包和同版 `SHA256SUMS.txt`。核对安装包的 SHA-256 后再打开。升级前先退出旧版。

也可选用 [腾讯源](https://cnb.cool/redactera/mirror/-/releases) 获取同一正式版。腾讯源由页隐维护，使用腾讯云 CNB 提供的分发服务。从 2.1.2 起，应用同时检查两个来源的正式稳定版，并引导你打开浏览器下载。较早版本可直接打开上述页面手动下载。

## Windows 11 x64

运行离线 Setup。GitHub 提供的安装包未签名，可在命令提示符中用 `certutil -hashfile "安装包文件名.exe" SHA256` 核对。安装向导默认只为当前用户安装。全机安装或补装随包提供的 Microsoft Visual C++ 运行库时，按系统提示授权。安装可能因系统策略耗时数分钟。

从 2.1.2 起，新装默认勾选「创建桌面快捷方式」，可在安装选项页取消。按用户安装使用自己的桌面，全机安装使用公共桌面。升级沿用现有桌面入口。静默新装默认省略桌面入口，可加 `-quiet DesktopShortcut=1` 创建。

从正式版 1.2.0、2.0.0 或 2.0.1 升级时，新版在原使用账户核对设置及凭据后，向导会询问是否移除旧版。若核对失败，保留旧版，按向导提示重试。打开同版 Setup 可进入修复或卸载流程。使用条款和隐私说明可在安装前离线阅读。

## Apple Silicon Mac

下载 arm64 DMG，用 `shasum -a 256 "安装包文件名.dmg"` 核对，挂载后将应用拖到「应用程序」。法律文件可在映像中离线阅读。首次打开和从旧名版本升级见 [macOS 专用说明](../handbook/mac-signing-notarization.md)。

## English

Download the installer and `SHA256SUMS.txt` from [official releases](https://github.com/WaterGauge/redactera/releases). Verify the installer’s SHA-256 before opening it. Close the older app before upgrading.

The same stable files are available from the [Tencent Mirror](https://cnb.cool/redactera/mirror/-/releases). Redactera maintains the mirror and Tencent Cloud CNB provides distribution. Starting with 2.1.2, the app checks both sources for stable releases and opens the download page in your browser. Earlier versions can use the links above to download updates manually.

On **Windows 11 x64**, run the offline Setup. The GitHub installer is unsigned. Use `certutil -hashfile "installer.exe" SHA256` to verify it. Setup defaults to your account. Windows requests administrator approval for an all-users install or when it needs to install the bundled Microsoft Visual C++ runtime. Some system policies can extend installation by several minutes. When upgrading from 1.2.0, 2.0.0, or 2.0.1, Setup checks the original account’s settings and credentials before offering to remove the earlier version. Use the same Setup for repair or uninstallation.

Starting with 2.1.2, the desktop shortcut is selected by default for a fresh install. You can clear it on the installation options page. For an all-users install, the shortcut goes on the public desktop. Upgrades preserve the existing desktop shortcut. For a quiet fresh install, add `-quiet DesktopShortcut=1` to create it.

On an **Apple Silicon Mac**, use the arm64 DMG. Verify it with `shasum -a 256 "installer.dmg"`, then drag the app to Applications. For first launch and upgrades from the old app name, see the [macOS guide](../handbook/mac-signing-notarization.md).

The installers provide offline access to the legal documents. Open Settings in the app to read them again.
