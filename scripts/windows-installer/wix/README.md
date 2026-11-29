# Windows 11 x64 WiX 安装器

常规构建使用 `npm run make`。已有本次正常应用包时使用 `npm run make -- --from-package`。两条入口生成同一格式的离线 Setup，使用项目锁定的 WiX 与 VC++ 输入。缓存位于 `.project-state/windows-installer/inputs/wix`。可使用 `npm run check:windows-release` 复核共同应用及 Setup 回执。

## 维护

交互升级保留安装范围和目录。早期 Squirrel 版本需要打开向导，由原账户完成读回并确认何时移除旧版。

现有 WiX 安装可以用 Setup 的静默维护入口。卸载优先使用系统登记的入口，同样可以在登记命令后附加 `-quiet -norestart`。安装到全机及安装缺失的运行库仍按 Windows 权限要求取得管理员授权。

```cmd
"Redactera-<version> Setup.exe" -quiet -norestart
"Redactera-<version> Setup.exe" -repair -quiet -norestart
"Redactera-<version> Setup.exe" -uninstall -quiet -norestart
```

返回 `0` 表示完成，`1602` 表示取消，`3010` 表示需重启。较新版本已安装时，旧 Setup 返回 `1638`。同一版本的安装命令可重复运行。需要日志时追加 `-log <日志路径>`。

## 开发与诊断

在 Windows 11 x64 上先运行 `npm run package` 生成普通应用包，再构建开发安装器。

```cmd
npm run make:windows:wix -- <wix-toolchain> <vc_redist.x64.exe> [app-directory]
```

`app-directory` 默认为 `out/Redactera-win32-x64`。WiX 7.0.1 工具目录使用 `cli`、`ba`、`util` 子目录，分别存放 WiX CLI、BootstrapperApplications 扩展和 Util 扩展。`WIX_DOTNET` 可指定原生 `dotnet.exe`，默认使用 `PATH` 中的 `dotnet`。VC++ 参数使用已核准的微软 x64 可再发行包。

成品位于 `out/make/wix/x64`，公开版本来自冻结后端随普通应用包写入的 `app-build.json`。WixStdBA 入口使用 MSI 三段式版本。WPF 开发入口使用候选内部编码，按 `alpha`、`beta`、`rc`、正式版依次排序，保留公开版本显示。候选编码定版须经负责人确认。默认按当前用户安装，Windows Installer 按所选范围设置 `Redactera` 安装目录及开始菜单入口。

WixStdBA 开发包适用于独立测试环境内的全新安装。向导发现当前账户的旧版 Squirrel 登记时，会提示继续使用原安装。

WPF 开发入口在上述参数后附上普通应用包目录和官方 [WixToolset.BootstrapperApplicationApi 7.0.1](https://www.nuget.org/packages/WixToolset.BootstrapperApplicationApi/7.0.1) 的 `.nupkg` 路径。成品带 `WiX-wpf-dev` 标记，使用 Windows 11 的 .NET Framework 4.8。WPF 向导通过 Burn 的检测、计划和执行事件完成维护。测试旧版迁移时，向导在原账号核对已发布的 Squirrel 恢复文件，保留早期安装，直到已安装的新版能读回设置且用户确认清理。

用同一份正常应用包构建发行候选时，在工具目录参数前加 `--sealed`。

```cmd
npm run make:windows:wix -- --sealed <wix-toolchain> <vc_redist.x64.exe> out/Redactera-win32-x64 <wix-ba-api.nupkg>
```

该入口核对 Forge 生成的共同应用记录和锁定的 VC++ 输入，生成 `out/make/wix/x64/Redactera-<version> Setup.exe`。WiX 提取并核对离线容器中的 MSI 和运行库后，按 Setup 的 SHA-256 将构建回执写入 `.project-state/windows-installer/evidence`。内部 MSI 版本编码沿用待定版的方案。

WPF 自选位置使用本机现有 MSVC v143 14.44 和 Windows SDK 10.0.26100.0 构建的同一检查模块。向导选择本地固定磁盘的父文件夹，预览专用 `Redactera` 子目录。MSI 在写入文件前按实际安装范围复核目录，主要升级读取现有 MSI 登记的位置。

迁移读回入口由原登录账号运行已安装的 `Redactera.exe --installer-verify-profile=<revision>`。参数是迁移前 `settings.json` 的 SHA-256，无设置文件时传 `missing`。退出码 `0` 表示同一份设置和已保存的凭据可读取。退出码 `1` 表示读回失败或设置已变动。该调用只读取设置，直接返回退出码。
