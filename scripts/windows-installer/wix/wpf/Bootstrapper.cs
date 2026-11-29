using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Automation.Peers;
using System.Windows.Controls;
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
            forAllUsers = (RadioButton)window.FindName("ForAllUsers");
            progress = (ProgressBar)window.FindName("Progress");
            ((Button)window.FindName("ProjectLicense")).Click += delegate { ViewNotice("GNU AGPL v3", "License"); };
            ((Button)window.FindName("ThirdParty")).Click += delegate { ViewNotice("Third-party notices", "Notices"); };
            ((Button)window.FindName("Browse")).Click += delegate { ChooseLocation(); };
            ((RadioButton)window.FindName("ForMe")).Checked += delegate { ResetLocation(); };
            forAllUsers.Checked += delegate { ResetLocation(); };
            if (command.Scope == BundleScope.PerMachine) forAllUsers.IsChecked = true;
            ResetLocation();

            AddButton("Cancel", RequestCancel);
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

        private void ViewNotice(string title, string resource)
        {
            string text;
            using (var reader = new StreamReader(Resource(resource))) text = reader.ReadToEnd();
            var document = new TextBox { Text = text, IsReadOnly = true, TextWrapping = TextWrapping.Wrap,
                VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Padding = new Thickness(12),
                Background = window.Background, Foreground = window.Foreground, Margin = new Thickness(0, 0, 0, 12) };
            var content = new DockPanel { Margin = new Thickness(20) };
            var close = new Button { Content = "Close", IsCancel = true, MinWidth = 88, MinHeight = 32,
                HorizontalAlignment = HorizontalAlignment.Right };
            DockPanel.SetDock(close, Dock.Bottom);
            content.Children.Add(close);
            content.Children.Add(document);
            new Window { Owner = window, Title = title, Width = window.ActualWidth, Height = window.ActualHeight,
                WindowStartupLocation = WindowStartupLocation.CenterOwner, Background = window.Background,
                Foreground = window.Foreground, FontFamily = window.FontFamily, FontSize = 14, Content = content }.ShowDialog();
        }

        private void AddButton(string label, Action invoke, bool primary = false)
        {
            var button = new Button { Content = label, IsDefault = primary, Margin = new Thickness(8, 0, 0, 0) };
            if (primary) button.Style = (Style)window.FindResource("PrimaryAction");
            button.Click += delegate { invoke(); };
            actions.Children.Add(button);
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
                Description = "Choose a parent folder for the Redactera installation.",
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
                    SetStatus("This folder can be changed by other accounts. Choose a folder with permissions for the selected installation scope.");
                    return false;
                case 4:
                    SetStatus("A Redactera folder already exists at this location. Choose a different parent folder.");
                    return false;
                default:
                    SetStatus("Choose an accessible folder on a local fixed drive.");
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
                    Finish(args.Status, "Setup could not check this computer.");
                    return;
                }
                if (cancelRequested)
                {
                    Finish(1602, "Setup was canceled.");
                    return;
                }
                if (multipleScopes && !registered && command.Action == LaunchAction.Install)
                {
                    Finish(1638, "Redactera is already installed in more than one scope.");
                    return;
                }
                if (!registered && command.Action == LaunchAction.Install)
                {
                    var version = Engine.GetVariableVersion("WixBundleVersion");
                    foreach (var earlier in relatedVersions)
                    {
                        if (Engine.CompareVersions(earlier, version) >= 0)
                        {
                            Finish(1638, "This version or a newer version is already installed. Use the existing maintenance entry.");
                            return;
                        }
                    }
                }
                var detectedScope = registered ? InstalledScope() : relatedScope;
                if (detectedScope != BundleScope.Default && command.Scope != BundleScope.Default && command.Scope != detectedScope)
                {
                    Finish(1638, "This installation already uses a different scope. Keep its scope when performing maintenance.");
                    return;
                }
                if (!registered && command.Action == LaunchAction.Install && Engine.GetVariableNumeric("LegacySquirrelRegistered") != 0)
                {
                    if (command.Display != Display.Full)
                    {
                        Finish(1638, "Open Setup interactively to migrate the earlier installation.");
                        return;
                    }
                    migration = new LegacyMigration(Engine.GetVariableString("LegacySquirrelName"), Engine.GetVariableString("LegacyAppProfile"));
                    legacyVersion = migration.CurrentVersion();
                    if (String.IsNullOrEmpty(legacyVersion) || Engine.CompareVersions(legacyVersion, Engine.GetVariableVersion("WixBundleVersion")) > 0)
                    {
                        Finish(1638, "Use an installer for this version of Redactera or later.");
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
                                ShowMigrationCompletion("Redactera is installed. Continue the pending migration when you are ready.");
                                return;
                            }
                        }
                        catch (IOException)
                        {
                            pending.Dispose();
                            Finish(1603, "Setup could not open the pending migration from this account.");
                            return;
                        }
                    }
                }
                stage = Stage.Ready;
                if (command.Display == Display.Full) ShowActions();
                else if (registered && command.Action == LaunchAction.Install) Finish(0, "Redactera is already installed.");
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
            switch (command.Action)
            {
                case LaunchAction.Help:
                    Finish(0, "Open Setup to install Redactera. Use /repair or /uninstall to maintain it.");
                    return;
                case LaunchAction.Layout:
                    ShowPage("Options", "Prepare offline files", "Setup will extract the files that are already in this installer.");
                    AddButton("Prepare", delegate { Begin(LaunchAction.Layout); }, true);
                    break;
                case LaunchAction.Uninstall:
                    ShowPage("Options", "Remove Redactera", "Your settings and credentials will be kept.");
                    AddButton("Uninstall", delegate { Begin(LaunchAction.Uninstall); });
                    break;
                case LaunchAction.Repair:
                    ShowPage("Options", "Repair Redactera", "Setup will restore missing or damaged application files.");
                    AddButton("Repair", delegate { Begin(LaunchAction.Repair); }, true);
                    break;
                default:
                    if (registered)
                    {
                        ShowPage("Options", "Maintain Redactera", "Repair or remove the installed copy.");
                        AddButton("Repair", delegate { Begin(LaunchAction.Repair); }, true);
                        AddButton("Uninstall", delegate { Begin(LaunchAction.Uninstall); });
                    }
                    else if (relatedScope != BundleScope.Default)
                    {
                        ShowPage("Review", "Update Redactera", "Setup will keep your current installation scope and folder.");
                        AddButton("Install", delegate { Begin(LaunchAction.Install); }, true);
                    }
                    else
                    {
                        steps.Visibility = Visibility.Visible;
                        ShowWelcome();
                        return;
                    }
                    break;
            }
            AddButton("Cancel", RequestCancel);
        }

        private void ShowPage(string step, string title, string message)
        {
            heading.Text = title;
            SetStatus(message);
            pageContent.ScrollToTop();
            licenseOptions.Visibility = Visibility.Collapsed;
            scopeOptions.Visibility = Visibility.Collapsed;
            locationOptions.Visibility = Visibility.Collapsed;
            progress.Visibility = Visibility.Collapsed;
            actions.IsEnabled = true;
            actions.Children.Clear();
            foreach (TextBlock item in steps.Children)
            {
                bool current = item.Text == step;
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
            ShowPage("Welcome", migration == null ? "Install Redactera" : "Move to the new version",
                migration == null ? "This installer includes everything Redactera needs and can run offline."
                : "Setup will keep the earlier installation until it has checked the new copy and you choose to remove the earlier one.");
            AddButton("Cancel", RequestCancel);
            AddButton("Continue", ShowLicense, true);
        }

        private void ShowLicense()
        {
            ShowPage("License", "License and notices", "Redactera is open-source software. The installer includes its license and third-party notices.");
            licenseOptions.Visibility = Visibility.Visible;
            AddButton("Back", ShowWelcome);
            AddButton("Cancel", RequestCancel);
            AddButton("Continue", ShowOptions, true);
        }

        private void ShowOptions()
        {
            ShowPage("Options", "Installation options", "Choose who can use Redactera and where it will be installed.");
            scopeOptions.Visibility = Visibility.Visible;
            locationOptions.Visibility = Visibility.Visible;
            AddButton("Back", ShowLicense);
            AddButton("Cancel", RequestCancel);
            AddButton("Continue", delegate
            {
                var scope = SelectedScope();
                if (!String.Equals(locationPath.Text, DefaultLocation(scope), StringComparison.OrdinalIgnoreCase) &&
                    !ApproveLocation(locationPath.Text, scope)) return;
                ShowReview();
            }, true);
        }

        private void ShowReview()
        {
            bool allUsers = SelectedScope() == BundleScope.PerMachine;
            bool needsRuntime = !Engine.EvaluateCondition(Engine.GetVariableString("VcReadyCondition"));
            var summary = (allUsers ? "Install for all users" : "Install just for me") + Environment.NewLine + locationPath.Text;
            if (needsRuntime)
                summary += Environment.NewLine + Environment.NewLine + "Windows may ask for administrator approval to install the shared Microsoft Visual C++ runtime.";
            else if (allUsers)
                summary += Environment.NewLine + Environment.NewLine + "Windows may ask for administrator approval to install Redactera for all users.";
            ShowPage("Review", "Ready to install", summary);
            AddButton("Back", ShowOptions);
            AddButton("Cancel", RequestCancel);
            AddButton("Install", delegate { Begin(LaunchAction.Install); }, true);
        }

        private async void Begin(LaunchAction action)
        {
            if (action != LaunchAction.Install && action != LaunchAction.Repair && action != LaunchAction.Uninstall && action != LaunchAction.Layout)
            {
                Finish(action == LaunchAction.Help ? 0 : 1639, "Choose a supported setup action.");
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
                var title = action == LaunchAction.Uninstall ? "Removing Redactera" :
                    action == LaunchAction.Repair ? "Repairing Redactera" :
                    action == LaunchAction.Layout ? "Preparing offline files" : "Installing Redactera";
                ShowPage("Install", title, "Preparing the requested change…");
                progress.Visibility = Visibility.Visible;
                progress.IsIndeterminate = true;
                AddButton("Cancel", RequestCancel);
            }
            try
            {
                if (location != null) Engine.SetVariableString("CustomInstallFolder", location, false);
                if (migration != null && action == LaunchAction.Install)
                {
                    SetStatus("Preparing recovery files for your earlier installation…");
                    var version = Engine.GetVariableVersion("WixBundleVersion");
                    var digest = Engine.GetVariableString("AppExeSha256");
                    var productCode = Engine.GetVariableString("AppProductCode");
                    await Task.Run(delegate { migration.Prepare(legacyVersion, scope, version, digest, productCode,
                        location ?? DefaultLocation(scope)); });
                }
                if (cancelRequested) Finish(1602, "Setup was canceled.");
                else Engine.Plan(action, scope);
            }
            catch (System.Runtime.InteropServices.COMException error)
            {
                Finish(error.ErrorCode, "Setup could not communicate with Windows Installer.");
            }
            catch (IOException error)
            {
                Engine.Log(LogLevel.Error, "Redactera migration preparation failed: " + error.GetType().Name + " 0x" + error.HResult.ToString("X8"));
                Finish(1603, "Setup could not prepare the earlier installation. Close Redactera and check that its recovery files are present.");
            }
            catch (UnauthorizedAccessException)
            {
                Finish(1603, "Setup could not access the recovery files as the current user.");
            }
            catch (Win32Exception error)
            {
                Engine.Log(LogLevel.Error, "Redactera migration preparation failed: Windows error " + error.NativeErrorCode);
                Finish(1603, "Windows could not check that the earlier installation is ready.");
            }
            catch (ArgumentException)
            {
                Finish(1603, "The earlier installation has an invalid location.");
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
                if (args.Status < 0) Finish(args.Status, "Setup could not prepare the requested change.");
                else if (cancelRequested) Finish(1602, "Setup was canceled.");
                else
                {
                    stage = Stage.Applying;
                    if (window != null) SetStatus("Applying the requested change…");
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
                SetStatus(!execute ? "Rolling back changes…" :
                    package == "VcRedistX64" ? "Installing the Microsoft Visual C++ runtime…" :
                    operation == LaunchAction.Uninstall ? "Removing Redactera…" :
                    operation == LaunchAction.Repair ? "Repairing Redactera…" : "Installing Redactera…");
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
            Dispatch(async delegate
            {
                if (args.Status < 0)
                {
                    int code = ExitCode(args.Status);
                    Finish(args.Status, code == 1602 || code == 1223 ? "Setup was canceled." : "Setup could not finish the requested change.");
                }
                else if (args.Restart != ApplyRestart.None)
                    Finish(args.Restart == ApplyRestart.RestartInitiated ? 1641 : 3010, "Restart Windows to finish setup.");
                else if (migration != null && operation == LaunchAction.Install)
                {
                    stage = Stage.Verifying;
                    SetStatus("Checking that the new copy can read your settings and credentials…");
                    actions.IsEnabled = false;
                    try
                    {
                        await Task.Run(delegate { migration.VerifyInstalled(); });
                        ShowMigrationCompletion("The new copy was installed and verified. Remove the earlier installation when you are ready.");
                    }
                    catch (Exception error)
                    {
                        Engine.Log(LogLevel.Error, "Redactera migration readback failed: " + error.GetType().Name);
                        Finish(1603, "The new copy could not verify your settings. You can still open the earlier copy.");
                    }
                }
                else Finish(args.Status, operation == LaunchAction.Uninstall ? "Redactera was removed." : "Setup completed.");
            });
        }

        private void ShowMigrationCompletion(string message)
        {
            stage = Stage.Ready;
            exitCode = 0;
            ShowPage("Finish", "The new version is installed", message);
            AddButton("Remove earlier version", delegate { CompleteMigration(false); });
            if (migration.CleanupStarted)
                AddButton("Restore earlier version", delegate { CompleteMigration(true); });
            AddButton("Close", window.Close);
        }

        private async void CompleteMigration(bool restore)
        {
            stage = Stage.Verifying;
            SetStatus(restore ? "Restoring the earlier installation…" : "Verifying the new copy and removing the earlier installation…");
            actions.IsEnabled = false;
            try
            {
                if (restore)
                {
                    await Task.Run(delegate { migration.RestoreEarlier(); });
                    ShowMigrationCompletion("The earlier installation has been restored. Both installations are available.");
                }
                else
                {
                    await Task.Run(delegate { migration.RetireEarlier(); });
                    Finish(0, "The migration is complete. Open Redactera from the Start menu.");
                }
            }
            catch (Exception error)
            {
                Engine.Log(LogLevel.Error, "Redactera migration finalization failed: " + error.GetType().Name);
                ShowMigrationCompletion("Setup could not finish this action. You can retry from this window.");
                exitCode = 1603;
            }
        }

        private void RequestCancel()
        {
            if (stage == Stage.Ready)
            {
                window.Close();
                return;
            }
            cancelRequested = true;
            SetStatus("Waiting for Windows Installer to cancel…");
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
                var title = code == 0 ? "Setup complete" : code == 3010 || code == 1641 ? "Restart required" :
                    code == 1602 || code == 1223 ? "Setup canceled" : "Setup needs attention";
                ShowPage("Finish", title, result < 0 && code != 1602 && code != 1223
                    ? message + " Error 0x" + result.ToString("X8") + "." : message);
                AddButton("Close", window.Close, true);
            }
        }

        private void Dispatch(Action action)
        {
            dispatcher.BeginInvoke(new Action(delegate
            {
                try { action(); }
                catch (System.Runtime.InteropServices.COMException error)
                {
                    Finish(error.ErrorCode, "Setup could not communicate with Windows Installer.");
                }
            }));
        }

        private static int ExitCode(int result)
        {
            return (result & unchecked((int)0xffff0000)) == unchecked((int)0x80070000) ? result & 0xffff : result;
        }
    }
}
