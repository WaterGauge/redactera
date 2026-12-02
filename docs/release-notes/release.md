## 下载与安装

- macOS 使用 DMG。核对 SHA256 后将 App 拖入「应用程序」，首次打开见 [macOS 安装指南](https://github.com/WaterGauge/redactera/blob/main/docs/handbook/mac-signing-notarization.md)。
- Mac 从旧名版本升级后，按安装指南移除旧 App 并更新程序坞入口，确认新版本后继续使用原设置。
- Windows 11 x64 使用离线 Setup.exe。GitHub 提供的安装包未签名，请先核对 SHA-256。默认只为当前账户安装。选择为所有用户安装，或系统需要补装内置的 Microsoft Visual C++ 运行库时，Windows 会请求管理员授权。
- 从 Windows 正式版 1.2.0、2.0.0 或 2.0.1 升级时，先退出旧版。安装向导会在原账户核对新版能否读取现有设置和凭据，再请你确认是否移除旧版。
- 可在 Windows 安装向导、macOS 磁盘映像及应用设置中阅读使用条款和隐私说明。

从 1.x 升级时，请从 [Redactera Releases](https://github.com/WaterGauge/redactera/releases) 手动下载安装包。1.x 的应用内更新检查可能无法使用。

用同一发行版的 `SHA256SUMS.txt` 核对安装包和 `Redactera-*-source.tar.gz`。项目源码归档来自本版本标签，包含许可证、构建脚本、锁文件及变更日志。PyMuPDF、MuPDF、CPython 和发行 Python 所用 OpenSSL 的对应源码也随本版本提供，校验值见同一文件。

## Download and install

Use the DMG on macOS or the offline Setup.exe on Windows 11 x64. Verify the SHA-256 checksum before running the unsigned GitHub Windows installer. Setup defaults to your account. Windows requests administrator approval if you choose all users or if Setup needs to install the included Microsoft Visual C++ runtime. Close earlier versions before upgrading. For Windows versions 1.2.0, 2.0.0, and 2.0.1, Setup checks your existing settings and credentials in the original account before offering to remove the earlier version.

Read the Terms of Use and Privacy Notice in Windows Setup, on the macOS disk image, or in Settings.

`SHA256SUMS.txt` also covers the tagged project source and corresponding PyMuPDF, MuPDF, CPython, and OpenSSL source archives. See the macOS installation guide above for first-launch steps. If you are upgrading from 1.x, download the installer manually. [Redactera Releases](https://github.com/WaterGauge/redactera/releases)
