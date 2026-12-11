<img src="assets/redactera-macos.png" width="80" height="80" alt="页隐应用图标">

# 页隐 · Redactera

**PDF Redaction & Document Sanitization**

页隐可以按关键词移除 PDF 中的敏感内容，支持文本、扫描件和混合页面。处理后保存一份新文件。

[下载安装包](https://github.com/WaterGauge/redactera/releases)

页隐 2.0.0 是本仓库的首个公开发行版。旧版应用使用 PDF Desensitization 名称。

## 使用

1. 选择或拖入 PDF。
2. 在「要打码的文字」里输入关键词，每行一项。
3. 点击「导出 PDF」，选择保存位置。

可以先点「查看打码效果」，按关键词定位处理位置。需要图片时，在导出菜单选择「导出为图片」，应用会将 PNG 文件打包成 ZIP。

![页隐显示合成 PDF 的打码结果和两个关键词的命中位置](docs/public/images/redactera.png)

*开发候选界面，使用合成 PDF。*

## 处理范围

- 支持跨行文字和扫描页面的识别。导出 PDF 时会清理附件、书签和元数据等内容，并将表单、批注等交互内容转为静态页面。
- 默认在本机识别，文档留在设备上。启用云识别前须授权所选服务。PaddleOCR 接收含打码前原文的静态 PDF 副本，百度 OCR 接收打码前需要识别的页面图像。 [隐私说明](docs/legal/PRIVACY.zh-CN.md)
- 识别结果受页面结构和图像质量影响。共享前请核对关键文字和扫描页。没有找到关键词时，另存的副本仍会保留原文。

## 安装

从官方发行页面选择适合系统和处理器的安装包。需要核对下载时，可对照 GitHub 同版附件的原生摘要。 [安装与升级指南](docs/public/installation.md)

旧版用户可下载当前发行版手动升级。Windows 11 x64 使用离线 Setup，默认仅为当前账户安装。macOS 发行采用临时签名（ad hoc），首次打开及旧名应用迁移见 [macOS 安装说明](docs/handbook/mac-signing-notarization.md)。

## 文档

- [开发与构建](docs/public/development.md)、[测试](docs/public/testing.md)、[架构与数据处理](docs/public/architecture.md)
- [版本记录](CHANGELOG.md)、[发布流程](docs/releases.md)、[贡献方式](CONTRIBUTING.md)
- [安全问题报告](SECURITY.md)、[AGPLv3 项目许可证](LICENSE)、[第三方组件许可](docs/public/licensing.md)、[使用条款](docs/legal/TERMS_OF_USE.zh-CN.md)

## English

Redactera is a desktop app for removing sensitive PDF content by keyword. Open a PDF, enter one term per line, and export a copy. You can preview matches before exporting to PDF or PNG ZIP.

OCR runs locally by default. Cloud OCR requires approval for the selected service. PaddleOCR receives a static PDF copy with the original content. Baidu OCR receives images of pages that need recognition before redaction. Check the exported copy before sharing, especially for scanned documents. [Privacy Notice](docs/legal/PRIVACY.en.md)

The screenshot shows the development build. Download the installer for your platform from the official release pages. The installation guide covers optional download verification and upgrades from earlier versions. [GitHub releases](https://github.com/WaterGauge/redactera/releases) · [Installation and upgrades](docs/public/installation.md)
