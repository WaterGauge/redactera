using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Web.Script.Serialization;
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;
using WixToolset.BootstrapperApplicationApi;

namespace Redactera.Setup
{
    internal sealed class LegacyMigration : IDisposable
    {
        public sealed class Release
        {
            public string SetupSha256 { get; set; }
            public string UpdaterSha256 { get; set; }
            public string PackageSha256 { get; set; }
        }

        private readonly string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        private readonly string settingsFile;
        private readonly string registryKey;
        private readonly string productFolder;
        private FileStream sessionLock;
        private Record record;
        private string recordPath;

        public sealed class Record
        {
            public string Id { get; set; }
            public string Status { get; set; }
            public string Owner { get; set; }
            public string LegacyVersion { get; set; }
            public string LegacyDirectoryId { get; set; }
            public string Scope { get; set; }
            public string BundleVersion { get; set; }
            public string AppExeSha256 { get; set; }
            public string SettingsRevision { get; set; }
            public string InstallFolder { get; set; }
            public string ProductCode { get; set; }
        }

        public LegacyMigration(string productFolder, string profileDirectory)
        {
            this.productFolder = productFolder;
            settingsFile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), profileDirectory, "settings.json");
            registryKey = @"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\" + productFolder;
        }

        public string CurrentVersion()
        {
            using (var key = Registry.CurrentUser.OpenSubKey(registryKey))
            {
                return key == null ? null : key.GetValue("DisplayVersion") as string;
            }
        }

        public void Prepare(string version, BundleScope scope, string bundleVersion, string appExeSha256,
            string productCode, string installFolder)
        {
            var release = OfficialRelease(version);
            var oldDirectory = RegisteredLegacyDirectory(version);
            var identity = DirectoryId(oldDirectory);
            var updater = Path.Combine(oldDirectory, "Update.exe");
            var packageName = PackageName(version);
            var packageDirectory = Path.Combine(oldDirectory, "packages");
            RequireOrdinary(packageDirectory, true);
            if (!OldApplicationExists(oldDirectory, version)) throw new IOException("The earlier installed application is missing.");
            RequireOldAppClosed(oldDirectory, updater, version);

            var migrations = OpenWorkspace();
            try
            {
                if (File.Exists(recordPath))
                {
                    record = ReadRecord();
                    if (record.Status != "done")
                    {
                        if (record.LegacyVersion != version || record.LegacyDirectoryId != identity ||
                            record.Status != "install-intent" && record.Status != "verify-intent")
                            throw new IOException("An earlier migration needs attention.");
                        VerifyRecovery(release);
                        record.Scope = scope.ToString();
                        record.BundleVersion = bundleVersion;
                        record.AppExeSha256 = appExeSha256;
                        record.InstallFolder = installFolder;
                        record.ProductCode = productCode;
                        record.SettingsRevision = SettingsRevision();
                        record.Status = "install-intent";
                        Save();
                        return;
                    }
                }
                var id = Guid.NewGuid().ToString("N");
                var recovery = Path.Combine(migrations, id);
                Directory.CreateDirectory(recovery);
                try
                {
                    CopyVerified(updater, Path.Combine(recovery, "Update.exe"), release.UpdaterSha256);
                    CopyVerified(Path.Combine(packageDirectory, packageName), Path.Combine(recovery, packageName), release.PackageSha256);
                    if (identity != DirectoryId(oldDirectory))
                        throw new IOException("The earlier installation changed while preparing recovery.");
                    record = new Record { Id = id, Status = "install-intent", Owner = Owner(),
                        LegacyVersion = version, LegacyDirectoryId = identity, Scope = scope.ToString(),
                        BundleVersion = bundleVersion, AppExeSha256 = appExeSha256, SettingsRevision = SettingsRevision(),
                        InstallFolder = installFolder, ProductCode = productCode };
                    Save();
                }
                catch
                {
                    Directory.Delete(recovery, true);
                    throw;
                }
            }
            catch
            {
                Dispose();
                throw;
            }
        }

        public bool Resume(BundleScope installedScope, string bundleVersion, string appExeSha256, string productCode)
        {
            if (!File.Exists(Path.Combine(localAppData, "Redactera", "InstallerMigration", "current.json"))) return false;
            OpenWorkspace();
            try
            {
                record = ReadRecord();
                if (record.Status == "done")
                {
                    Dispose();
                    return false;
                }
                if (record.BundleVersion != bundleVersion || record.AppExeSha256 != appExeSha256 ||
                    record.Scope != installedScope.ToString() || record.ProductCode != productCode)
                    throw new IOException("The pending migration belongs to a different installed setup.");
                return true;
            }
            catch
            {
                Dispose();
                throw;
            }
        }

        public bool CleanupStarted { get { return record.Status == "cleanup-intent"; } }

        public void VerifyInstalled()
        {
            var location = new StringBuilder(512);
            uint length = (uint)location.Capacity;
            uint context = record.Scope == BundleScope.PerMachine.ToString() ? 4u : 2u;
            int result = MsiGetProductInfoExW(record.ProductCode, null, context, "InstallLocation", location, ref length);
            if (result != 0 || !String.Equals(location.ToString().TrimEnd('\\'), record.InstallFolder, StringComparison.OrdinalIgnoreCase))
                throw new IOException("Windows Installer did not report the new copy in the selected directory.");
            var directory = record.InstallFolder;
            var executable = Path.Combine(directory, "Redactera.exe");
            RequireOrdinary(directory, true);
            if (Digest(executable) != record.AppExeSha256)
                throw new IOException("The installed copy differs from the selected setup package.");
            var firstVerification = record.Status != "verified" && !CleanupStarted;
            // Once the original profile has been verified, the user can keep
            // working and save preferences before coming back to remove Squirrel.
            var revision = firstVerification ? record.SettingsRevision : SettingsRevision();
            if (revision == "missing" && record.SettingsRevision != "missing")
                throw new IOException("The previously verified settings file is missing.");
            if (firstVerification)
            {
                record.Status = "verify-intent";
                Save();
            }
            using (var app = Process.Start(new ProcessStartInfo(executable, "--installer-verify-profile=" + revision)
            {
                UseShellExecute = false,
                WorkingDirectory = directory
            }))
            {
                if (!app.WaitForExit(30000))
                {
                    app.Kill();
                    app.WaitForExit();
                    throw new IOException("The new copy took too long to verify your settings.");
                }
                if (app.ExitCode != 0)
                    throw new IOException("The new copy could not verify the settings and credentials.");
            }
            if (firstVerification)
            {
                record.Status = "verified";
                Save();
            }
        }

        public void RetireEarlier(Action stillRunning)
        {
            VerifyInstalled();
            var release = OfficialRelease(record.LegacyVersion);
            VerifyRecovery(release);

            var oldDirectory = Path.Combine(localAppData, productFolder);
            var updater = Path.Combine(oldDirectory, "Update.exe");
            RequireOldAppClosed(oldDirectory, updater, record.LegacyVersion, RecoveryUpdater());
            if (CurrentVersion() != null || OldApplicationExists(oldDirectory, record.LegacyVersion))
            {
                if (CurrentVersion() != null) oldDirectory = RegisteredLegacyDirectory(record.LegacyVersion);
                else if (!CleanupStarted) throw new IOException("The earlier registration changed before cleanup.");
                if (DirectoryId(oldDirectory) != record.LegacyDirectoryId || Digest(updater) != release.UpdaterSha256)
                    throw new IOException("The earlier installation changed after preparing recovery.");
                RequireOwnedTree(oldDirectory);
                record.Status = "cleanup-intent";
                Save();
                RunUpdater(updater, "--uninstall", oldDirectory, stillRunning);
            }
            // Squirrel can leave its .dead marker and an empty version directory.
            if (CurrentVersion() != null || OldApplicationExists(oldDirectory, record.LegacyVersion))
                throw new IOException("The earlier installation still needs cleanup.");
            record.Status = "done";
            Save();
        }

        public void RestoreEarlier(Action stillRunning)
        {
            if (!CleanupStarted) throw new IOException("The earlier installation has not been touched.");
            var oldDirectory = Path.Combine(localAppData, productFolder);
            var updater = RecoveryUpdater();
            RequireOldAppClosed(oldDirectory, Path.Combine(oldDirectory, "Update.exe"), record.LegacyVersion, updater);
            var release = OfficialRelease(record.LegacyVersion);
            var recovery = VerifyRecovery(release);
            var packageName = PackageName(record.LegacyVersion);
            var package = Path.Combine(recovery, packageName);
            var releasesFile = Path.Combine(recovery, "RELEASES");
            string releaseEntry;
            using (var stream = File.OpenRead(package))
            using (var sha1 = SHA1.Create())
                releaseEntry = String.Format(System.Globalization.CultureInfo.InvariantCulture, "{0} {1} {2}",
                    BitConverter.ToString(sha1.ComputeHash(stream)).Replace("-", ""), packageName, stream.Length);
            if (File.Exists(releasesFile))
            {
                RequireOrdinary(releasesFile, false);
                if (File.ReadAllText(releasesFile).Trim() != releaseEntry)
                    throw new IOException("The earlier installation's recovery index has changed.");
            }
            else
            {
                using (var stream = new FileStream(releasesFile, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                using (var writer = new StreamWriter(stream, new UTF8Encoding(false)))
                    writer.WriteLine(releaseEntry);
            }
            if (Directory.Exists(oldDirectory))
            {
                if (DirectoryId(oldDirectory) != record.LegacyDirectoryId)
                    throw new IOException("The earlier path now contains a different installation.");
                RequireOwnedTree(oldDirectory);
            }
            var launcher = Path.GetDirectoryName(updater);
            Directory.CreateDirectory(launcher);
            RequireOrdinary(launcher, true);
            // Squirrel installs to the parent of the folder containing Update.exe.
            // Reuse this migration's path so a reopened Setup can detect a running launcher.
            var ready = File.Exists(updater);
            if (ready && Digest(updater) != release.UpdaterSha256)
                throw new IOException("The earlier installer's recovery launcher has changed.");
            var staging = updater + ".pending";
            try
            {
                if (!ready)
                {
                    File.Delete(staging);
                    CopyVerified(Path.Combine(recovery, "Update.exe"), staging, release.UpdaterSha256);
                    File.Move(staging, updater);
                    ready = true;
                }
                RunUpdater(updater, "--install=\"" + recovery + "\" --silent", recovery, stillRunning);
            }
            finally
            {
                // A Windows handle can briefly keep the launcher directory open after Update.exe exits.
                try
                {
                    if (ready) File.Delete(updater);
                    File.Delete(staging);
                    Directory.Delete(launcher);
                }
                catch (IOException) { }
            }
            var restoredDirectory = RegisteredLegacyDirectory(record.LegacyVersion);
            if (!OldApplicationExists(restoredDirectory, record.LegacyVersion))
                throw new IOException("The earlier installer did not restore the application.");
            record.LegacyDirectoryId = DirectoryId(restoredDirectory);
            record.Status = "verified";
            Save();
        }

        public void Dispose()
        {
            if (sessionLock != null)
            {
                sessionLock.Dispose();
                sessionLock = null;
            }
        }

        private string OpenWorkspace()
        {
            using (var identity = WindowsIdentity.GetCurrent())
                if (new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator))
                    throw new IOException("Start Setup from the original user's regular desktop.");
            var workspace = Path.Combine(localAppData, "Redactera");
            Directory.CreateDirectory(workspace);
            RequireOrdinary(workspace, true);
            var migrations = Path.Combine(workspace, "InstallerMigration");
            Directory.CreateDirectory(migrations);
            RequireOrdinary(migrations, true);
            sessionLock = new FileStream(Path.Combine(migrations, "migration.lock"), FileMode.OpenOrCreate,
                FileAccess.ReadWrite, FileShare.None);
            recordPath = Path.Combine(migrations, "current.json");
            return migrations;
        }

        private Record ReadRecord()
        {
            RequireOrdinary(recordPath, false);
            var existing = new JavaScriptSerializer().Deserialize<Record>(File.ReadAllText(recordPath));
            Guid id;
            if (existing == null || existing.Owner != Owner() || !Guid.TryParseExact(existing.Id, "N", out id) ||
                !System.Text.RegularExpressions.Regex.IsMatch(existing.SettingsRevision ?? "", @"\A(?:missing|[a-f0-9]{64})\z"))
                throw new IOException("The pending migration cannot be identified for this user.");
            return existing;
        }

        private string RegisteredLegacyDirectory(string version)
        {
            var directory = Path.Combine(localAppData, productFolder);
            using (var key = Registry.CurrentUser.OpenSubKey(registryKey))
            {
                var location = key == null ? null : key.GetValue("InstallLocation") as string;
                if (!String.Equals(version, key == null ? null : key.GetValue("DisplayVersion") as string, StringComparison.Ordinal) ||
                    String.IsNullOrEmpty(location) ||
                    !String.Equals(Path.GetFullPath(location).TrimEnd('\\'), directory, StringComparison.OrdinalIgnoreCase))
                    throw new IOException("The earlier installation no longer matches its registration.");
            }
            return directory;
        }

        private string VerifyRecovery(Release release)
        {
            var directory = Path.Combine(Path.GetDirectoryName(recordPath), record.Id);
            RequireOrdinary(directory, true);
            if (Digest(Path.Combine(directory, "Update.exe")) != release.UpdaterSha256 ||
                Digest(Path.Combine(directory, PackageName(record.LegacyVersion))) != release.PackageSha256)
                throw new IOException("The earlier installation's saved recovery files have changed.");
            return directory;
        }

        private string PackageName(string version) { return productFolder + "-" + version + "-full.nupkg"; }
        private string SettingsRevision() { return File.Exists(settingsFile) ? Digest(settingsFile) : "missing"; }
        private string RecoveryUpdater() { return Path.Combine(localAppData, "Redactera-Recovery-" + record.Id, "Update.exe"); }

        private static string Owner()
        {
            using (var identity = WindowsIdentity.GetCurrent()) return identity.User.Value;
        }

        private static void RunUpdater(string executable, string arguments, string directory, Action stillRunning)
        {
            using (var updater = Process.Start(new ProcessStartInfo(executable, arguments) {
                UseShellExecute = false, WorkingDirectory = directory
            }))
            {
                if (!updater.WaitForExit(120000))
                {
                    stillRunning();
                    updater.WaitForExit();
                }
                if (updater.ExitCode != 0)
                    throw new IOException("The earlier installer did not complete. Its recovery files are available.");
            }
        }

        private void Save()
        {
            // The journal authorizes no operation on its own. The new and old
            // installations are checked in the original account before use.
            var staging = recordPath + "." + Guid.NewGuid().ToString("N");
            try
            {
                using (var stream = new FileStream(staging, FileMode.CreateNew, FileAccess.Write,
                    FileShare.None, 4096, FileOptions.WriteThrough))
                {
                    var bytes = new UTF8Encoding(false).GetBytes(new JavaScriptSerializer().Serialize(record));
                    stream.Write(bytes, 0, bytes.Length);
                    stream.Flush(true);
                }
                if (File.Exists(recordPath)) File.Replace(staging, recordPath, null);
                else File.Move(staging, recordPath);
            }
            finally
            {
                if (File.Exists(staging)) File.Delete(staging);
            }
        }

        private static Release OfficialRelease(string version)
        {
            using (var source = Assembly.GetExecutingAssembly().GetManifestResourceStream("Redactera.LegacyReleases"))
            using (var reader = new StreamReader(source))
            {
                var known = new JavaScriptSerializer().Deserialize<Dictionary<string, Release>>(reader.ReadToEnd());
                Release release;
                if (!known.TryGetValue(version, out release))
                    throw new IOException("This setup has no verified offline recovery material for the earlier version.");
                return release;
            }
        }

        private static void CopyVerified(string from, string to, string expected)
        {
            RequireOrdinary(from, false);
            File.Copy(from, to);
            if (Digest(to) != expected) throw new IOException("The earlier installation's recovery files do not match a published copy.");
        }

        private static string Digest(string file)
        {
            RequireOrdinary(file, false);
            using (var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.Read))
            using (var hash = SHA256.Create())
            {
                return BitConverter.ToString(hash.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
            }
        }

        private static void RequireOrdinary(string path, bool directory)
        {
            var attrs = File.GetAttributes(path);
            if ((attrs & FileAttributes.ReparsePoint) != 0 || ((attrs & FileAttributes.Directory) != 0) != directory)
                throw new IOException("The installation or recovery path is not a regular local path.");
        }

        private static void RequireOwnedTree(string root)
        {
            // The legacy updater removes this tree recursively.
            var pending = new Stack<string>();
            pending.Push(root);
            while (pending.Count != 0)
            {
                foreach (var entry in Directory.EnumerateFileSystemEntries(pending.Pop()))
                {
                    var attrs = File.GetAttributes(entry);
                    if ((attrs & FileAttributes.ReparsePoint) != 0)
                        throw new IOException("The earlier installation contains a link to another location.");
                    if ((attrs & FileAttributes.Directory) != 0) pending.Push(entry);
                }
            }
        }

        private static void RequireOldAppClosed(string directory, string updater, string version, string recoveryUpdater = null)
        {
            var app = Path.Combine(directory, "app-" + version);
            if (Directory.Exists(app)) RequireOrdinary(app, true);
            var files = new List<string>();
            if (File.Exists(updater)) files.Add(updater);
            if (File.Exists(recoveryUpdater)) files.Add(recoveryUpdater);
            foreach (var name in new[] { "Redactera.exe", "PDF Desensitization.exe" })
            {
                var candidate = Path.Combine(app, name);
                if (File.Exists(candidate)) files.Add(candidate);
            }
            var backend = Path.Combine(app, "resources", "dist", "python_backend.exe");
            if (File.Exists(backend)) files.Add(backend);
            if (files.Count == 0) return;

            uint session;
            int error = RmStartSession(out session, 0, new StringBuilder(33));
            if (error != 0) throw new Win32Exception(error);
            try
            {
                error = RmRegisterResources(session, (uint)files.Count, files.ToArray(), 0, IntPtr.Zero, 0, null);
                if (error != 0) throw new Win32Exception(error);
                uint needed, count = 0, reasons = 0;
                error = RmGetList(session, out needed, ref count, IntPtr.Zero, ref reasons);
                if (error == 234 || needed != 0)
                    throw new IOException("Close the earlier Redactera and wait for any earlier installer to finish before continuing.");
                if (error != 0) throw new Win32Exception(error);
            }
            finally
            {
                RmEndSession(session);
            }
        }

        private static bool OldApplicationExists(string directory, string version)
        {
            var app = Path.Combine(directory, "app-" + version);
            return File.Exists(Path.Combine(app, "Redactera.exe")) ||
                File.Exists(Path.Combine(app, "PDF Desensitization.exe"));
        }

        private static string DirectoryId(string path)
        {
            // Open the directory itself so a junction cannot masquerade as the old root.
            using (var handle = CreateFile(path, 0x80, 7, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero))
            {
                FileInformation info;
                if (handle.IsInvalid || !GetFileInformationByHandle(handle, out info))
                    throw new Win32Exception(Marshal.GetLastWin32Error());
                if ((info.Attributes & (uint)FileAttributes.ReparsePoint) != 0 ||
                    (info.Attributes & (uint)FileAttributes.Directory) == 0)
                    throw new IOException("The earlier installation directory cannot be identified.");
                return String.Format("{0:X8}:{1:X8}{2:X8}", info.Volume, info.IndexHigh, info.IndexLow);
            }
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct FileInformation
        {
            public uint Attributes;
            public System.Runtime.InteropServices.ComTypes.FILETIME Creation, Access, Write;
            public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern SafeFileHandle CreateFile(string path, uint access, uint share, IntPtr security,
            uint disposition, uint flags, IntPtr template);

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool GetFileInformationByHandle(SafeFileHandle file, out FileInformation info);

        [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
        private static extern int RmStartSession(out uint session, int flags, StringBuilder key);

        [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
        private static extern int RmRegisterResources(uint session, uint fileCount, string[] files, uint appCount,
            IntPtr apps, uint serviceCount, string[] services);

        [DllImport("rstrtmgr.dll")]
        private static extern int RmGetList(uint session, out uint needed, ref uint count, IntPtr apps, ref uint reasons);

        [DllImport("rstrtmgr.dll")]
        private static extern int RmEndSession(uint session);

        [DllImport("msi.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
        private static extern int MsiGetProductInfoExW(string product, string userSid, uint context,
            string property, StringBuilder value, ref uint length);
    }
}
