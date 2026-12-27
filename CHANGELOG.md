# 变更日志 / Changelog

## [Unreleased]

## [2.3.2] - 2026-12-27

### 简体中文

这是一次安全更新。为降低漏遮、错遮和隐藏文字残留的风险，页隐会停止处理部分无法可靠核对的 PDF。请复查此前导出或发送的敏感文件。

**安全**

- 2.3.1 和部分旧版本处理某些 PDF 时，可能在未发出警告的情况下漏掉敏感文字、遮错位置，或留下仍能提取的隐藏文字。回退旧版无法规避这些风险。
- 页隐会在识别前、删除内容后和保存时核对文字及其位置。发现文字丢失、错位，或因复杂裁剪、图像蒙版等原因无法可靠处理时，会停止整份任务并提示原因。即使文字在屏幕上显示正常，页隐也可能因无法核实裁剪范围而停止处理。
- 未通过清理检查的副本不会提交给在线识别服务。处理失败后，无法导出部分结果或本次处理前的旧结果。
- 请对照原件逐页核对，并独立检查敏感内容是否仍能提取。仅凭黑块或搜索不到关键词无法确认安全。无法确认时，请暂停转发并使用其他经验证的方式重新脱敏。

### English

This security update reduces the risk of missed or misplaced redactions and recoverable hidden text. Redactera now stops processing some PDFs it cannot reliably verify. Please review sensitive files you previously exported or shared.

**Security**

- On some PDFs, version 2.3.1 and several earlier versions could miss sensitive text, redact the wrong location, or leave hidden text recoverable without warning. Downgrading cannot reliably prevent these problems.
- Redactera checks text and its position before recognition, after removing content, and when saving. If text disappears or moves, or if complex clipping or image masks prevent reliable processing, Redactera stops the entire job and explains why. This can also affect PDFs whose text looks correct on screen.
- Redactera only sends copies to online recognition services after they pass the cleanup checks. If processing fails, you cannot export a partial result or a previous result from the same session.
- Compare each page with the original and independently check whether sensitive content can still be extracted. Black boxes or an unsuccessful keyword search alone cannot establish that a file is safe to share. If in doubt, stop sharing the file and redact it again using another verified method.

## [2.3.1] - 2026-12-23

### 简体中文

原件和打码结果现在支持连续阅读和无级缩放。Windows 升级时可以更换安装位置。

**变更**

#### Windows 安装与更新

- 升级时可以更换安装目录。已有页隐桌面快捷方式时，安装向导默认勾选“创建桌面快捷方式”，没有时默认不勾选。勾选后会创建或更新快捷方式，使其指向所选目录。取消勾选会移除已有的快捷方式。

#### PDF 预览

- 原件和打码结果都可以连续滚动阅读。预览默认适合宽度，页码随滚动更新，也可以输入页码或使用按钮跳转。
- 在预览区按住 Ctrl 滚动鼠标滚轮，可围绕指针位置无级缩放。Mac 上也可以用触控板捏合，或按住 Command 滚动鼠标滚轮。
- 在原件和打码结果之间切换时，预览会尽量保留阅读位置和缩放比例。点击打码记录可直接查看对应位置。

#### 文字识别与打码

- 设置中的“匹配与打码”会说明当前识别方式支持的匹配规则，并且只显示可用的遮盖范围。本地识别提供五档，百度 OCR 遮盖整行，PaddleOCR 服务的“整段”按服务返回的文本块遮盖。
- 切换识别方式后，如果原来的遮盖范围不再适用，需要重新选择才能保存。
- 使用本地识别和“整段”遮盖时，如果同一页命中多个关键词，页隐能更快地定位遮盖区域。

**修复**

- 修复 Windows 升级时可能丢失桌面快捷方式的问题。

### English

Scroll continuously and zoom smoothly in both original and redacted PDFs. On Windows, you can choose a new installation folder during an upgrade.

**Changed**

#### Windows installation and updates

- You can change the installation folder during an upgrade. The installer selects the desktop shortcut option by default only if you already have a Redactera shortcut on your desktop. Select it to create or update the shortcut for the chosen folder. Clear it to remove an existing shortcut.

#### PDF preview

- Scroll continuously through the original or redacted PDF. Pages fit the preview width by default. The page number updates as you scroll. You can also enter a page number or use the navigation buttons.
- Hold Ctrl and scroll the mouse wheel to zoom smoothly around the pointer. On Mac, you can also pinch on the trackpad or hold Command and scroll.
- When you switch between the original and redacted PDFs, the preview keeps your reading position and zoom level where possible. Click a redaction entry to jump to its location.

#### Text recognition and redaction

- In Settings, you can see how the selected OCR service matches keywords and which redaction scopes are available. Local OCR offers five scopes. Baidu OCR redacts entire lines. With PaddleOCR, paragraph redaction covers the text block returned by the service.
- If you switch OCR services and the previous scope is unavailable, select a new scope before saving.
- Local OCR locates paragraph redactions faster when multiple keywords match on the same page.

**Fixed**

- Fixed an issue that could remove the desktop shortcut during a Windows upgrade.

## [2.3.0] - 2026-12-17

### 简体中文

界面全面焕新，本地 OCR 引擎由 Tesseract 更换为 RapidOCR，大幅提升中文识别能力。

**升级前须知**

- 本版 macOS 最低支持版本调整为 macOS 14.0，且仅支持 Apple Silicon 芯片的 Mac。升级前请确认设备符合要求。

**变更**

#### 界面更新

- 重新设计应用主界面和设置界面，更新整体布局、控件及视觉样式。
- 调整文档预览、关键词列表和结果面板的布局，让文档处理和结果查看更加直观。
- 整理设置选项，按功能重新分类，支持浅色、深色和跟随系统的外观模式。

#### 文字识别

- 将本地文字识别引擎由 Tesseract 更换为 RapidOCR，大幅改善扫描文档中中文印刷文字的识别效果。

#### 更新管理

- 新版本发布后，可在工作台查看更新提醒，选择查看更新、稍后处理或忽略此版本更新提示。
- 升级后首次启动时，自动显示本次更新日志。

**新增**

#### 文档复核

- 点击关键词即可跳转到文档中的对应位置。
- 同一关键词有多处匹配时，可以逐处查看，也可以输入序号直接跳转。
- 原件已有的遮盖与本次打码结果分别显示，方便核对处理前后的差异。

**修复**

- 修复部分 PDF 文件因内部对象编号不连续而导致处理异常中断的问题。

### English

A completely redesigned interface and a new local OCR engine, replacing Tesseract with RapidOCR, bring substantially improved Chinese text recognition.

**Before upgrading**

- macOS 14.0 or later is required. This release supports Apple Silicon Macs only.

**Changed**

#### Interface

- Redesigned the main window and Settings, including their layouts, controls, and visual styles.
- Refined the document preview, keyword list, and results panel for a clearer workflow.
- Reorganized Settings by function and added Light, Dark, and System appearance modes.

#### Text recognition

- Replaced Tesseract with RapidOCR as the local OCR engine, substantially improving Chinese printed-text recognition in scanned documents.

#### Update management

- New releases appear as notifications in the workspace. You can view the update, dismiss the notification, or choose not to be notified about that version again.
- Release notes are displayed automatically the first time you launch the app after upgrading.

**Added**

#### Document review

- Select a keyword to jump to its corresponding location in the document.
- Review multiple matches one at a time or enter an occurrence number to jump directly to it.
- View existing redactions in the original document separately from redactions made in the current session.

**Fixed**

- Fixed an issue that could interrupt processing of certain PDFs with non-contiguous internal object numbers.

## [2.2.0] - 2026-12-13

### 简体中文

**升级前须知**

- 从 2.1.2 升级到 2.2.0 时，请手动下载安装包。若 Windows 安装向导提示需要迁移，请先用原安装账户运行 2.1.2 安装向导。

**新增**

#### 更新与安装

- 从 2.2.0 起，页隐默认在启动时自动检查更新。你可以在设置中关闭自动检查，也可以随时手动检查。检查和下载更新时可以继续处理文档。
- 发现适用于当前系统的新版本后，你可以选择稍后处理或在应用内下载。页隐会验证更新信息的签名和安装包的完整性。
- Windows 用户可以在应用内确认退出并安装更新。请先导出需要保留的结果。升级时可以选择创建桌面快捷方式。
- macOS 用户可通过“显示安装文件”找到已验证的安装包，再手动完成安装。

**修复**

- 修复了 Windows 升级写入失败时旧版程序可能被移除的问题。

### English

**Before upgrading**

- To upgrade from 2.1.2 to 2.2.0, download and run the installer manually. If Windows Setup asks you to migrate, run the 2.1.2 installer first using the original Windows account.

**Added**

#### Updates and installation

- Starting with 2.2.0, Redactera checks for updates at startup by default. You can turn this off in Settings or check manually at any time. You can keep working while Redactera checks for or downloads updates.
- When a compatible update is available, you can defer it or download it in the app. Redactera verifies the signed update information and checks the installer’s integrity.
- On Windows, you can confirm in the app to quit and install an update. Export any results you want to keep first. You can also choose to create a desktop shortcut during an upgrade.
- On macOS, reveal the verified disk image in Finder and complete the installation manually.

**Fixed**

- Fixed a Windows upgrade issue that could remove the previous version if writing the new files failed.

## [2.1.2] - 2026-12-05

### 简体中文

**新增**

- Windows 新装时可在安装选项中选择是否创建桌面快捷方式，默认勾选。
- 检查更新同时查询 GitHub 源和腾讯源。两源提供同一版本时，按系统地区推荐手动下载入口。
- 检查更新仅显示正式稳定版。隐私说明新增腾讯源的网络访问说明，升级后需重新知悉确认。

**变更**

- Windows 离线安装改为随应用部署 VC++ 运行库，省去单独安装系统运行库的步骤。

**修复**

- Windows 安装向导正常显示离线使用条款和隐私说明的标题、列表和表格。
- 检查更新后，新版本说明按 Markdown 排版，长链接和文本在设置窗口内折行。
- 两个来源的版本不一致时，以 GitHub 成功核对的正式版本为准。GitHub 无法访问时仍可从腾讯源检查更新。

### English

**Added**

- Windows Setup lets you choose whether to create a desktop shortcut for a fresh installation. The option is selected by default.
- Update checks use GitHub and the Tencent Mirror. When both offer the same version, your system region determines the recommended download page.
- Update checks show stable releases only. The Privacy Notice now describes access to the Tencent Mirror and requires renewed acknowledgement after upgrading.

**Changed**

- Windows Setup deploys the Visual C++ runtime with the app, removing the separate system-wide runtime installation step.

**Fixed**

- Windows Setup formats headings, lists, and tables in the offline Terms of Use and Privacy Notice.
- New release notes use Markdown formatting after an update check. Long links and text wrap inside Settings.
- If the sources disagree, a successful GitHub check determines which stable update is offered. The Tencent Mirror remains available when GitHub is unreachable.

## [2.1.1] - 2026-12-03

### 简体中文

**新增**

- Windows 和 macOS 首次使用时可离线查阅并确认知悉使用条款、隐私说明及脱敏结果复核要求。法律文件实质修订后会再次提示。
- 法律文件可跟随系统语言，也可在设置中指定简体中文或英文。

**变更**

- 改善法律全文和应用内更新日志的排版，保留标题、列表和表格结构。
- Windows 安装向导提供离线法律文件阅读，知悉确认在应用内完成并保存在本机。

**修复**

- 修复 Windows 新装或升级后，搜索结果及详情窗格中的页隐图标显示。

### English

**Added**

- Read and acknowledge the Terms of Use, Privacy Notice, and redaction review reminder offline when you first use the app on Windows or macOS. You will be prompted again when either legal document changes substantively.
- Legal documents can follow the system language, or you can choose Simplified Chinese or English in Settings.

**Changed**

- Legal documents and in-app release notes now display headings, lists, and tables as formatted text.
- The Windows installer offers offline access to legal documents. Acknowledgement takes place in the app and is saved locally.

**Fixed**

- Fixed the Redactera icon in Windows search results and the details pane after installation or upgrade.

## [2.1.0] - 2026-12-02

### 简体中文

**新增**

- 新增使用条款与隐私说明。
- Windows 11 x64 提供简体中文和英文离线安装向导，支持按用户或全机安装、修复和卸载。升级正式版 1.2.0、2.0.0 或 2.0.1 时，可在确认新版读回原设置和凭据后移除旧版。
- 可自定义安装位置。内置 Microsoft Visual C++ 运行库，无需联网安装。

**安全**

- 云 OCR 发送文档前须授权实际接收方。升级保留已保存的服务设置和凭据，授权前使用本地识别。
- Windows 本地 OCR 使用受维护的 OpenSSL 3.5 系列运行库。

### English

**Added**

- Added Terms of Use and a Privacy Notice.
- The Windows 11 x64 offline installer supports Simplified Chinese and English, per-user and all-users installation, custom locations, repair, and uninstallation. Upgrades from 1.2.0, 2.0.0, or 2.0.1 can remove the earlier version after the new version has read the original settings and credentials.
- Bundled the Microsoft Visual C++ runtime for offline installation.

**Security**

- Cloud OCR requires explicit authorization for the selected service before it transmits documents. Upgrades preserve saved service settings and credentials and use local OCR until authorization is granted.
- Windows local OCR uses the maintained OpenSSL 3.5 series.

## [2.0.1] - 2026-11-22

### 简体中文

**变更**

- 改善大型 PDF 预览和 PNG ZIP 导出，减少临时文件占用。
- 改善处理超时、取消和异常退出后的恢复，修复编辑旧版近似匹配设置时的兼容问题。
- 改善 GitHub 更新检查及访问频率受限时的提示，更新应用运行环境和图像处理组件。

### English

**Changed**

- Improved large PDF previews and PNG ZIP exports while reducing temporary storage use.
- Improved recovery after timeouts, cancellation and unexpected exits. Fixed compatibility when editing older approximate matching settings.
- Improved GitHub update checks and rate limit messages. Updated the app runtime and image processing components.

## [2.0.0] - 2026-11-16

### 简体中文

**变更**

- 应用更名为页隐（Redactera），沿用原有设置和安装标识。修正 macOS 与 Windows 上的应用及安装图标。
- 输入关键词后可直接导出 PDF，也可先预览遮盖位置。图片导出可单独选择分辨率。
- 区分精确匹配和近似匹配，短关键词只做精确匹配。改进扫描件预览、中文路径和大文件拖入。
- 对可能含轮廓文字的页面补充本地识别，提示核对相关页面。遇到无法安全处理的跨界矢量图形时停止处理。
- Windows 改用完整包更新，修复安装启动器加载动态库的问题。更新 PDF 引擎、本地识别引擎和网络组件。

**修复**

- 修复 Windows 深层目录下的本地识别错误和多语言识别崩溃，改进退出时的临时文件清理。

**安全**

- 说明云识别实际上传的内容，减少不必要的钥匙串提示。百度凭据改用 HTTPS 请求体传送。

### English

**Changed**

- Renamed the app to Redactera while retaining existing settings and installation identifiers. Corrected app and installer icons on macOS and Windows.
- Export a PDF directly after entering keywords or preview the redactions first. Choose a resolution for each image export.
- Distinguished exact and approximate matches. Short keywords use exact matching only. Improved scanned previews and drag-and-drop for large files and paths containing Chinese characters.
- Added local recognition and review prompts for pages that may contain outlined text. Processing stops if vector graphics that cross a redaction boundary cannot be handled safely.
- Switched Windows updates to full packages and fixed library loading in the installer launcher. Updated the PDF, OCR and networking components.

**Fixed**

- Fixed local recognition errors in deeply nested Windows folders and crashes during multilingual recognition. Improved temporary file cleanup on exit.

**Security**

- Clarified what cloud recognition uploads, reduced keychain prompts and moved Baidu credentials into the HTTPS request body.

## [1.2.1-beta.3]

### 简体中文

1.2.1 系列的历史测试版。

**新增**

- 新增版本检查和五档打码范围。

**变更**

- 合并同页跨行与直接命中。

**修复**

- 修复 macOS 白屏问题。

### English

Historical test build of the 1.2.1 series.

**Added**

- Added version checks and five redaction scopes.

**Changed**

- Combined cross-line and direct matches on each page.

**Fixed**

- Fixed a blank window on macOS.

## [1.2.0]

### 简体中文

**变更**

- 改进文件路径保护、拖入文件处理和后台服务崩溃恢复，加密保存 API 凭据。

### English

**Changed**

- Improved path protection, drag-and-drop and recovery after processing service crashes. Added encrypted storage for API credentials.

## [1.1.0]

### 简体中文

**新增**

- 内置 Tesseract，安装后即可使用本地文字识别。后续修订增加跨行敏感词检测和提示。

### English

**Added**

- Bundled Tesseract for local OCR. Later revisions added detection and warnings for keywords spanning lines.

## [1.0.0]

### 简体中文

**新增**

- 首次正式发布，支持 PDF 关键词脱敏和三种文字识别模式。

### English

**Added**

- Initial release with keyword-based PDF redaction and three OCR modes.
