# 第三方组件许可

页隐项目源码采用 [GNU AGPLv3](../../LICENSE)（AGPL-3.0-only）。第三方运行时、PDF 引擎、OCR 工具和字体继续适用各自的许可。

- PDF 处理使用 PyMuPDF 和 MuPDF。上游提供 AGPLv3 与商业许可，所用 PyMuPDF 源码版本附带 AGPLv3 文本。[PyMuPDF 许可说明](https://pymupdf.readthedocs.io/en/latest/about.html#license-and-copyright) · [PyMuPDF 1.28.2 的许可文本](https://github.com/pymupdf/PyMuPDF/blob/1.28.2/COPYING)
- 桌面运行时包含 Electron 及其 Chromium、Node.js 等依赖。运行时的许可声明以 Electron 对应版本的发行内容为准。[Electron 许可](https://github.com/electron/electron/blob/v45.3.3/LICENSE)
- 预览使用 PDF.js。其主代码采用 Apache 2.0，随附的字体、CMap 和解码资源有各自的声明文件。[PDF.js 源码及许可](https://github.com/mozilla/pdf.js)
- 本地 OCR 使用 Tesseract 和语言模型。Tesseract 主项目采用 Apache 2.0，模型与平台动态库的许可按实际构建资源核对。[Tesseract 许可](https://github.com/tesseract-ocr/tesseract/blob/main/LICENSE) · [语言模型](https://github.com/tesseract-ocr/tessdata)
- 界面字体 DM Sans 与 IBM Plex Sans 采用 SIL Open Font License 1.1。[DM Sans](https://github.com/googlefonts/dm-fonts) · [IBM Plex](https://github.com/IBM/plex)

2.1 的 Windows 安装器使用 WiX Toolset 7.0.1 的 Burn 和引导程序接口，适用 Microsoft Reciprocal License。安装后的 `resources/third-party-licenses/windows-installer/` 收录 WiX 许可和上游源码地址。从 2.1.2 起，Windows 冻结后端随应用部署微软原版 VC++ x64 运行库。三个 DLL 的版本、文件名和许可链接见 `resources/dist/python-licenses.zip`，摘要见上游锁。历史版本的随包组件见各自的发行包和源码。 [构建与源码锁](../../scripts/release-upstream.json) · [WiX 源码与许可](https://github.com/wixtoolset/wix/tree/642f1a0f7c857ffa4fc9fa3f9d1433aab895dd29) · [微软再分发清单](https://learn.microsoft.com/en-us/visualstudio/releases/2026/redistribution)

应用资源包含项目的 `LICENSE`、界面和预览依赖的 `third-party-licenses/`，以及 CPython 和冻结后端所用 Python 发行包的 `dist/python-licenses.zip`。发行工作流锁定 Python Build Standalone 的原生归档，随发行版提供项目、PyMuPDF、MuPDF、CPython 和该 Python 构建所用 OpenSSL 的对应源码，以及其他实际分发组件的许可与适用源码。 [构建与源码锁](../../scripts/release-upstream.json) · [版本与发布](../releases.md)
