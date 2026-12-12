# 开发与构建

项目使用Electron45.3.3、React19、TypeScript5、Python3.11和PyMuPDF。构建工具为Node24、Electron Forge8与PyInstaller6.22.3。Windows与macOS分别使用本机原生工具构建，不能复用另一平台的后端、node_modules或Python虚拟环境。

准备 Node 24、Python 3.11 和 Tesseract 5.5.4 或更新版本，确认 eng、chi_sim、chi_tra 语言数据可用。创建项目 Python 虚拟环境，安装 python-backend/requirements.txt 中的固定依赖，再运行 npm ci。

常用命令：

```sh
npm start
npm run typecheck
npm run lint
npm test
npm run build:backend
npm run package
npm run make
```

使用 `PDF_DESENSITIZATION_PYTHON` 指定开发后端解释器，`PDF_BUILD_PYTHON` 指定构建解释器。两端均使用 `npm run build:backend`，由同一入口确认 Node 与 Python 的原生系统及架构一致，再运行 `python-backend/build_backend.py`。必要时使用 `PDF_TESSERACT_PATH` 和 `PDF_TESSDATA_DIR` 指定现有 OCR 资源。Windows 变量使用实际 Windows 路径。

Windows 可以在安装 Node 依赖后运行 `node scripts/prepare-windows-ocr.cjs`，将输出的可执行文件路径设为 `PDF_TESSERACT_PATH`。脚本按 [Windows OCR 锁清单](../../scripts/windows-ocr-lock.json) 校验上游归档和提取文件的 SHA256。冻结时，Tesseract 及其依赖（含 OpenSSL）保存在独立的 `tesseract` 子目录，Python 使用自身原生归档中的 OpenSSL。

Windows 11 x64 的 `npm run make` 使用 WiX 构建完整离线 Setup。准备含 MSVC v143（14.44）x86/x64 和 Windows SDK 10.0.26100.0 的 Visual Studio 工具链，并提供 [上游锁](../../scripts/release-upstream.json) 指定的三个原版 x64 VC++ DLL。构建从现有授权工具链的再分发目录逐件核对 SHA-256。[锁定的 WiX 包](../../scripts/windows-installer/wix/toolchain.json) 使用 `.project-state/windows-installer/inputs/wix` 缓存。.NET SDK 10.0.404 运行 WiX，目标系统的 WPF 向导使用 .NET Framework 4.8。构建回提核对 Setup 中唯一的应用 MSI。成品位于 `out/make/wix/x64`。

Windows可通过WSL调度原生node.exe和python.exe；先运行python3 scripts/windows-wsl-audit.py做只读环境核验。该脚本只确认环境，不证明Windows桌面GUI已通过。副本应放Windows文件系统的独立目录，传给exe的路径先转换并核对；Linux或WSLg应用结果不算Windows原生验证。

默认 package/make 会重新构建后端并执行资源与三语言自检；后端版本、协议、源码摘要或打包资源不匹配时拒绝继续。正式包关闭Node调试入口，不包含E2E宿主。Windows安装包需在Windows本机构建；macOS安装包需在对应架构Mac构建。

双平台 CI 使用 `scripts/release-upstream.json` 中锁定的 Python 和 OpenSSL。运行 `node scripts/prepare-release-python.cjs` 可将同一归档解包到项目的 `.project-state/release-python` 目录。命令输出的 `executable` 可用于设置 `PDF_BUILD_PYTHON`，发行构建同时设置 `PDF_REQUIRE_RELEASE_RUNTIME=1`。后端自检记录实际冻结的 Python、OpenSSL、PDF 引擎及 OCR 版本。

需要准备版本时，运行 `npm run set-version -- 2.1.1-rc.1`。命令调用 npm 同步项目与锁文件，保留手工创建标签的发行流程。命令中断后，先用 `git diff -- package.json package-lock.json` 核对两份文件，再重新运行版本设置。用 `node scripts/release-version.cjs refs/tags/v2.1.1-rc.1` 核对版本一致性。正式分发按[版本与发布](../releases.md)执行。

Windows 冻结后端使用随包的 Microsoft Visual C++ x64 运行库。直接运行开发用 Python 解释器时，按所用解释器的要求准备系统运行库。

## 图标资源

双平台原图、透明母版与生成说明在 [redactera-icon-sources](../../redactera-icon-sources/ASSET_NOTES.md)。修改图标后运行 `npm run icons:generate`，再运行 `npm run icons:verify`。为保持已批准图标的原始字节，生成环境单独使用 `scripts/icon-requirements.txt` 中锁定的 Pillow 11.1.0，仅处理版本库中已审核的图标素材。使用独立 Python 虚拟环境并通过 `PDF_ICON_PYTHON` 指定其解释器；不要将此依赖装入运行时或冻结后端环境。CI 使用 Pillow 验证图标尺寸，并比较重新生成的文件与仓库中的文件。

## 后端源码身份与子包

Node 构建脚本复用 Python 的后端源码清单，按仓库相对路径的 ASCII 顺序计算 `python-backend/` 生产输入的 SHA-256。包内后端身份绑定实际源码输入、发行上游锁、应用版本和后端协议。整套发行候选以 Git 提交、源码树和对应的构建运行追溯。后端生产文件有变动时重新冻结后端。

后端源文件及目录名使用 ASCII 字母、数字、下划线、点和连字符，首字符为字母、数字或下划线，不使用末尾点、Windows 设备保留名或大小写冲突名。生产输入禁止符号链接、目录联接及特殊文件。所有层级排除隐藏项、`__pycache__`、`.pyc`、`.pyo`；仅后端根层保留 `tests`、`build`、`dist`、`coverage`、`htmlcov`、`venv`、`env`、`node_modules`、`tmp`、`temp`、`logs`、`coverage.xml` 作为非生产用途（不区分大小写）。不得从排除项导入生产模块或加载生产资源；本地私有资料与生成产物应放在项目专用状态目录或其他隔离位置，不放进生产树。此命名规则不限制用户打开或导出的文件名。

从后端目录运行 `python source_inventory.py --check-types`，对同一输入集合中的所有 Python 模块执行 mypy。冻结构建对 PyInstaller Analysis 实际收集的 Python 源文件逐项检查，当前仅原生构建入口 `build_backend.py` 是明确的构建专用模块例外。Analysis 同时拒绝未列入清单的项目模块及未声明的外部来源；解释器标准库和所选安装环境的库目录由锁定的 Python 及安装工具提供。Python 生成清单时会检查 Windows 文件属性。新增动态导入、模型、词表、原生库等资源仍需显式核对冻结配置、实际产物、许可与来源；源码摘要不能替代资源打包与成品验证。

正式构建在固定 Git checkout 中执行，以 `PDF_REQUIRE_RELEASE_RUNTIME=1` 要求锁定的 Python 和 OpenSSL。发行准备使用验收候选绑定的源码提交和 Git 归档。正常开发与公开源码归档构建仍检查实际后端、运行时和成品资源。

## Windows 安装器

原生 Windows x64 的 `npm run make` 在同一次构建中依次制备普通应用和 WiX 离线安装器。Forge 校验应用身份、实际资源及冻结后端，WiX 回提检查 Setup 中唯一的应用 MSI。冻结构建核对归档中的三个锁定运行库 DLL，原生安装、升级及卸载按受影响范围验证。


## 发行渠道与更新基础

首次正常启动的法律文件知悉记录保存在当前账户的 `settings.json`。使用条款或隐私说明发生实质修订时，在 `src/types/legal.ts` 提升对应文件的修订号。普通版本更新、语言切换及排版调整沿用原修订号。

桌面版继续使用原有应用身份、用户数据和系统加密凭据。当前未启用商店版：检测到 MSIX 或 MAS 包上下文时拒绝启动桌面业务，不得将其路由到旧版配置、会话清理或 GitHub 更新。未来商店版本需要先完成原生包身份与获批发行身份的匹配，核验 LocalState 实际位置、所有权及重解析点，再在 Electron ready 前配置独立数据路径。仅有包类型标志或字符串路径不能证明身份与隔离。

自 2.2 起，独立安装版从 GitHub 和腾讯源读取同一套签名元数据。可信目标匹配平台、系统版本、架构和渠道，下载后按签名元数据核对长度和 SHA-256。正式包使用受批准的内嵌根，隔离候选使用合成信任配置。用户也可通过官方发行页面手动下载。
