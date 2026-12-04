# Windows 11 x64 WiX 安装器

常规构建使用 `npm run make`。已有本次正常应用包时使用 `npm run make -- --from-package`。两条入口生成同一格式的离线 Setup，使用项目锁定的 WiX 与 VC++ 输入。缓存位于 `.project-state/windows-installer/inputs/wix`。可使用 `npm run check:windows-release` 复核共同应用及 Setup 回执。

## 维护

交互升级保留安装范围和目录。早期 Squirrel 版本需要打开向导，由原账户完成读回并确认何时移除旧版。

以下命令可用于静默安装、修复和卸载。卸载也可从 Windows 设置中启动。全机安装及其维护操作需要管理员授权。

```cmd
"Redactera-<version> Setup.exe" -quiet -norestart
"Redactera-<version> Setup.exe" -repair -quiet -norestart
"Redactera-<version> Setup.exe" -uninstall -quiet -norestart
```

返回 `0` 表示完成，`1602` 表示取消，`3010` 表示需重启。较新版本已安装时，旧 Setup 返回 `1638`。同一版本的安装命令可重复运行。需要日志时追加 `-log <日志路径>`。

静默新装默认省略桌面快捷方式。可用 `-quiet DesktopShortcut=1` 创建，按安装范围选择当前用户或公共桌面。升级沿用现有入口。

## 构建与诊断

成品位于 `out/make/wix/x64`，公开版本来自普通应用包中的 `app-build.json`。内部 MSI 版本按 `alpha`、`beta`、`rc`、正式版依次排序。2.1.0 对应 MSI 版本 2.1.255。默认按当前用户安装，Windows Installer 按所选范围设置安装目录和开始菜单入口。

Windows 冻结后端从已获授权的 Visual Studio 工具链获取 [上游锁](../../release-upstream.json) 指定的三个原版 x64 VC++ DLL。构建核对归档实际 DLL 的摘要和随附声明。Setup 从含此运行库的普通应用包生成，只附带应用 MSI。

构建使用 .NET Framework 4.8。`WIX_DOTNET` 可指定原生 `dotnet.exe`，默认从 `PATH` 读取。构建核对 Forge 生成的应用回执，生成 `Redactera-<version> Setup.exe`。WiX 回提并核对其中的 MSI 后，按 Setup 的 SHA-256 将构建回执写入 `.project-state/windows-installer/evidence`。

WPF 自选位置使用本机现有 MSVC v143 14.44 和 Windows SDK 10.0.26100.0 构建的同一检查模块。向导选择本地固定磁盘的父文件夹，预览专用 `Redactera` 子目录。MSI 在写入文件前按实际安装范围复核目录，主要升级读取现有 MSI 登记的位置。

迁移读回入口由原登录账号运行已安装的 `Redactera.exe --installer-verify-profile=<revision>`。参数是迁移前 `settings.json` 的 SHA-256，无设置文件时传 `missing`。退出码 `0` 表示同一份设置和已保存的凭据可读取。退出码 `1` 表示读回失败或设置已变动。该调用只读取设置，直接返回退出码。
