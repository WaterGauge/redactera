using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Automation.Peers;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Markup;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using Microsoft.Win32;
using WixToolset.BootstrapperApplicationApi;

namespace Redactera.Setup
{
    internal sealed class Bootstrapper : BootstrapperApplication
    {
        private enum Stage { Detecting, Ready, Planning, Applying, Verifying, Finished }

        private IBootstrapperCommand command;
        private Dispatcher dispatcher;
        private Window window;
        private TextBlock heading;
        private TextBlock status;
        private ScrollViewer pageContent;
        private WrapPanel actions;
        private StackPanel steps;
        private StackPanel licenseOptions;
        private StackPanel scopeOptions;
        private StackPanel locationOptions;
        private TextBox locationPath;
        private CheckBox desktopShortcut;
        private Button language;
        private bool chinese = CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "zh";
        private Action refreshPage;
        private BitmapSource elevationShield;
        private RadioButton forAllUsers;
        private ProgressBar progress;
        private IntPtr windowHandle;
        private Stage stage;
        private volatile bool cancelRequested;
        private bool registered;
        private BundleScope relatedScope;
        private bool multipleScopes;
        private readonly List<string> relatedVersions = new List<string>();
        private readonly HashSet<string> plannedRelatedBundles = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        private LaunchAction operation;
        private int exitCode = 1602;
        private LegacyMigration migration;
        private string legacyVersion;

        private IEngine Engine { get { return engine; } }

        private static void Main()
        {
            ManagedBootstrapperApplication.Run(new Bootstrapper());
        }

        protected override void OnCreate(CreateEventArgs args)
        {
            base.OnCreate(args);
            command = args.Command;
        }

        protected override void Run()
        {
            dispatcher = Dispatcher.CurrentDispatcher;
            var interactive = command.Display == Display.Full || command.Display == Display.Passive;
            // Burn requires a live owner window for Apply, including quiet mode.
            using (var hiddenOwner = interactive ? null : new HwndSource(new HwndSourceParameters("Redactera Setup")))
            {
                if (interactive) ShowWindow();
                else windowHandle = hiddenOwner.Handle;
                Dispatch(delegate { Engine.Detect(windowHandle); });
                Dispatcher.Run();
                if (migration != null) migration.Dispose();
                Engine.Quit(ExitCode(exitCode));
            }
        }

        private void ShowWindow()
        {
            using (var markup = Resource("Wizard")) window = (Window)XamlReader.Load(markup);
            ApplyTheme();
            window.SourceInitialized += FollowSystemTitleBar;
            using (var image = Resource("Brand"))
                window.Icon = BitmapFrame.Create(image, BitmapCreateOptions.None, BitmapCacheOption.OnLoad);
            ((Image)window.FindName("BrandIcon")).Source = window.Icon;
            ((TextBlock)window.FindName("ReleaseVersion")).Text = Engine.GetVariableVersion("WixBundleVersion");
            heading = (TextBlock)window.FindName("Heading");
            status = (TextBlock)window.FindName("Status");
            pageContent = (ScrollViewer)window.FindName("PageContent");
            actions = (WrapPanel)window.FindName("Actions");
            steps = (StackPanel)window.FindName("Steps");
            licenseOptions = (StackPanel)window.FindName("LicenseOptions");
            scopeOptions = (StackPanel)window.FindName("ScopeOptions");
            locationOptions = (StackPanel)window.FindName("LocationOptions");
            locationPath = (TextBox)window.FindName("LocationPath");
            desktopShortcut = (CheckBox)window.FindName("DesktopShortcut");
            language = (Button)window.FindName("Language");
            forAllUsers = (RadioButton)window.FindName("ForAllUsers");
            progress = (ProgressBar)window.FindName("Progress");
            ((Button)window.FindName("ProjectLicense")).Click += delegate { ViewNotice("GNU AGPL v3", "License"); };
            ((Button)window.FindName("Terms")).Click += delegate { ViewLegalDocument(L("使用条款", "Terms of Use"), L("Terms.zh-CN", "Terms.en")); };
            ((Button)window.FindName("Privacy")).Click += delegate { ViewLegalDocument(L("隐私说明", "Privacy Notice"), L("Privacy.zh-CN", "Privacy.en")); };
            ((Button)window.FindName("ThirdParty")).Click += delegate { ViewNotice(L("第三方组件许可", "Third-party licenses"), "Notices", true); };
            ((Button)window.FindName("Browse")).Click += delegate { ChooseLocation(); };
            ((RadioButton)window.FindName("ForMe")).Checked += delegate { ResetLocation(); };
            forAllUsers.Checked += delegate { ResetLocation(); };
            if (command.Scope == BundleScope.PerMachine) forAllUsers.IsChecked = true;
            ResetLocation();

            language.Click += delegate
            {
                chinese = !chinese;
                LocalizeWindow();
                if (refreshPage != null) refreshPage();
                language.Focus();
            };
            LocalizeWindow();
            var workArea = SystemParameters.WorkArea;
            window.MinWidth = Math.Min(window.MinWidth, workArea.Width);
            window.MinHeight = Math.Min(window.MinHeight, workArea.Height);
            window.Width = Math.Min(window.Width, workArea.Width);
            window.Height = Math.Min(window.Height, workArea.Height);
            window.PreviewKeyDown += delegate(object sender, KeyEventArgs args)
            {
                if (args.Key != Key.Escape || stage == Stage.Verifying) return;
                if (stage == Stage.Finished) window.Close();
                else RequestCancel();
                args.Handled = true;
            };
            window.Closing += delegate(object sender, CancelEventArgs args)
            {
                if (stage == Stage.Detecting || stage == Stage.Planning || stage == Stage.Applying || stage == Stage.Verifying)
                {
                    args.Cancel = true;
                    if (stage != Stage.Verifying) RequestCancel();
                }
            };
            window.Closed += delegate { dispatcher.BeginInvokeShutdown(DispatcherPriority.Normal); };
            window.Show();
            windowHandle = new WindowInteropHelper(window).Handle;
        }

        private static Stream Resource(string name)
        {
            return typeof(Bootstrapper).Assembly.GetManifestResourceStream("Redactera." + name);
        }

        private string L(string zh, string en) { return chinese ? zh : en; }

        private void LocalizeWindow()
        {
            window.Language = XmlLanguage.GetLanguage(L("zh-CN", "en"));
            window.Title = L("页隐安装向导", "Redactera Setup");
            ((TextBlock)window.FindName("BrandName")).Text = L("页隐", "Redactera");
            language.Content = L("English", "简体中文");
            AutomationProperties.SetName(language, L("切换为英文", "Switch to Simplified Chinese"));
            var stepLabels = new[] { L("欢迎", "Welcome"), L("许可与隐私", "License"), L("选项", "Options"),
                L("确认", "Review"), L("安装", "Install"), L("完成", "Finish") };
            for (int index = 0; index < stepLabels.Length; index++) ((TextBlock)steps.Children[index]).Text = stepLabels[index];
            ((Button)window.FindName("Terms")).Content = L("使用条款", "Terms of Use");
            ((Button)window.FindName("Privacy")).Content = L("隐私说明", "Privacy Notice");
            ((Button)window.FindName("ThirdParty")).Content = L("第三方组件许可", "Third-party licenses");
            ((RadioButton)window.FindName("ForMe")).Content = L("仅为我安装", "Install just for me");
            forAllUsers.Content = L("为所有用户安装", "Install for all users");
            var location = L("安装目录", "Install folder");
            ((TextBlock)window.FindName("LocationLabel")).Text = location;
            AutomationProperties.SetName(locationPath, location);
            ((Button)window.FindName("Browse")).Content = L("选择文件夹…", "Choose folder…");
            desktopShortcut.Content = L("创建桌面快捷方式", "Create a desktop shortcut");
            AutomationProperties.SetName(progress, L("安装进度", "Setup progress"));
            if (stage == Stage.Detecting)
            {
                heading.Text = L("正在检查此电脑", "Checking this computer");
                actions.Children.Clear();
                AddButton(L("取消", "Cancel"), RequestCancel);
            }
        }

        private void ApplyTheme()
        {
            bool dark;
            using (var theme = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"))
                dark = theme != null && Equals(theme.GetValue("AppsUseLightTheme"), 0);
            var highContrast = SystemParameters.HighContrast;
            var converter = new BrushConverter();
            Action<string, string, string, Brush> color = (name, light, night, contrast) =>
                window.Resources[name] = highContrast ? contrast : converter.ConvertFromString(dark ? night : light);
            color("Canvas", "#FFFFFF", "#1A212E", SystemColors.WindowBrush);
            color("Pane", "#F1F5FB", "#121A28", SystemColors.WindowBrush);
            color("Ink", "#172032", "#EEF4FF", SystemColors.WindowTextBrush);
            color("SecondaryInk", "#465771", "#B9C7DD", SystemColors.WindowTextBrush);
            color("Line", "#D0D9E7", "#556680", SystemColors.WindowTextBrush);
            color("ButtonSurface", "#F9FBFF", "#243149", SystemColors.ControlBrush);
            color("Accent", "#2456A6", "#86B5FF", SystemColors.HighlightBrush);
            color("OnAccent", "#FFFFFF", "#101827", SystemColors.HighlightTextBrush);
        }

        [DllImport("dwmapi.dll", ExactSpelling = true)]
        private static extern int DwmSetWindowAttribute(IntPtr handle, int attribute, ref int value, int size);

        private static void FollowSystemTitleBar(object sender, EventArgs args)
        {
            const int useImmersiveDarkMode = 20;
            int followTheme = SystemParameters.HighContrast ? 0 : 1;
            DwmSetWindowAttribute(new WindowInteropHelper((Window)sender).Handle, useImmersiveDarkMode, ref followTheme, sizeof(int));
        }

        private void ViewLegalDocument(string title, string resource)
        {
            FlowDocument document;
            using (var markup = Resource(resource)) document = (FlowDocument)XamlReader.Load(markup);
            document.FontFamily = window.FontFamily;
            document.Foreground = window.Foreground;
            var reader = new FlowDocumentScrollViewer { Document = document, IsSelectionEnabled = true,
                IsToolBarVisible = false, VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
            ViewDocument(title, new Border { BorderBrush = (Brush)window.FindResource("Line"),
                BorderThickness = new Thickness(1), Child = reader }, false);
        }

        private void ViewNotice(string title, string resource, bool thirdParty = false)
        {
            string text;
            using (var reader = new StreamReader(Resource(resource))) text = reader.ReadToEnd();
            if (thirdParty)
                text = L("完整许可可保存为 ZIP 文件，在安装前解压阅读。\n\n",
                    "Save the complete licenses as a ZIP file to read them before installing.\n\n") + text;
            var document = new TextBox { Text = text, IsReadOnly = true, TextWrapping = TextWrapping.Wrap,
                VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Padding = new Thickness(12),
                Background = window.Background, Foreground = window.Foreground };
            ViewDocument(title, document, thirdParty);
        }

        private void ViewDocument(string title, FrameworkElement document, bool thirdParty)
        {
            document.Margin = new Thickness(0, 0, 0, 12);
            var content = new DockPanel { Margin = new Thickness(20) };
            var footer = new WrapPanel { HorizontalAlignment = HorizontalAlignment.Right };
            var close = new Button { Content = L("关闭", "Close"), IsCancel = true, Style = (Style)window.FindResource(typeof(Button)) };
            if (thirdParty)
            {
                var save = new Button { Content = L("保存完整许可…", "Save complete licenses…"),
                    Style = close.Style, Margin = new Thickness(0, 0, 8, 0) };
                save.Click += delegate { SaveLicenseArchive(Window.GetWindow(save)); };
                footer.Children.Add(save);
            }
            footer.Children.Add(close);
            DockPanel.SetDock(footer, Dock.Bottom);
            content.Children.Add(footer);
            content.Children.Add(document);
            var noticeWindow = new Window { Owner = window, Title = title, Width = window.ActualWidth, Height = window.ActualHeight,
                WindowStartupLocation = WindowStartupLocation.CenterOwner, Background = window.Background,
                Foreground = window.Foreground, FontFamily = window.FontFamily, Language = window.Language,
                FontSize = 14, Resources = new ResourceDictionary { MergedDictionaries = { window.Resources } }, Content = content };
            noticeWindow.SourceInitialized += FollowSystemTitleBar;
            noticeWindow.ShowDialog();
        }

        private void SaveLicenseArchive(Window owner)
        {
            var dialog = new SaveFileDialog { FileName = "Redactera Third-party Licenses.zip", Filter = "ZIP (*.zip)|*.zip" };
            if (dialog.ShowDialog(owner) != true) return;
            try
            {
                using (var source = Resource("NoticeArchive"))
                using (var destination = File.Create(dialog.FileName)) source.CopyTo(destination);
            }
            catch (IOException) { ShowLicenseSaveError(owner); }
            catch (UnauthorizedAccessException) { ShowLicenseSaveError(owner); }
        }

        private void ShowLicenseSaveError(Window owner)
        {
            MessageBox.Show(owner, L("无法保存许可文件。请选择其他位置。", "Could not save the licenses. Choose a different folder."),
                owner.Title, MessageBoxButton.OK, MessageBoxImage.Warning);
        }

        private Button AddButton(string label, Action invoke, bool primary = false, bool elevate = false)
        {
            var button = new Button { Content = label, IsDefault = primary, Margin = new Thickness(8, 0, 0, 0) };
            if (primary) button.Style = (Style)window.FindResource("PrimaryAction");
            if (elevate)
            {
                if (elevationShield == null) elevationShield = StockShield();
                if (elevationShield != null)
                {
                    var content = new StackPanel { Orientation = Orientation.Horizontal };
                    content.Children.Add(new Image { Source = elevationShield, Width = 16, Height = 16, Margin = new Thickness(0, 0, 6, 0) });
                    content.Children.Add(new TextBlock { Text = label });
                    button.Content = content;
                }
                AutomationProperties.SetName(button, label);
                AutomationProperties.SetHelpText(button, L("需要管理员授权", "Requires administrator approval"));
            }
            button.Click += delegate { invoke(); };
            actions.Children.Add(button);
            return button;
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct StockIconInfo
        {
            public uint Size;
            public IntPtr Icon;
            public int SystemImageIndex;
            public int IconIndex;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string Path;
        }

        [DllImport("shell32.dll", ExactSpelling = true)]
        private static extern int SHGetStockIconInfo(int icon, uint flags, ref StockIconInfo info);

        [DllImport("user32.dll", ExactSpelling = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool DestroyIcon(IntPtr icon);

        private static BitmapSource StockShield()
        {
            const int siidShield = 77;
            const uint shgsiSmallIcon = 0x101;
            var info = new StockIconInfo { Size = (uint)Marshal.SizeOf(typeof(StockIconInfo)) };
            if (SHGetStockIconInfo(siidShield, shgsiSmallIcon, ref info) != 0) return null;
            try
            {
                var image = Imaging.CreateBitmapSourceFromHIcon(info.Icon, Int32Rect.Empty, BitmapSizeOptions.FromEmptyOptions());
                image.Freeze();
                return image;
            }
            finally { DestroyIcon(info.Icon); }
        }

        private BundleScope SelectedScope()
        {
            return forAllUsers.IsChecked == true ? BundleScope.PerMachine : BundleScope.PerUser;
        }

        private void ResetLocation()
        {
            locationPath.Text = DefaultLocation(SelectedScope());
        }

        private void ChooseLocation()
        {
            using (var picker = new System.Windows.Forms.FolderBrowserDialog
            {
                Description = L("选择安装目录的上一级文件夹。", "Choose a parent folder for the Redactera installation."),
                SelectedPath = Path.GetDirectoryName(DefaultLocation(SelectedScope())),
                ShowNewFolderButton = false
            })
            {
                if (picker.ShowDialog() != System.Windows.Forms.DialogResult.OK) return;
                var selected = Path.Combine(picker.SelectedPath, "Redactera");
                locationPath.Text = selected;
            }
        }

        private bool ApproveLocation(string path, BundleScope scope)
        {
            var result = CheckInstallLocation(path, scope == BundleScope.PerMachine);
            if (result != 0) Engine.Log(LogLevel.Standard, "Redactera rejected the selected install location: " + result);
            switch (result)
            {
                case 0: return true;
                case 3:
                    SetStatus(L("其他账户可以修改这个文件夹。请选择权限与安装范围相符的文件夹。",
                        "Other accounts can change this folder. Choose a folder with permissions that match the installation scope."));
                    return false;
                case 4:
                    SetStatus(L("此处已有 Redactera 文件夹。请选择其他位置。",
                        "A Redactera folder already exists here. Choose a different location."));
                    return false;
                default:
                    SetStatus(L("请选择本机固定磁盘上可访问的文件夹。", "Choose an accessible folder on a local fixed drive."));
                    return false;
            }
        }

        internal static string DefaultLocation(BundleScope scope)
        {
            return scope == BundleScope.PerMachine
                ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Redactera")
                : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Redactera");
        }

        [DllImport("Redactera.InstallLocation.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
        private static extern uint CheckInstallLocation(string path, [MarshalAs(UnmanagedType.Bool)] bool machine);

        protected override void OnDetectBegin(DetectBeginEventArgs args)
        {
            registered = args.RegistrationType != RegistrationType.None;
            if (cancelRequested) args.Cancel = true;
        }

        protected override void OnDetectRelatedBundle(DetectRelatedBundleEventArgs args)
        {
            if (args.RelationType == RelationType.Upgrade)
            {
                var detectedScope = args.PerMachine ? BundleScope.PerMachine : BundleScope.PerUser;
                multipleScopes |= relatedScope != BundleScope.Default && relatedScope != detectedScope;
                relatedScope = detectedScope;
                relatedVersions.Add(args.Version);
            }
        }

        protected override void OnDetectComplete(DetectCompleteEventArgs args)
        {
            Dispatch(delegate
            {
                if (args.Status < 0)
                {
                    Finish(args.Status, L("无法检查此电脑。", "Setup could not check this computer."));
                    return;
                }
                if (cancelRequested)
                {
                    Finish(1602, L("安装已取消。", "Setup was canceled."));
                    return;
                }
                if (multipleScopes && !registered && command.Action == LaunchAction.Install)
                {
                    Finish(1638, L("此电脑上有多份页隐。请先在 Windows 设置中确认现有安装。",
                        "Several copies of Redactera are installed. Check the installed apps in Windows Settings."));
                    return;
                }
                if (!registered && command.Action == LaunchAction.Install)
                {
                    var version = Engine.GetVariableVersion("WixBundleVersion");
                    foreach (var earlier in relatedVersions)
                    {
                        if (Engine.CompareVersions(earlier, version) >= 0)
                        {
                            Finish(1638, L("已安装此版本或更新版本。请从 Windows 设置维护现有安装。",
                                "This version or a newer version is installed. Use Windows Settings to maintain it."));
                            return;
                        }
                    }
                }
                var detectedScope = registered ? InstalledScope() : relatedScope;
                if (detectedScope != BundleScope.Default && command.Scope != BundleScope.Default && command.Scope != detectedScope)
                {
                    Finish(1638, L("请使用原安装方式进行升级。", "Keep the original installation scope when updating."));
                    return;
                }
                if (!registered && command.Action == LaunchAction.Install && Engine.GetVariableNumeric("LegacySquirrelRegistered") != 0)
                {
                    if (command.Display != Display.Full)
                    {
                        Finish(1638, L("请打开安装向导以迁移旧版本。", "Open the setup wizard to migrate the earlier version."));
                        return;
                    }
                    migration = new LegacyMigration(Engine.GetVariableString("LegacySquirrelName"), Engine.GetVariableString("LegacyAppProfile"));
                    legacyVersion = migration.CurrentVersion();
                    if (String.IsNullOrEmpty(legacyVersion) || Engine.CompareVersions(legacyVersion, Engine.GetVariableVersion("WixBundleVersion")) > 0)
                    {
                        Finish(1638, L("请使用当前版本或更新版本的安装程序。", "Use an installer for this version of Redactera or later."));
                        return;
                    }
                }
                if (registered && command.Display == Display.Full &&
                    (command.Action == LaunchAction.Install || command.Action == LaunchAction.Modify))
                {
                    if (detectedScope != BundleScope.Default)
                    {
                        var pending = new LegacyMigration(Engine.GetVariableString("LegacySquirrelName"),
                            Engine.GetVariableString("LegacyAppProfile"));
                        try
                        {
                            if (pending.Resume(detectedScope,
                                Engine.GetVariableVersion("WixBundleVersion"), Engine.GetVariableString("AppExeSha256"),
                                Engine.GetVariableString("AppProductCode")))
                            {
                                migration = pending;
                                VerifyMigration();
                                return;
                            }
                        }
                        catch (IOException)
                        {
                            pending.Dispose();
                            Finish(1603, L("无法继续迁移。请使用原安装账户重试。", "Could not continue the migration. Retry from the original account."));
                            return;
                        }
                    }
                }
                stage = Stage.Ready;
                if (command.Display == Display.Full) ShowActions();
                else if (registered && command.Action == LaunchAction.Install) Finish(0, L("页隐已经安装。", "Redactera is already installed."));
                else Begin(command.Action);
            });
        }

        private BundleScope InstalledScope()
        {
            var detected = Engine.GetVariableNumeric("WixBundleDetectedScope");
            if (detected == 1) return BundleScope.PerMachine;
            if (detected == 2) return BundleScope.PerUser;
            return BundleScope.Default;
        }

        private void ShowActions()
        {
            refreshPage = ShowActions;
            bool machine = registered && InstalledScope() == BundleScope.PerMachine;
            bool repairRuntime = (registered || command.Action == LaunchAction.Repair) && NeedsRuntime();
            switch (command.Action)
            {
                case LaunchAction.Help:
                    Finish(0, L("打开向导以安装页隐。使用 /repair 修复，或使用 /uninstall 卸载。",
                        "Open Setup to install Redactera. Use /repair to repair or /uninstall to remove it."));
                    return;
                case LaunchAction.Layout:
                    ShowPage("Options", L("提取离线文件", "Extract offline files"), "");
                    AddButton(L("提取", "Extract"), delegate { Begin(LaunchAction.Layout); }, true);
                    break;
                case LaunchAction.Uninstall:
                    ShowPage("Options", L("卸载页隐", "Uninstall Redactera"), L("将保留您的设置和凭据。", "Your settings and credentials will be kept."));
                    AddButton(L("卸载", "Uninstall"), delegate { Begin(LaunchAction.Uninstall); }, elevate: machine);
                    break;
                case LaunchAction.Repair:
                    ShowPage("Options", L("修复页隐", "Repair Redactera"), repairRuntime ? RuntimeNotice() : "");
                    AddButton(L("修复", "Repair"), delegate { Begin(LaunchAction.Repair); }, true, machine || repairRuntime);
                    break;
                default:
                    if (registered)
                    {
                        ShowPage("Options", L("维护页隐", "Maintain Redactera"), L("卸载会保留您的设置和凭据。", "Uninstalling keeps your settings and credentials."));
                        AddButton(L("修复", "Repair"), delegate { Begin(LaunchAction.Repair); }, true, machine || repairRuntime);
                        AddButton(L("卸载", "Uninstall"), delegate { Begin(LaunchAction.Uninstall); }, elevate: machine);
                    }
                    else
                    {
                        steps.Visibility = Visibility.Visible;
                        ShowWelcome();
                        return;
                    }
                    break;
            }
            AddButton(L("取消", "Cancel"), RequestCancel);
        }

        private void ShowPage(string step, string title, string message)
        {
            heading.Text = title;
            language.IsEnabled = stage == Stage.Ready;
            SetStatus(message);
            pageContent.ScrollToTop();
            licenseOptions.Visibility = Visibility.Collapsed;
            scopeOptions.Visibility = Visibility.Collapsed;
            locationOptions.Visibility = Visibility.Collapsed;
            desktopShortcut.Visibility = Visibility.Collapsed;
            progress.Visibility = Visibility.Collapsed;
            actions.IsEnabled = true;
            actions.Children.Clear();
            foreach (TextBlock item in steps.Children)
            {
                bool current = Equals(item.Tag, step);
                item.FontWeight = current ? FontWeights.SemiBold : FontWeights.Normal;
                item.SetResourceReference(TextBlock.ForegroundProperty, current ? "Ink" : "SecondaryInk");
            }
            Keyboard.Focus(heading);
        }

        private void SetStatus(string message)
        {
            if (status.Text == message) return;
            status.Text = message;
            if (AutomationPeer.ListenerExists(AutomationEvents.LiveRegionChanged))
                UIElementAutomationPeer.CreatePeerForElement(status).RaiseAutomationEvent(AutomationEvents.LiveRegionChanged);
        }

        private void ShowWelcome()
        {
            refreshPage = ShowWelcome;
            bool upgrading = migration != null || relatedScope != BundleScope.Default;
            ShowPage("Welcome", upgrading ? L("升级页隐", "Update Redactera") : L("安装页隐", "Install Redactera"),
                upgrading ? L("本向导将引导您升级页隐。", "This wizard will guide you through updating Redactera.")
                    : L("本向导将引导您完成页隐的安装。", "This wizard will guide you through installing Redactera."));
            AddButton(L("取消", "Cancel"), RequestCancel);
            AddButton(L("继续", "Continue"), ShowLicense, true);
        }

        private void ShowLicense()
        {
            refreshPage = ShowLicense;
            ShowPage("License", L("许可与隐私", "License and privacy"), L("请参阅以下许可及法律文件，尤其是使用条款第三条和第六条。",
                "Please read these licenses and legal documents, especially sections 3 and 6 of the Terms of Use."));
            licenseOptions.Visibility = Visibility.Visible;
            AddButton(L("上一步", "Back"), ShowWelcome);
            AddButton(L("取消", "Cancel"), RequestCancel);
            AddButton(L("继续", "Continue"), ShowOptions, true);
        }

        private void ShowOptions()
        {
            refreshPage = ShowOptions;
            bool keepLocation = relatedScope != BundleScope.Default;
            ShowPage("Options", L("安装选项", "Installation options"), keepLocation ? KeepLocationNotice() : "");
            if (!keepLocation) scopeOptions.Visibility = locationOptions.Visibility = Visibility.Visible;
            if (MayCreateDesktopShortcut()) desktopShortcut.Visibility = Visibility.Visible;
            AddButton(L("上一步", "Back"), ShowLicense);
            AddButton(L("取消", "Cancel"), RequestCancel);
            AddButton(L("继续", "Continue"), delegate
            {
                var scope = SelectedScope();
                if (!keepLocation && !ApproveLocation(locationPath.Text, scope)) return;
                ShowReview();
            }, true);
        }

        private string KeepLocationNotice() { return L("保留现有安装位置。", "Setup will keep the current install folder."); }
        private bool MayCreateDesktopShortcut() { return !registered && relatedScope == BundleScope.Default && migration == null; }
        private bool NeedsRuntime() { return Engine.GetVariableNumeric("AppLocalVcRuntime") == 0 &&
            !Engine.EvaluateCondition(Engine.GetVariableString("VcReadyCondition")); }
        private string RuntimeNotice() { return L("需要安装 Microsoft Visual C++ 运行库。", "The Microsoft Visual C++ runtime needs to be installed."); }

        private void ShowReview()
        {
            refreshPage = ShowReview;
            bool keepLocation = relatedScope != BundleScope.Default;
            bool allUsers = (keepLocation ? relatedScope : SelectedScope()) == BundleScope.PerMachine;
            bool needsRuntime = NeedsRuntime();
            var summary = (allUsers ? L("为所有用户安装", "Install for all users") : L("仅为我安装", "Install just for me"))
                + Environment.NewLine + (keepLocation ? KeepLocationNotice() : locationPath.Text);
            if (MayCreateDesktopShortcut() && desktopShortcut.IsChecked == true)
                summary += Environment.NewLine + L("创建桌面快捷方式", "Create a desktop shortcut");
            if (needsRuntime) summary += Environment.NewLine + Environment.NewLine + RuntimeNotice();
            ShowPage("Review", L("确认安装", "Ready to install"), summary);
            AddButton(L("上一步", "Back"), ShowOptions);
            AddButton(L("取消", "Cancel"), RequestCancel);
            AddButton(L("安装", "Install"), delegate { Begin(LaunchAction.Install); }, true, allUsers || needsRuntime);
        }

        private async void Begin(LaunchAction action)
        {
            if (action != LaunchAction.Install && action != LaunchAction.Repair && action != LaunchAction.Uninstall && action != LaunchAction.Layout)
            {
                Finish(action == LaunchAction.Help ? 0 : 1639, L("请选择支持的安装操作。", "Choose a supported setup action."));
                return;
            }
            var scope = BundleScope.Default;
            if (action == LaunchAction.Install && !registered)
            {
                scope = relatedScope;
                if (scope == BundleScope.Default)
                    scope = command.Display == Display.Full
                        ? SelectedScope()
                        : command.Scope;
            }
            string location = null;
            if (command.Display == Display.Full && action == LaunchAction.Install && !registered && relatedScope == BundleScope.Default &&
                !String.Equals(locationPath.Text, DefaultLocation(scope), StringComparison.OrdinalIgnoreCase))
            {
                location = locationPath.Text;
            }
            stage = Stage.Planning;
            operation = action;
            if (window != null)
            {
                ShowPage("Install", OperationTitle(), L("正在准备安装……", "Preparing setup…"));
                progress.Visibility = Visibility.Visible;
                progress.IsIndeterminate = true;
                AddButton(L("取消", "Cancel"), RequestCancel);
            }
            try
            {
                if (location != null) Engine.SetVariableString("CustomInstallFolder", location, false);
                if (action == LaunchAction.Install && MayCreateDesktopShortcut())
                {
                    string requested = "0";
                    if (command.Display == Display.Full) requested = desktopShortcut.IsChecked == true ? "1" : "0";
                    else
                    {
                        foreach (var variable in command.ParseCommandLine().Variables)
                            if (variable.Key == "DesktopShortcut") requested = variable.Value;
                    }
                    if (requested != "0" && requested != "1")
                    {
                        Finish(1639, L("DesktopShortcut 只能设为 0 或 1。", "DesktopShortcut must be 0 or 1."));
                        return;
                    }
                    Engine.SetVariableNumeric("DesktopShortcut", requested == "1" ? 1 : 0);
                }
                if (migration != null && action == LaunchAction.Install)
                {
                    SetStatus(L("正在准备升级……", "Preparing the upgrade…"));
                    var version = Engine.GetVariableVersion("WixBundleVersion");
                    var digest = Engine.GetVariableString("AppExeSha256");
                    var productCode = Engine.GetVariableString("AppProductCode");
                    await Task.Run(delegate { migration.Prepare(legacyVersion, scope, version, digest, productCode,
                        location ?? DefaultLocation(scope)); });
                }
                if (cancelRequested) Finish(1602, L("安装已取消。", "Setup was canceled."));
                else Engine.Plan(action, scope);
            }
            catch (System.Runtime.InteropServices.COMException error)
            {
                Finish(error.ErrorCode, L("无法连接 Windows Installer。", "Setup could not communicate with Windows Installer."));
            }
            catch (IOException error)
            {
                Engine.Log(LogLevel.Error, "Redactera migration preparation failed: " + error.GetType().Name + " 0x" + error.HResult.ToString("X8"));
                Finish(1603, L("无法准备升级。请退出旧版页隐，确认旧版仍可运行后重试。",
                    "Could not prepare the upgrade. Verify the earlier version opens, then close it and retry."));
            }
            catch (UnauthorizedAccessException)
            {
                Finish(1603, L("无法访问恢复文件。请使用原安装账户重试。", "Could not access the recovery files. Retry from the original account."));
            }
            catch (Win32Exception error)
            {
                Engine.Log(LogLevel.Error, "Redactera migration preparation failed: Windows error " + error.NativeErrorCode);
                Finish(1603, L("Windows 无法检查旧版安装。请退出旧版页隐后重试。", "Windows could not check the earlier installation. Close it and retry."));
            }
            catch (ArgumentException)
            {
                Finish(1603, L("旧版安装位置无效。请检查原安装目录。", "The earlier installation location is invalid. Check the original folder."));
            }
        }

        private string OperationTitle()
        {
            switch (operation)
            {
                case LaunchAction.Uninstall: return L("卸载页隐", "Uninstall Redactera");
                case LaunchAction.Repair: return L("修复页隐", "Repair Redactera");
                case LaunchAction.Layout: return L("提取离线文件", "Extract offline files");
                default: return L("安装页隐", "Install Redactera");
            }
        }

        private string OperationProgress()
        {
            switch (operation)
            {
                case LaunchAction.Uninstall: return L("正在卸载……", "Uninstalling…");
                case LaunchAction.Repair: return L("正在修复……", "Repairing…");
                case LaunchAction.Layout: return L("正在提取文件……", "Extracting files…");
                default: return L("正在安装……", "Installing…");
            }
        }

        protected override void OnPlanBegin(PlanBeginEventArgs args)
        {
            plannedRelatedBundles.Clear();
        }

        protected override void OnPlanRelatedBundle(PlanRelatedBundleEventArgs args)
        {
            // WiX 7 can find the same HKCU bundle in both registry views.
            if (!plannedRelatedBundles.Add(args.BundleId)) args.State = RequestState.None;
        }

        protected override void OnPlanComplete(PlanCompleteEventArgs args)
        {
            Dispatch(delegate
            {
                if (args.Status < 0) Finish(args.Status, L("安装准备失败。请重新运行安装程序。", "Could not prepare setup. Run the installer again."));
                else if (cancelRequested) Finish(1602, L("安装已取消。", "Setup was canceled."));
                else
                {
                    stage = Stage.Applying;
                    if (window != null) SetStatus(OperationProgress());
                    Engine.Apply(windowHandle);
                }
            });
        }

        protected override void OnExecutePackageBegin(ExecutePackageBeginEventArgs args)
        {
            if (cancelRequested) args.Cancel = true;
            var package = args.PackageId;
            var execute = args.ShouldExecute;
            Dispatch(delegate
            {
                if (window == null || cancelRequested) return;
                SetStatus(!execute ? L("正在撤销更改……", "Rolling back changes…") :
                    package == "VcRedistX64" ? L("正在安装 Microsoft Visual C++ 运行库……", "Installing the Microsoft Visual C++ runtime…")
                        : OperationProgress());
            });
        }

        protected override void OnProgress(ProgressEventArgs args)
        {
            if (cancelRequested) args.Cancel = true;
            var percent = args.OverallPercentage;
            Dispatch(delegate
            {
                if (progress == null) return;
                progress.IsIndeterminate = false;
                progress.Value = percent;
            });
        }

        protected override void OnApplyComplete(ApplyCompleteEventArgs args)
        {
            args.Action = BOOTSTRAPPER_APPLYCOMPLETE_ACTION.None;
            Dispatch(delegate
            {
                if (args.Status < 0)
                {
                    int code = ExitCode(args.Status);
                    Finish(args.Status, code == 1602 || code == 1223 ? L("操作已取消。", "The operation was canceled.")
                        : L("操作未完成。请重新运行安装程序。", "The operation did not finish. Run the installer again."));
                }
                else if (args.Restart != ApplyRestart.None)
                    Finish(args.Restart == ApplyRestart.RestartInitiated ? 1641 : 3010,
                        L("请重启 Windows 以完成操作。", "Restart Windows to finish setup."));
                else if (migration != null && operation == LaunchAction.Install)
                    VerifyMigration();
                else Finish(args.Status, operation == LaunchAction.Uninstall ? L("页隐已卸载。", "Redactera was uninstalled.")
                    : operation == LaunchAction.Repair ? L("修复完成。", "Repair complete.")
                    : operation == LaunchAction.Layout ? L("文件已提取。", "Files extracted.")
                    : L("安装完成。", "Installation complete."));
            });
        }

        private async void VerifyMigration(Func<string> successMessage = null)
        {
            stage = Stage.Verifying;
            ShowPage("Finish", L("正在验证安装", "Verifying the installation"),
                L("正在检查新版能否读取设置和凭据……", "Checking that the new version can read your settings and credentials…"));
            try
            {
                await Task.Run(delegate { migration.VerifyInstalled(); });
                ShowMigrationCompletion(successMessage ?? (() => L("新版已安装并可使用。是否移除旧版本？",
                    "The new version is ready to use. Remove the earlier version?")), true);
            }
            catch (Exception error)
            {
                Engine.Log(LogLevel.Error, "Redactera migration readback failed: " + error.GetType().Name);
                ShowMigrationCompletion(() => L("无法验证新版的设置和凭据。请检查设置后重试。",
                    "Setup could not verify your settings and credentials. Check your settings and try again."), false);
            }
        }

        private void ShowMigrationCompletion(Func<string> message, bool verified)
        {
            stage = Stage.Ready;
            exitCode = verified ? 0 : 1603;
            refreshPage = () => ShowMigrationCompletion(message, verified);
            ShowPage("Finish", verified ? L("升级成功", "Upgrade complete") : L("升级待完成", "Upgrade pending"), message());
            if (verified)
                AddButton(L("移除旧版本", "Remove earlier version"), delegate { CompleteMigration(false); });
            else
                AddButton(L("重新验证", "Verify again"), delegate { VerifyMigration(); });
            if (migration.CleanupStarted)
                AddButton(L("恢复旧版本", "Restore earlier version"), delegate { CompleteMigration(true); });
            AddButton(L("关闭", "Close"), window.Close);
        }

        private async void CompleteMigration(bool restore)
        {
            stage = Stage.Verifying;
            language.IsEnabled = false;
            SetStatus(restore ? L("正在恢复旧版本……", "Restoring the earlier version…")
                : L("正在验证新版并移除旧版本……", "Verifying the new version and removing the earlier one…"));
            actions.IsEnabled = false;
            try
            {
                if (restore)
                {
                    await Task.Run(delegate { migration.RestoreEarlier(ShowLegacyInstallerWaiting); });
                    VerifyMigration(() => L("旧版本已恢复，两个版本都可使用。", "The earlier version was restored. Both versions are available."));
                }
                else
                {
                    await Task.Run(delegate { migration.RetireEarlier(ShowLegacyInstallerWaiting); });
                    Finish(0, L("升级完成。可从开始菜单打开页隐。", "Upgrade complete. Open Redactera from the Start menu."));
                }
            }
            catch (Exception error)
            {
                Engine.Log(LogLevel.Error, "Redactera migration finalization failed: " + error.GetType().Name);
                ShowMigrationCompletion(() => L("操作未完成。请关闭旧版页隐，等待旧版安装程序结束后重试。",
                    "The operation did not finish. Close the earlier Redactera and let any earlier installer finish before trying again."), false);
            }
        }

        private void ShowLegacyInstallerWaiting()
        {
            Dispatch(delegate { SetStatus(L("旧版安装程序仍在运行，请等待它完成。", "The earlier installer is still running. Wait for it to finish.")); });
        }

        private void RequestCancel()
        {
            if (stage == Stage.Ready)
            {
                window.Close();
                return;
            }
            cancelRequested = true;
            SetStatus(L("正在取消……", "Canceling…"));
            actions.IsEnabled = false;
        }

        private void Finish(int result, string message)
        {
            stage = Stage.Finished;
            exitCode = result;
            if (result != 0 || command.Display != Display.Full) Engine.Log(LogLevel.Standard, message);
            if (window == null) dispatcher.BeginInvokeShutdown(DispatcherPriority.Normal);
            else if (command.Display != Display.Full) window.Close();
            else
            {
                var code = ExitCode(result);
                var title = code == 0 ? L("完成", "Complete") : code == 3010 || code == 1641 ? L("需要重启", "Restart required") :
                    code == 1602 || code == 1223 ? L("已取消", "Canceled") : L("操作未完成", "Setup could not finish");
                ShowPage("Finish", title, result < 0 && code != 1602 && code != 1223
                    ? message + L(" 错误代码 ", " Error ") + "0x" + result.ToString("X8") : message);
                AddButton(L("关闭", "Close"), window.Close, true);
            }
        }

        private void Dispatch(Action action)
        {
            dispatcher.BeginInvoke(new Action(delegate
            {
                try { action(); }
                catch (System.Runtime.InteropServices.COMException error)
                {
                    Finish(error.ErrorCode, L("无法连接 Windows Installer。", "Setup could not communicate with Windows Installer."));
                }
            }));
        }

        private static int ExitCode(int result)
        {
            return (result & unchecked((int)0xffff0000)) == unchecked((int)0x80070000) ? result & 0xffff : result;
        }
    }
}
