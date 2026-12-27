<img src="assets/redactera-macos.png" width="80" height="80" alt="页隐应用图标">

# 页隐 · Redactera

> [!WARNING]
> **安全更新｜建议立即升级到 [2.3.2](https://github.com/WaterGauge/redactera/releases/tag/v2.3.2)，并复查此前导出或已发送的敏感文件。**
>
> 2.3.1 和部分更早版本处理某些 PDF 时，可能在没有警告的情况下漏遮、遮错位置，或留下仍可提取的隐藏文字。升级不会改变已导出的文件。请对照原件逐页核对，并独立检查敏感内容能否提取。仅凭黑块或搜索不到关键词无法确认安全。无法确认时，请暂停转发，用其他经验证的方式重新脱敏。
>
> **导出前请检查关键词前后需要保留的文字。** 在 2.3.2 中，如果关键词是连续中文或英文单词的一部分，「常规」和「严格」都可能把整串文字一起删除，且没有额外提示。若预览中缺少应保留的内容，请勿使用该结果。
>
> 2.3.2 加强了对文字和位置的核对。遇到无法可靠处理的 PDF，页隐会停止整份任务并说明原因。请勿回退旧版绕过提示。我们计划在 2.3.3 中保留这些安全检查，改善对嵌入中文字体、图片和表格的处理。

页隐可以按关键词移除 PDF 中的敏感内容。无论是文字版、扫描件，还是两者混排的文档，都可以先逐处核对，再导出副本。默认在本机识别，文档留在设备上。

[从 GitHub 下载](https://github.com/WaterGauge/redactera/releases) · [从腾讯源下载](https://cnb.cool/redactera/mirror/-/releases) · [English](#english)

## 使用

1. 选择或拖入一个 PDF，在「要打码的文字」中每行输入一个关键词。
2. 选择「预览打码」，点击关键词查看匹配位置。同一个词出现多次时，可以逐处查看，也可以输入序号跳转。
3. 在「原件」和「打码结果」之间切换，分别核对原件已有的遮盖和本次打码的内容。
4. 点击「导出 PDF」保存副本。需要图片时，在旁边的菜单中选择「导出为图片…」，将各页 PNG 打包成 ZIP。

原件和打码结果都可以连续滚动阅读。点击「整页」查看当前页全貌，点击「宽度」让页面适应预览区宽度。将指针移到要细看的位置，按住 Ctrl 滚动鼠标滚轮即可无级缩放。Mac 上还可以用触控板双指捏合，或按住 Command 滚动鼠标滚轮。

![页隐工作台显示合成文档的打码结果](docs/public/images/redactera.png)

## 处理范围

- 页隐使用 RapidOCR 在本地识别扫描内容。启用云识别前须授权所选服务。PaddleOCR 服务接收含打码前原文的静态 PDF 副本，百度 OCR 接收需要识别的页面图像。详见[隐私说明](docs/legal/PRIVACY.zh-CN.md)。
- 导出时会移除文件属性、附件和书签，表单和批注不能再编辑，链接不能点击。
- 扫描质量和版面会影响识别及遮盖范围。未识别或未匹配的敏感内容可能仍在副本中。分享前请核对需要移除和保留的内容。

## 安装与更新

- **Windows 11 x64** 使用离线安装程序，默认仅为当前账户安装。
- **macOS 14.0 及以上版本** 支持 Apple Silicon 芯片的 Mac。打开 arm64 DMG，将页隐拖入「应用程序」。应用采用临时签名，首次打开请参阅 [macOS 安装说明](docs/handbook/mac-signing-notarization.md)。

从 2.2.0 起，桌面版默认在启动时检查更新。也可以在「设置」的「更新」页手动检查。选择下载后，页隐会核验更新信息的签名和安装包的完整性。Windows 上可确认退出并安装，Mac 上请点击「显示安装文件」后手动安装。手动下载、旧版迁移和文件校验见[安装与升级指南](docs/public/installation.md)。

## 文档

- [开发与构建](docs/public/development.md)、[测试](docs/public/testing.md)、[架构与数据处理](docs/public/architecture.md)
- [版本记录](CHANGELOG.md)、[发布流程](docs/releases.md)、[贡献方式](CONTRIBUTING.md)
- [安全问题报告](SECURITY.md)、[AGPLv3 项目许可证](LICENSE)、[第三方组件许可](docs/public/licensing.md)、[使用条款](docs/legal/TERMS_OF_USE.zh-CN.md)

## English

> [!WARNING]
> **Security update | We recommend upgrading to [2.3.2](https://github.com/WaterGauge/redactera/releases/tag/v2.3.2) now and reviewing sensitive files you previously exported or shared.**
>
> On some PDFs, version 2.3.1 and several earlier versions could miss sensitive text, redact the wrong location, or leave hidden text recoverable without warning. Upgrading does not change existing exports. Compare each page with the original and independently check whether sensitive content can still be extracted. Black boxes or an unsuccessful keyword search alone cannot establish safety. If in doubt, stop sharing the file and redact it again using another verified method.
>
> **Before exporting, check the text on both sides of each match.** In 2.3.2, if a keyword is part of a continuous run of Chinese characters or an English word, both **常规** (normal) and **严格** (strict) can remove the entire run or word without an additional warning. If the preview is missing text you need to keep, do not use that result.
>
> Version 2.3.2 adds checks for text and its position. If Redactera cannot process a PDF reliably, it stops the entire job and explains why. Do not downgrade to bypass these checks. Version 2.3.3 is planned to improve support for embedded Chinese fonts, images, and tables while keeping these safeguards in place.

Redactera removes sensitive content from PDFs by keyword. It handles text, scanned pages and mixed documents. The interface is in Simplified Chinese.

1. Open or drop a PDF and enter one keyword per line.
2. Select **预览打码** to preview redactions. Select a keyword to review its matches one by one or jump to an occurrence by number.
3. Switch between the original and the result to compare existing redactions with the new ones.
4. Select **导出 PDF** to save a copy, or use the adjacent menu to export a ZIP of PNG images.

You can scroll continuously through the original or redacted PDF. Select **整页** to see the whole page or **宽度** to fit the page to the preview width. To zoom smoothly around a detail, point at it and hold Ctrl while scrolling the mouse wheel. On Mac, you can also pinch on the trackpad or hold Command while scrolling.

RapidOCR runs locally by default. Cloud OCR requires approval for the selected service. PaddleOCR receives a static copy of the original PDF. Baidu OCR receives images of pages that need recognition. Sensitive text that goes undetected or unmatched may remain in the output. Check the exported copy before sharing. [Privacy Notice](docs/legal/PRIVACY.en.md) · [Terms of Use](docs/legal/TERMS_OF_USE.en.md)

Download the installer for Windows 11 x64 or macOS 14.0 and later on Apple Silicon from [GitHub](https://github.com/WaterGauge/redactera/releases) or the [Tencent mirror](https://cnb.cool/redactera/mirror/-/releases). Since version 2.2.0, the desktop app checks for updates at startup by default. It verifies signed update information and checks the integrity of the installer you choose to download. On Windows, confirm to quit and install. On Mac, reveal the downloaded disk image and install manually. See [Installation and upgrades](docs/public/installation.md).
