#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <msi.h>
#include <sddl.h>
#include <shellapi.h>
#include <shlobj.h>
#include <tlhelp32.h>

#include <algorithm>
#include <filesystem>
#include <memory>
#include <string>
#include <utility>

extern "C" DWORD WINAPI CheckInstalledLocation(PCWSTR path, BOOL machine);

namespace
{
    namespace fs = std::filesystem;
    using Handle = std::unique_ptr<void, decltype(&CloseHandle)>;

    Handle Own(HANDLE handle)
    {
        return Handle(handle == INVALID_HANDLE_VALUE ? nullptr : handle, CloseHandle);
    }

    constexpr PCWSTR UpgradeCode = L"{AAC070DA-A1B7-4FF0-B4B6-8E295DDD9E25}";
    constexpr PCWSTR Installer = L"Redactera-Update-Setup.exe";
    constexpr DWORD AnotherSession = ERROR_SHARING_VIOLATION;

    enum class Scope { Unknown, User, Machine };

    Scope InstalledScope(const fs::path& folder)
    {
        wchar_t product[39]{};
        for (DWORD index = 0; MsiEnumRelatedProductsW(UpgradeCode, 0, index, product) == ERROR_SUCCESS; ++index)
        {
            for (auto context : { MSIINSTALLCONTEXT_MACHINE, MSIINSTALLCONTEXT_USERUNMANAGED, MSIINSTALLCONTEXT_USERMANAGED })
            {
                wchar_t location[MAX_PATH]{};
                DWORD length = MAX_PATH;
                if (MsiGetProductInfoExW(product, nullptr, context, INSTALLPROPERTY_INSTALLLOCATION, location, &length) != ERROR_SUCCESS)
                    continue;
                if (length && location[length - 1] == L'\\') location[length - 1] = L'\0';
                if (CompareStringOrdinal(location, -1, folder.c_str(), -1, TRUE) == CSTR_EQUAL)
                    return context == MSIINSTALLCONTEXT_MACHINE ? Scope::Machine : Scope::User;
            }
        }
        return Scope::Unknown;
    }

    bool IsElevated()
    {
        HANDLE raw = nullptr;
        if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &raw)) return false;
        auto token = Own(raw);
        TOKEN_ELEVATION elevation{};
        DWORD size = 0;
        return GetTokenInformation(token.get(), TokenElevation, &elevation, sizeof(elevation), &size) && elevation.TokenIsElevated;
    }

    DWORD Elevate(const fs::path& executable, const std::wstring& arguments)
    {
        const auto directory = executable.parent_path();
        SHELLEXECUTEINFOW launch{sizeof(launch)};
        launch.fMask = SEE_MASK_NOCLOSEPROCESS;
        launch.lpVerb = L"runas";
        launch.lpFile = executable.c_str();
        launch.lpParameters = arguments.c_str();
        launch.lpDirectory = directory.c_str();
        launch.nShow = SW_SHOWNORMAL;
        if (!ShellExecuteExW(&launch)) return GetLastError();
        auto process = Own(launch.hProcess);
        DWORD status = ERROR_INSTALL_FAILURE;
        if (WaitForSingleObject(process.get(), INFINITE) == WAIT_OBJECT_0) GetExitCodeProcess(process.get(), &status);
        return status;
    }

    bool OtherInstance(const fs::path& executable, DWORD initiatingSession, bool otherSessionOnly)
    {
        auto snapshot = Own(CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0));
        PROCESSENTRY32W entry{sizeof(entry)};
        for (BOOL found = Process32FirstW(snapshot.get(), &entry); found; found = Process32NextW(snapshot.get(), &entry))
        {
            if (CompareStringOrdinal(entry.szExeFile, -1, L"Redactera.exe", -1, TRUE) != CSTR_EQUAL) continue;
            DWORD session = 0;
            if (otherSessionOnly && ProcessIdToSessionId(entry.th32ProcessID, &session) && session == initiatingSession)
                continue;
            auto process = Own(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, entry.th32ProcessID));
            wchar_t image[MAX_PATH]{};
            DWORD length = MAX_PATH;
            if (process && QueryFullProcessImageNameW(process.get(), 0, image, &length) &&
                CompareStringOrdinal(image, -1, executable.c_str(), -1, TRUE) == CSTR_EQUAL)
                return true;
        }
        return false;
    }

    fs::path KnownFolder(REFKNOWNFOLDERID folder)
    {
        PWSTR value = nullptr;
        if (FAILED(SHGetKnownFolderPath(folder, 0, nullptr, &value))) return {};
        std::unique_ptr<wchar_t, decltype(&CoTaskMemFree)> storage(value, CoTaskMemFree);
        return value;
    }

    struct Staging
    {
        fs::path directory;
        ~Staging()
        {
            if (!directory.empty())
            {
                std::error_code error;
                fs::remove_all(directory, error);
            }
        }
    };

    bool CreateStaging(const fs::path& directory, bool machine)
    {
        if (!machine) return CreateDirectoryW(directory.c_str(), nullptr);
        PSECURITY_DESCRIPTOR descriptor = nullptr;
        if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(L"O:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)",
            SDDL_REVISION_1, &descriptor, nullptr)) return false;
        SECURITY_ATTRIBUTES security{sizeof(security), descriptor, FALSE};
        const bool created = CreateDirectoryW(directory.c_str(), &security);
        LocalFree(descriptor);
        return created;
    }

    std::wstring Environment(const fs::path& stage, bool verifier)
    {
        // The elevated verifier starts with its own profile, temporary paths,
        // and system DLL search path rather than settings inherited from the caller.
        wchar_t windows[MAX_PATH]{};
        GetWindowsDirectoryW(windows, MAX_PATH);
        std::wstring environment;
        const auto appData = verifier ? stage : KnownFolder(FOLDERID_RoamingAppData);
        const auto localAppData = verifier ? stage : KnownFolder(FOLDERID_LocalAppData);
        const auto profile = verifier ? stage : KnownFolder(FOLDERID_Profile);
        for (const auto& pair : { std::pair{L"APPDATA", appData.native()}, std::pair{L"LOCALAPPDATA", localAppData.native()},
            std::pair{L"Path", (fs::path(windows) / L"System32").native()},
            std::pair{L"SystemDrive", fs::path(windows).root_name().native()}, std::pair{L"SystemRoot", std::wstring(windows)},
            std::pair{L"TEMP", stage.native()}, std::pair{L"TMP", stage.native()}, std::pair{L"USERPROFILE", profile.native()},
            std::pair{L"WINDIR", std::wstring(windows)} })
        {
            environment += pair.first + (L"=" + pair.second);
            environment.push_back(L'\0');
        }
        return environment;
    }

    DWORD Verify(const fs::path& executable, const fs::path& stage, PCWSTR version, HANDLE channel)
    {
        auto command = L"\"" + executable.native() + L"\" --user-data-dir=\"" + (stage / L"profile").native() +
            L"\" --redactera-verify-windows-update=" + version;
        SECURITY_ATTRIBUTES inheritable{sizeof(inheritable), nullptr, TRUE};
        auto output = Own(CreateFileW(L"NUL", GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, &inheritable,
            OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr));
        if (!output) return ERROR_OPEN_FAILED;
        STARTUPINFOW startup{sizeof(startup)};
        startup.dwFlags = STARTF_USESTDHANDLES;
        startup.hStdInput = channel;
        startup.hStdOutput = startup.hStdError = output.get();
        auto environment = Environment(stage, true);
        PROCESS_INFORMATION child{};
        if (!CreateProcessW(executable.c_str(), command.data(), nullptr, nullptr, TRUE, CREATE_UNICODE_ENVIRONMENT,
            environment.data(), stage.c_str(), &startup, &child)) return GetLastError();
        auto process = Own(child.hProcess);
        CloseHandle(child.hThread);
        if (WaitForSingleObject(process.get(), 90'000) != WAIT_OBJECT_0)
        {
            TerminateProcess(process.get(), ERROR_TIMEOUT);
            WaitForSingleObject(process.get(), INFINITE);
            return ERROR_TIMEOUT;
        }
        DWORD status = ERROR_INVALID_DATA;
        GetExitCodeProcess(process.get(), &status);
        return status == 0 ? ERROR_SUCCESS : ERROR_INVALID_DATA;
    }

    bool LaunchAndClean(const fs::path& stage, bool machine)
    {
        // The system command stays alive for Setup and cleans the staging copy.
        // The installed launcher and verifier release their files before MSI writes.
        wchar_t system[MAX_PATH]{};
        GetSystemDirectoryW(system, MAX_PATH);
        const auto cmd = fs::path(system) / L"cmd.exe";
        auto command = L"\"" + cmd.native() + L"\" /d /c start \"\" /wait .\\" + Installer +
            (machine ? L" -norestart -permachine" : L" -norestart -peruser") +
            L" & cd .. & rmdir /s /q " + stage.filename().native();
        STARTUPINFOW startup{sizeof(startup)};
        PROCESS_INFORMATION child{};
        auto environment = Environment(stage, false);
        if (!CreateProcessW(cmd.c_str(), command.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT,
            environment.data(), stage.c_str(), &startup, &child)) return false;
        CloseHandle(child.hThread);
        CloseHandle(child.hProcess);
        return true;
    }

    DWORD Run(int argc, wchar_t** argv)
    {
        if (argc != 4) return ERROR_INVALID_PARAMETER;
        const std::wstring nonce(argv[1]);
        const std::wstring version(argv[3]);
        wchar_t* end = nullptr;
        const DWORD appPid = wcstoul(argv[2], &end, 10);
        if (!appPid || *end || nonce.size() != 32 || nonce.find_first_not_of(L"0123456789abcdef") != std::wstring::npos ||
            version.empty() || version.find_first_not_of(L"0123456789.") != std::wstring::npos) return ERROR_INVALID_PARAMETER;
        wchar_t module[MAX_PATH]{};
        const DWORD moduleLength = GetModuleFileNameW(nullptr, module, MAX_PATH);
        if (!moduleLength || moduleLength == MAX_PATH) return ERROR_INVALID_NAME;
        const fs::path launcher(module);
        const auto appFolder = launcher.parent_path();
        const auto scope = InstalledScope(appFolder);
        if (scope == Scope::Unknown || CheckInstalledLocation(appFolder.c_str(), scope == Scope::Machine) != 0)
            return ERROR_NOT_SUPPORTED;
        const bool machine = scope == Scope::Machine;
        if (machine && !IsElevated()) return Elevate(launcher, nonce + L" " + std::to_wstring(appPid) + L" " + version);

        auto application = Own(OpenProcess(SYNCHRONIZE, FALSE, appPid));
        DWORD session = 0;
        if (!application || !ProcessIdToSessionId(appPid, &session)) return ERROR_INVALID_HANDLE;
        const auto app = appFolder / L"Redactera.exe";
        if (machine && OtherInstance(app, session, true)) return AnotherSession;

        SECURITY_ATTRIBUTES inheritable{sizeof(inheritable), nullptr, TRUE};
        const auto pipeName = L"\\\\.\\pipe\\Redactera.Update." + nonce;
        // The app owns the pipe. It can identify the elevated client but cannot impersonate it.
        auto channel = Own(CreateFileW(pipeName.c_str(), GENERIC_READ | GENERIC_WRITE, 0, &inheritable, OPEN_EXISTING,
            SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION, nullptr));
        ULONG owner = 0;
        if (!channel || !GetNamedPipeServerProcessId(channel.get(), &owner) || owner != appPid) return ERROR_INVALID_HANDLE;

        const auto base = KnownFolder(machine ? FOLDERID_ProgramFilesX64 : FOLDERID_LocalAppData);
        if (base.empty()) return ERROR_PATH_NOT_FOUND;
        auto directory = base / (L"Redactera-Update-" + nonce);
        if (!CreateStaging(directory, machine)) return ERROR_CANNOT_MAKE;
        Staging stage{std::move(directory)};
        const auto verified = Verify(app, stage.directory, argv[3], channel.get());
        if (verified != ERROR_SUCCESS) return verified;

        DWORD moved = 0;
        if (!WriteFile(channel.get(), "V", 1, &moved, nullptr) || moved != 1) return ERROR_BROKEN_PIPE;
        char commit = '\0';
        if (!ReadFile(channel.get(), &commit, 1, &moved, nullptr) || moved != 1 || commit != 'I') return ERROR_CANCELLED;
        channel.reset();
        if (WaitForSingleObject(application.get(), 30'000) != WAIT_OBJECT_0) return ERROR_TIMEOUT;
        if (OtherInstance(app, session, false))
        {
            MessageBoxW(nullptr, L"请退出正在运行的页隐，再重新安装更新。", L"页隐更新", MB_OK | MB_ICONINFORMATION);
            return AnotherSession;
        }
        if (!LaunchAndClean(stage.directory, machine))
        {
            MessageBoxW(nullptr, L"无法打开安装程序。请重新打开页隐，或从官方页面手动下载安装。", L"页隐更新", MB_OK | MB_ICONERROR);
            return ERROR_INSTALL_FAILURE;
        }
        stage.directory.clear();
        return ERROR_SUCCESS;
    }
}

int WINAPI wWinMain(HINSTANCE, HINSTANCE, PWSTR, int)
{
    int argc = 0;
    auto argv = CommandLineToArgvW(GetCommandLineW(), &argc);
    if (!argv) return ERROR_INVALID_PARAMETER;
    const DWORD result = Run(argc, argv);
    LocalFree(argv);
    return result;
}
