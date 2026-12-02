# 页隐 Windows 安装向导原型

用 WiX 7 自带的向导在 Windows 11 x64 上安装合成标记。默认安装给当前用户，也可在「选项」里选择全机安装或指定目录。留空时由 MSI 按安装范围选择常规位置。

在现有 Windows 测试环境中，将项目锁定的微软 VC++ x64 安装包所在目录作为第二个绑定路径。以下命令从本目录运行，`VC_INPUT` 换成该目录。

```text
wix build -acceptEula wix7 -arch x64 -o RedacteraInstallerPoC.msi Package.wxs
wix build -acceptEula wix7 -arch x64 -ext WixToolset.BootstrapperApplications.wixext -ext WixToolset.Util.wixext -b . -b VC_INPUT -d MinimumVcVersion=14.44.35208.0 -o RedacteraInstallerPoC-Setup.exe Bundle.wxs
```

在断网沙盒通过向导安装，从登记入口卸载。用 Windows Installer 返回的安装上下文核对作用范围，并确认标记、实际卸载入口和卸载后的状态。隐藏子 MSI 的内部维护项不参与安装范围判定。
