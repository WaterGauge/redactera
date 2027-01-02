# Windows 11 x64 WiX 安装器

常规构建使用 `npm run make`，在同一次构建中依次生成普通应用和离线 Setup。WiX 缓存位于 `.project-state/windows-installer/inputs/wix`。

## 维护

交互升级保留安装范围，默认使用原目录，可改选其他符合权限要求的位置。早期 Squirrel 版本先使用原安装账户通过 2.1.2 向导完成迁移，再安装新版。 [2.1.2 过渡版](https://github.com/WaterGauge/redactera/releases/tag/v2.1.2)

以下命令可用于静默安装、修复和卸载。卸载也可从 Windows 设置中启动。全机安装及其维护操作需要管理员授权。

```cmd
"Redactera-<version> Setup.exe" -quiet -norestart
"Redactera-<version> Setup.exe" -repair -quiet -norestart
"Redactera-<version> Setup.exe" -uninstall -quiet -norestart
```

返回 `0` 表示完成，`1602` 表示取消，`3010` 表示需重启。较新版本已安装时，旧 Setup 返回 `1638`。同一版本的安装命令可重复运行。需要日志时追加 `-log <日志路径>`。

交互新装默认勾选创建桌面快捷方式，交互升级按安装范围检查当前用户或公共桌面，默认继承原有页隐快捷方式状态。可主动勾选或取消。改选安装位置时，保留的页隐快捷方式指向新位置。其他同名入口保持原状。静默新装默认省略快捷方式，可用 `-quiet DesktopShortcut=1` 创建。

## 构建与诊断

成品位于 `out/make/wix/x64`，公开版本与本次普通应用包使用的 `package.json` 一致。内部 MSI 版本按 `alpha`、`beta`、`rc`、正式版依次排序。2.1.0 对应 MSI 版本 2.1.255。默认按当前用户安装，Windows Installer 按所选范围设置安装目录和开始菜单入口。

Windows 冻结后端从已获授权的 Visual Studio 工具链获取 [上游锁](../../release-upstream.json) 指定的三个原版 x64 VC++ DLL。构建核对归档实际 DLL 的摘要和随附声明。Setup 从含此运行库的普通应用包生成，只附带应用 MSI。

WiX 构建使用 .NET SDK 10.0.404，定制 WPF 向导使用目标系统的 .NET Framework 4.8。`WIX_DOTNET` 可指定原生 `dotnet.exe`，默认从 `PATH` 读取。Forge 验证实际应用包，WiX 生成并回提核对 `Redactera-<version> Setup.exe` 中唯一的应用 MSI。对应源码归集时计算最终 Setup 的 SHA-256。

WPF 自选位置使用本机现有 MSVC v143 14.44 和 Windows SDK 10.0.26100.0 构建的同一检查模块。向导选择本地固定磁盘的父文件夹，预览专用 `Redactera` 子目录。MSI 在写入文件前按实际安装范围复核目录，主要升级读取现有 MSI 登记的位置。
