# Windows 11 x64 WiX 安装器

常规构建使用 `npm run make`。已有本次正常应用包时使用 `npm run make -- --from-package`。两条入口生成同一格式的离线 Setup，使用项目锁定的 WiX 与 VC++ 输入。缓存位于 `.project-state/windows-installer/inputs/wix`。可使用 `npm run check:windows-release` 复核共同应用及 Setup 回执。

## 维护

交互升级保留安装范围和目录。早期 Squirrel 版本需要打开向导，由原账户完成读回并确认何时移除旧版。

以下命令可用于静默安装、修复和卸载。卸载也可从 Windows 设置中启动。安装到全机或补装运行库时，Windows 会请求管理员授权。

```cmd
"Redactera-<version> Setup.exe" -quiet -norestart
"Redactera-<version> Setup.exe" -repair -quiet -norestart
"Redactera-<version> Setup.exe" -uninstall -quiet -norestart
```

返回 `0` 表示完成，`1602` 表示取消，`3010` 表示需重启。较新版本已安装时，旧 Setup 返回 `1638`。同一版本的安装命令可重复运行。需要日志时追加 `-log <日志路径>`。

静默新装默认省略桌面快捷方式。可用 `-quiet DesktopShortcut=1` 创建，按安装范围选择当前用户或公共桌面。升级沿用现有入口。

## 构建与诊断

成品位于 `out/make/wix/x64`，公开版本来自普通应用包中的 `app-build.json`。内部 MSI 版本按 `alpha`、`beta`、`rc`、正式版依次排序。2.1.0 对应 MSI 版本 2.1.255。默认按当前用户安装，Windows Installer 按所选范围设置安装目录和开始菜单入口。

设 `PDF_APP_LOCAL_VC=1` 后用同一入口构建本地 VC++ 候选。该候选需要在已获授权的 Visual Studio 工具链中提供 `scripts/release-upstream.json` 锁定的 x64 再分发 DLL。冻结后端核对归档内实际 DLL 摘要并收录适用声明。Setup 按后端清单生成 MSI 安装链。候选通过原生验证前，常规构建继续使用既有集中部署。

构建使用 Windows 11 的 .NET Framework 4.8。`WIX_DOTNET` 可指定原生 `dotnet.exe`，默认从 `PATH` 读取。构建核对 Forge 生成的应用回执，生成 `Redactera-<version> Setup.exe`。WiX 提取并核对离线容器中的 MSI 和 VC++ 运行库后，按 Setup 的 SHA-256 将构建回执写入 `.project-state/windows-installer/evidence`。

WPF 自选位置使用本机现有 MSVC v143 14.44 和 Windows SDK 10.0.26100.0 构建的同一检查模块。向导选择本地固定磁盘的父文件夹，预览专用 `Redactera` 子目录。MSI 在写入文件前按实际安装范围复核目录，主要升级读取现有 MSI 登记的位置。

迁移读回入口由原登录账号运行已安装的 `Redactera.exe --installer-verify-profile=<revision>`。参数是迁移前 `settings.json` 的 SHA-256，无设置文件时传 `missing`。退出码 `0` 表示同一份设置和已保存的凭据可读取。退出码 `1` 表示读回失败或设置已变动。该调用只读取设置，直接返回退出码。
