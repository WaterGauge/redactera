# 变更日志 / Changelog

## [Unreleased]

## [2.2.0] - 2026-12-13

### 简体中文

#### 更新与安装

- 从 2.1.2 升级到 2.2.0 时，请手动下载安装包。若 Windows 安装向导提示需要迁移，请先用原安装账户运行 2.1.2 安装向导。
- 从 2.2.0 起，页隐默认在启动时自动检查更新。你可以在设置中关闭自动检查，也可以随时手动检查。检查和下载更新时可以继续处理文档。
- 发现适用于当前系统的新版本后，你可以选择稍后处理或在应用内下载。页隐会验证更新信息的签名和安装包的完整性。
- Windows 用户可以在应用内确认退出并安装更新。请先导出需要保留的结果。升级时可以选择创建桌面快捷方式。
- macOS 用户可通过“显示安装文件”找到已验证的安装包，再手动完成安装。

#### 修复

- 修复了 Windows 升级写入失败时旧版程序可能被移除的问题。

### English

#### Updates and installation

- To upgrade from 2.1.2 to 2.2.0, download and run the installer manually. If Windows Setup asks you to migrate, run the 2.1.2 installer first using the original Windows account.
- Starting with 2.2.0, Redactera checks for updates at startup by default. You can turn this off in Settings or check manually at any time. You can keep working while Redactera checks for or downloads updates.
- When a compatible update is available, you can defer it or download it in the app. Redactera verifies the signed update information and checks the installer’s integrity.
- On Windows, you can confirm in the app to quit and install an update. Export any results you want to keep first. You can also choose to create a desktop shortcut during an upgrade.
- On macOS, reveal the verified disk image in Finder and complete the installation manually.

#### Fixed

- Fixed a Windows upgrade issue that could remove the previous version if writing the new files failed.

## [2.1.2] - 2026-12-05

### 简体中文

#### 新增

- Windows 新装时可在安装选项中选择是否创建桌面快捷方式，默认勾选。
- 检查更新同时查询 GitHub 源和腾讯源。两源提供同一版本时，按系统地区推荐手动下载入口。
- 检查更新仅显示正式稳定版。隐私说明新增腾讯源的网络访问说明，升级后需重新知悉确认。

#### 变更

- Windows 离线安装改为随应用部署 VC++ 运行库，省去单独安装系统运行库的步骤。

#### 修复

- Windows 安装向导正常显示离线使用条款和隐私说明的标题、列表和表格。
- 检查更新后，新版本说明按 Markdown 排版，长链接和文本在设置窗口内折行。
- 两个来源的版本不一致时，以 GitHub 成功核对的正式版本为准。GitHub 无法访问时仍可从腾讯源检查更新。

### English

#### Added

- Windows Setup lets you choose whether to create a desktop shortcut for a fresh installation. The option is selected by default.
- Update checks use GitHub and the Tencent Mirror. When both offer the same version, your system region determines the recommended download page.
- Update checks show stable releases only. The Privacy Notice now describes access to the Tencent Mirror and requires renewed acknowledgement after upgrading.

#### Changed

- Windows Setup deploys the Visual C++ runtime with the app, removing the separate system-wide runtime installation step.

#### Fixed

- Windows Setup formats headings, lists, and tables in the offline Terms of Use and Privacy Notice.
- New release notes use Markdown formatting after an update check. Long links and text wrap inside Settings.
- If the sources disagree, a successful GitHub check determines which stable update is offered. The Tencent Mirror remains available when GitHub is unreachable.

## [2.1.1] - 2026-12-03

### 简体中文

#### 新增

- Windows 和 macOS 首次使用时可离线查阅并确认知悉使用条款、隐私说明及脱敏结果复核要求。法律文件实质修订后会再次提示。
- 法律文件可跟随系统语言，也可在设置中指定简体中文或英文。

#### 变更

- 改善法律全文和应用内更新日志的排版，保留标题、列表和表格结构。
- Windows 安装向导提供离线法律文件阅读，知悉确认在应用内完成并保存在本机。

#### 修复

- 修复 Windows 新装或升级后，搜索结果及详情窗格中的页隐图标显示。

### English

#### Added

- Read and acknowledge the Terms of Use, Privacy Notice, and redaction review reminder offline when you first use the app on Windows or macOS. You will be prompted again when either legal document changes substantively.
- Legal documents can follow the system language, or you can choose Simplified Chinese or English in Settings.

#### Changed

- Legal documents and in-app release notes now display headings, lists, and tables as formatted text.
- The Windows installer offers offline access to legal documents. Acknowledgement takes place in the app and is saved locally.

#### Fixed

- Fixed the Redactera icon in Windows search results and the details pane after installation or upgrade.

## [2.1.0] - 2026-12-02

### 简体中文

#### 新增与改进

- 新增使用条款与隐私说明。
- Windows 11 x64 提供简体中文和英文离线安装向导，支持按用户或全机安装、修复和卸载。升级正式版 1.2.0、2.0.0 或 2.0.1 时，可在确认新版读回原设置和凭据后移除旧版。
- 可自定义安装位置。内置 Microsoft Visual C++ 运行库，无需联网安装。

#### 隐私与安全

- 云 OCR 发送文档前须授权实际接收方。升级保留已保存的服务设置和凭据，授权前使用本地识别。
- Windows 本地 OCR 使用受维护的 OpenSSL 3.5 系列运行库。

### English

#### Added and improved

- Added Terms of Use and a Privacy Notice.
- The Windows 11 x64 offline installer supports Simplified Chinese and English, per-user and all-users installation, custom locations, repair, and uninstallation. Upgrades from 1.2.0, 2.0.0, or 2.0.1 can remove the earlier version after the new version has read the original settings and credentials.
- Bundled the Microsoft Visual C++ runtime for offline installation.

#### Privacy and security

- Cloud OCR requires explicit authorization for the selected service before it transmits documents. Upgrades preserve saved service settings and credentials and use local OCR until authorization is granted.
- Windows local OCR uses the maintained OpenSSL 3.5 series.

## 2.0.1

### 修复与安全

- 改善大型 PDF 的预览和 PNG ZIP 导出，减少临时文件占用。
- 加强后端响应大小和超时处理，改善取消及异常退出后的恢复。
- 改善 GitHub 版本检查的分页与限流提示。
- 保留旧版模糊匹配设置，修复设置编辑时的兼容问题。
- 更新 Electron、Pillow 和 PyInstaller。

## 2.0.0

### 变更

- 新名称为页隐／Redactera，沿用旧版设置和安装标识。
- 填写关键词后可直接导出 PDF，也可先查看打码位置。图片导出可单独选择分辨率。
- 区分精确和近似匹配。较短关键词使用精确匹配，减少误打码。

### 修复与安全

- 打开设置和保存普通选项时按需保留已保存的云凭据，减少钥匙串授权提示。
- 修正 Mac 磁盘图标、系统名称及包元数据，补充改名升级步骤。
- 修正 Windows 安装器、更新器和卸载列表的图标。
- Windows Setup 使用完整包更新器，移除旧的差分解包组件，并以 UTF-8 保存安装包中的文件名。
- Windows 安装启动器采用上游的 DLL 加载修复。
- 更新 PDF 引擎与 HTTP 请求依赖。
- 双平台发行构建固定 Python 3.11.18 与 OpenSSL 3.5.9，并在冻结后端中核对实际版本。
- 对可能含有轮廓文字的文字页进行本机补识别，覆盖成组点阵图形，导出时提示核对相应页面。
- 单文档导入明确处理多选，合并效果相同的遮盖范围。
- 安装包关联应用源码摘要，阻止同版本旧前端通过发布检查。

- 改进扫描件预览、中文路径和大 PDF 的拖入处理。
- 修复 Windows 应用数据目录较深时，扫描件本地识别报找不到文件的问题。
- 升级本地 OCR 引擎至 Tesseract 5.5.4，修复多语言识别可能导致的引擎崩溃。
- 改进退出后的临时文件回收，并核对 Windows 后端进程的归属。
- 加强矢量内容和裁剪区域的处理。遇到无法安全处理的跨界矢量时提示失败。
- 云 OCR 设置说明实际上传内容。百度凭据通过 HTTPS 请求体传送。

## 1.x 历史

### v1.2.1-beta.3

新增更新与版本模块、五档打码范围，并收敛 CI 到 macOS / Windows。

### v1.2.1-beta.2

按页合并跨行命中与直接命中结果。

### v1.2.1-beta.1

修复 macOS 渲染进程 __dirname 白屏回归。

### v1.2.0

强化路径安全、Python 崩溃恢复和 API 凭证加密存储。

### v1.2.0-beta.8

测试版迭代发布。

### v1.2.0-beta.7

测试版迭代发布。

### v1.2.0-beta.6

测试版迭代发布。

### v1.2.0-beta.5

增强错误处理，覆盖 Python 后端崩溃场景。

### v1.2.0-beta.4

补充诊断日志以追踪路径异常。

### v1.2.0-beta.3

修复拖拽上传路径获取，改为主进程保存临时文件。

### v1.2.0-beta.2

修复 Windows 路径处理与图标显示问题。

### v1.2.0-beta.1

测试版：安全性与稳定性改进。

### v1.1.3

新增跨行敏感词检测与警告提示。

### v1.1.2

增强输入验证、错误处理与整体稳定性。

### v1.1.1

修复 CI 构建中的 Tesseract 打包问题。

### v1.1.0

内置 Tesseract，本地 OCR 开箱即用。

### v1.0.3-debug

历史调试构建。修复应用名、版本注入与 Windows EXE 上传路径。

### v1.0.2-debug

历史调试构建。修复 extraResources 路径格式，稳定发布构建流程。

### v1.0.1-debug

历史调试构建。在 CI 中加入 Python 后端可执行文件更严格的构建校验。

### v1.0.0

首次正式发布，提供基础 PDF 脱敏与三种 OCR 模式支持。
