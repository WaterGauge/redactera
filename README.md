<img src="assets/redactera-macos.png" width="80" height="80" alt="页隐应用图标">

# 页隐 · Redactera

> [!WARNING]
> **2.3.2 及更早版本存在漏遮和误删风险。请复查已导出或已发送的敏感文件。**
>
> 如仍使用旧版，建议升级到 [2.3.2](https://github.com/WaterGauge/redactera/releases/tag/v2.3.2)。2.3.2 加强了检查，但部分 PDF 仍可能出现以下问题。
>
> - **漏遮或错遮。** 有些 PDF 会在几乎相同的位置反复绘制文字，或显示的字与提取出的字不同。同一个关键词可能在首页已打码，后面仍清晰可见，且没有漏遮警告。也可能误删其他文字。
> - **隐藏内容仍可恢复。** 被裁剪或遮住的图片可能仍保留完整原图。部分更早版本还可能留下可提取的隐藏文字。
> - **应保留的内容消失。** 「严格」和「常规」都可能删掉关键词所在的整串中文或整个英文单词，或遮住邻字笔画。页脚的渐变色可能扩大到整页，即使该页没有命中关键词，也可能盖住原本可见的文字。
>
> **分享前请逐页对照原件，检查所有应遮和应保留的内容，并独立检查能否从导出的 PDF 中恢复敏感文字或图片。** 只看黑块、搜索不到关键词或没有警告，都不能确认安全。无法核实时，请暂停分享，改用其他经验证的方式重新脱敏。使用云识别时，即使任务最终失败，部分内容也可能已发给所选服务。
>
> 升级不会改变已导出的文件，请勿降级绕过检查。我们预计在 **2.3.3** 中初步修复上述问题，并在后续 **2.4.0** 和 **2.5.0** 中进一步完善修复。2.3.3 对仍无法安全处理的文件将停止整份任务。**各版本的发布时间将视开发进度另行公布。**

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

- **Windows 11 x64** 使用离线安装程序，默认仅为当前账户安装。Windows 10 用户可自行验证现有安装包是否可用，项目不保证其兼容性。
- **macOS 14.0 及以上版本** 支持 Apple Silicon 芯片的 Mac。打开 arm64 DMG，将页隐拖入「应用程序」。应用采用临时签名，首次打开请参阅 [macOS 安装说明](docs/handbook/mac-signing-notarization.md)。

从 2.2.0 起，桌面版默认在启动时检查更新。也可以在「设置」的「更新」页手动检查。选择下载后，页隐会核验更新信息的签名和安装包的完整性。Windows 上可确认退出并安装，Mac 上请点击「显示安装文件」后手动安装。手动下载、旧版迁移和文件校验见[安装与升级指南](docs/public/installation.md)。

## 文档

- [开发与构建](docs/public/development.md)、[测试](docs/public/testing.md)、[架构与数据处理](docs/public/architecture.md)
- [版本记录](CHANGELOG.md)、[发布流程](docs/releases.md)、[贡献方式](CONTRIBUTING.md)
- [安全问题报告](SECURITY.md)、[AGPLv3 项目许可证](LICENSE)、[第三方组件许可](docs/public/licensing.md)、[使用条款](docs/legal/TERMS_OF_USE.zh-CN.md)

## English

> [!WARNING]
> **Version 2.3.2 and earlier versions can miss redactions or remove content you need to keep. Please review sensitive files you have already exported or shared.**
>
> If you use an older version, we recommend upgrading to [2.3.2](https://github.com/WaterGauge/redactera/releases/tag/v2.3.2). Despite the additional checks in 2.3.2, we have reproduced the following problems in some PDFs.
>
> - **Missed or incorrect redactions.** A PDF may draw the same text several times in nearly the same position, or its visible letters may differ from the text you can extract. A keyword can be redacted on the first page and remain visible on later pages without warning. Other text may be removed by mistake.
> - **Recoverable hidden content.** A cropped or covered image may still contain the full original. Some earlier versions can also leave hidden text that can be extracted.
> - **Loss of visible content.** Both **严格** (strict) and **常规** (normal) can remove an entire Chinese character sequence or English word containing a keyword, or cover parts of neighboring letters. A footer gradient can expand to hide text across a page, even on a page with no matches.
>
> **Before sharing, compare every page with the original. Check what should be removed and what should remain. Independently check whether sensitive text or images can be recovered from the exported PDF.** Black boxes, an unsuccessful search, or the absence of warnings cannot establish safety. If in doubt, stop sharing and redact the file again using another verified method. If you use cloud recognition, the selected service may already have received content even if the job ultimately fails.
>
> Upgrading does not change existing exports. Do not downgrade to bypass checks. We expect to begin addressing these issues in **2.3.3**, with further fixes in **2.4.0** and **2.5.0**. Version 2.3.3 will stop the entire job when a file cannot be processed safely. **Release dates will be announced as development progresses.**

Redactera removes sensitive content from PDFs by keyword. It handles text, scanned pages and mixed documents. The interface is in Simplified Chinese.

1. Open or drop a PDF and enter one keyword per line.
2. Select **预览打码** to preview redactions. Select a keyword to review its matches one by one or jump to an occurrence by number.
3. Switch between the original and the result to compare existing redactions with the new ones.
4. Select **导出 PDF** to save a copy, or use the adjacent menu to export a ZIP of PNG images.

You can scroll continuously through the original or redacted PDF. Select **整页** to see the whole page or **宽度** to fit the page to the preview width. To zoom smoothly around a detail, point at it and hold Ctrl while scrolling the mouse wheel. On Mac, you can also pinch on the trackpad or hold Command while scrolling.

RapidOCR runs locally by default. Cloud OCR requires approval for the selected service. PaddleOCR receives a static copy of the original PDF. Baidu OCR receives images of pages that need recognition. Sensitive text that goes undetected or unmatched may remain in the output. Check the exported copy before sharing. [Privacy Notice](docs/legal/PRIVACY.en.md) · [Terms of Use](docs/legal/TERMS_OF_USE.en.md)

Download the installer for Windows 11 x64 or macOS 14.0 and later on Apple Silicon from [GitHub](https://github.com/WaterGauge/redactera/releases) or the [Tencent mirror](https://cnb.cool/redactera/mirror/-/releases). Windows 10 users may test existing installers themselves, but compatibility is not guaranteed. Since version 2.2.0, the desktop app checks for updates at startup by default. It verifies signed update information and checks the integrity of the installer you choose to download. On Windows, confirm to quit and install. On Mac, reveal the downloaded disk image and install manually. See [Installation and upgrades](docs/public/installation.md).
