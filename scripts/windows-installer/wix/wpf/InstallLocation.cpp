#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <aclapi.h>
#include <msiquery.h>
#include <sddl.h>
#include <string>
#include <vector>

namespace
{
    enum LocationResult : DWORD { Safe, InvalidPath, Inaccessible, UnsafePermissions, Occupied };

    const wchar_t TrustedInstallerSid[] = L"S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464";
    const DWORD ChangeVolumeRoot = WRITE_DAC | WRITE_OWNER | FILE_DELETE_CHILD;
    const DWORD ReplaceDirectory = ChangeVolumeRoot | DELETE | FILE_WRITE_ATTRIBUTES;
    const DWORD ModifyDirectory = ReplaceDirectory | FILE_ADD_FILE | FILE_ADD_SUBDIRECTORY | FILE_WRITE_EA;

    bool TrustedPrincipal(PSID sid, PSID user, PSID trustedInstaller)
    {
        return IsWellKnownSid(sid, WinLocalSystemSid) || IsWellKnownSid(sid, WinBuiltinAdministratorsSid) ||
            EqualSid(sid, trustedInstaller) || (user && EqualSid(sid, user));
    }

    bool ReadEffectiveUser(std::vector<BYTE>& storage)
    {
        HANDLE token;
        if (!OpenThreadToken(GetCurrentThread(), TOKEN_QUERY, TRUE, &token) &&
            (GetLastError() != ERROR_NO_TOKEN || !OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)))
            return false;
        DWORD size = 0;
        GetTokenInformation(token, TokenUser, nullptr, 0, &size);
        storage.resize(size);
        const bool read = size && GetTokenInformation(token, TokenUser, storage.data(), size, &size);
        CloseHandle(token);
        return read;
    }

    LocationResult CheckDirectory(const std::wstring& path, PSID user, PSID installer,
        DWORD prohibited, bool requireWritable)
    {
        HANDLE directory = CreateFileW(path.c_str(), READ_CONTROL | FILE_READ_ATTRIBUTES |
            (requireWritable ? FILE_ADD_SUBDIRECTORY : 0), FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            nullptr, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
        if (directory == INVALID_HANDLE_VALUE) return Inaccessible;

        BY_HANDLE_FILE_INFORMATION information{};
        const bool regular = GetFileInformationByHandle(directory, &information) &&
            (information.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) &&
            !(information.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT);
        PSID owner = nullptr;
        PACL dacl = nullptr;
        PSECURITY_DESCRIPTOR security = nullptr;
        const DWORD result = regular ? GetSecurityInfo(directory, SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION, &owner, nullptr, &dacl, nullptr, &security)
            : ERROR_INVALID_NAME;
        CloseHandle(directory);
        if (!regular) return InvalidPath;
        if (result != ERROR_SUCCESS) return Inaccessible;

        bool trusted = owner && dacl && TrustedPrincipal(owner, user, installer);
        const GENERIC_MAPPING directoryRights = { FILE_GENERIC_READ, FILE_GENERIC_WRITE, FILE_GENERIC_EXECUTE, FILE_ALL_ACCESS };
        for (DWORD i = 0; trusted && i < dacl->AceCount; ++i)
        {
            void* entry;
            if (!GetAce(dacl, i, &entry))
            {
                trusted = false;
                break;
            }
            const auto header = static_cast<const ACE_HEADER*>(entry);
            if (header->AceType != ACCESS_ALLOWED_ACE_TYPE &&
                header->AceType != ACCESS_ALLOWED_OBJECT_ACE_TYPE &&
                header->AceType != ACCESS_ALLOWED_CALLBACK_ACE_TYPE &&
                header->AceType != ACCESS_ALLOWED_CALLBACK_OBJECT_ACE_TYPE)
                continue;
            const auto allow = static_cast<const ACCESS_ALLOWED_ACE*>(entry);
            DWORD rights = allow->Mask;
            auto mapping = directoryRights;
            MapGenericMask(&rights, &mapping);
            // On an ancestor, an inherit-only ACE cannot change this directory.
            // On the selected parent, it can grant access to the new app files.
            if (!(rights & prohibited) || (prohibited != ModifyDirectory && (header->AceFlags & INHERIT_ONLY_ACE)))
                continue;
            if (header->AceType != ACCESS_ALLOWED_ACE_TYPE)
            {
                trusted = false;
                break;
            }
            auto sid = const_cast<DWORD*>(&allow->SidStart);
            // OWNER RIGHTS applies only to the owner already checked above.
            trusted = TrustedPrincipal(sid, user, installer) ||
                IsWellKnownSid(sid, WinCreatorOwnerRightsSid) ||
                ((header->AceFlags & INHERIT_ONLY_ACE) && IsWellKnownSid(sid, WinCreatorOwnerSid));
        }
        LocalFree(security);
        return trusted ? Safe : UnsafePermissions;
    }

    LocationResult ValidateLocation(PCWSTR value, BOOL machine, bool inherit = false)
    {
        if (!value) return InvalidPath;
        std::wstring path(value);
        if (path.size() < 12 || path.size() >= MAX_PATH || path[1] != L':' || path[2] != L'\\' ||
            !((path[0] >= L'A' && path[0] <= L'Z') || (path[0] >= L'a' && path[0] <= L'z')) ||
            path.find_first_of(L"/:*?\"<>|", 2) != std::wstring::npos ||
            GetDriveTypeW(path.substr(0, 3).c_str()) != DRIVE_FIXED)
            return InvalidPath;

        const auto leaf = path.rfind(L'\\');
        if (leaf <= 2 || CompareStringOrdinal(path.c_str() + leaf + 1, -1, L"Redactera", -1, TRUE) != CSTR_EQUAL)
            return InvalidPath;
        wchar_t canonical[MAX_PATH];
        const DWORD length = GetFullPathNameW(value, MAX_PATH, canonical, nullptr);
        if (!length || length >= MAX_PATH || CompareStringOrdinal(value, -1, canonical, -1, TRUE) != CSTR_EQUAL)
            return InvalidPath;

        std::vector<BYTE> userStorage;
        if (!machine && !ReadEffectiveUser(userStorage)) return Inaccessible;
        PSID user = machine ? nullptr : reinterpret_cast<const TOKEN_USER*>(userStorage.data())->User.Sid;
        PSID installer = nullptr;
        if (!ConvertStringSidToSidW(TrustedInstallerSid, &installer)) return Inaccessible;

        // A fixed volume root cannot be replaced like an ordinary directory.
        // Its ACL and direct children still need protection from other accounts.
        LocationResult result = CheckDirectory(path.substr(0, 3), user, installer, ChangeVolumeRoot, false);
        bool missingParent = false;
        for (size_t start = 3; result == Safe && start <= leaf;)
        {
            const auto end = path.find(L'\\', start);
            if (end == std::wstring::npos) break;
            if (end == start || path[end - 1] == L'.' || path[end - 1] == L' ')
            {
                result = InvalidPath;
                break;
            }
            const bool parent = end == leaf;
            const auto directory = path.substr(0, end);
            result = CheckDirectory(directory, user, installer, parent ? ModifyDirectory : ReplaceDirectory,
                parent && !machine);
            // The per-user Programs folder can be absent on a new profile.
            // Check the existing parent whose permissions the new folder will inherit.
            if (parent && !machine && !inherit && start > 3 && result == Inaccessible &&
                GetFileAttributesW(directory.c_str()) == INVALID_FILE_ATTRIBUTES && GetLastError() == ERROR_FILE_NOT_FOUND)
            {
                missingParent = true;
                result = CheckDirectory(path.substr(0, start - 1), user, installer, ModifyDirectory, true);
            }
            start = end + 1;
        }
        if (result == Safe)
        {
            const DWORD exists = GetFileAttributesW(path.c_str());
            if (exists != INVALID_FILE_ATTRIBUTES)
                result = inherit ? CheckDirectory(path, user, installer, ModifyDirectory, !machine) : Occupied;
            else
            {
                const auto error = GetLastError();
                if (inherit || error != (missingParent ? ERROR_PATH_NOT_FOUND : ERROR_FILE_NOT_FOUND))
                    result = Inaccessible;
            }
        }
        LocalFree(installer);
        return result;
    }

    UINT ValidateMsiLocation(MSIHANDLE install, bool machine)
    {
        wchar_t path[MAX_PATH];
        DWORD length = MAX_PATH;
        if (MsiGetPropertyW(install, L"CustomActionData", path, &length) != ERROR_SUCCESS) return ERROR_INSTALL_FAILURE;
        if (length && path[length - 1] == L'\\') path[length - 1] = L'\0';
        if (ValidateLocation(path, machine) == Safe) return ERROR_SUCCESS;
        const auto message = MsiCreateRecord(0);
        if (message)
        {
            MsiRecordSetStringW(message, 0, L"The selected Redactera location is unavailable or its permissions are unsafe.");
            MsiProcessMessage(install, INSTALLMESSAGE_ERROR, message);
            MsiCloseHandle(message);
        }
        return ERROR_INSTALL_FAILURE;
    }

    std::wstring Property(MSIHANDLE install, PCWSTR name)
    {
        wchar_t value[MAX_PATH];
        DWORD length = MAX_PATH;
        return MsiGetPropertyW(install, name, value, &length) == ERROR_SUCCESS ? value : L"";
    }
}

extern "C" __declspec(dllexport) DWORD WINAPI CheckInstallLocation(PCWSTR path, BOOL machine)
{
    return ValidateLocation(path, machine);
}

extern "C" DWORD WINAPI CheckInstalledLocation(PCWSTR path, BOOL machine)
{
    return ValidateLocation(path, machine, true);
}

extern "C" __declspec(dllexport) UINT WINAPI CheckUserLocation(MSIHANDLE install)
{
    return ValidateMsiLocation(install, false);
}

extern "C" __declspec(dllexport) UINT WINAPI CheckMachineLocation(MSIHANDLE install)
{
    return ValidateMsiLocation(install, true);
}

namespace
{
    bool FindUpgradeFolder(BOOL machine, PWSTR directory, PCWSTR expected)
    {
        const auto context = machine ? MSIINSTALLCONTEXT_MACHINE : MSIINSTALLCONTEXT_USERUNMANAGED;
        wchar_t product[39];
        bool found = false;
        for (DWORD index = 0; MsiEnumRelatedProductsW(L"{AAC070DA-A1B7-4FF0-B4B6-8E295DDD9E25}", 0, index, product) == ERROR_SUCCESS; ++index)
        {
            if (expected && CompareStringOrdinal(expected, -1, product, -1, TRUE) != CSTR_EQUAL) continue;
            wchar_t location[MAX_PATH];
            DWORD length = MAX_PATH;
            if (MsiGetProductInfoExW(product, nullptr, context, INSTALLPROPERTY_INSTALLLOCATION, location, &length) != ERROR_SUCCESS)
                continue;
            if (length && location[length - 1] == L'\\') location[length - 1] = L'\0';
            if (found || ValidateLocation(location, machine, true) != Safe) return false;
            wcscpy_s(directory, MAX_PATH, location);
            found = true;
        }
        return found;
    }
}

extern "C" __declspec(dllexport) BOOL WINAPI ReadUpgradeFolder(BOOL machine, PWSTR directory)
{
    return FindUpgradeFolder(machine, directory, nullptr);
}

extern "C" __declspec(dllexport) UINT WINAPI InheritUpgradeLocation(MSIHANDLE install)
{
    const auto previous = Property(install, L"WIX_UPGRADE_DETECTED");
    const auto allUsers = Property(install, L"ALLUSERS");
    const bool machine = allUsers == L"1" || (allUsers == L"2" && Property(install, L"MSIINSTALLPERUSER") != L"1");
    wchar_t directory[MAX_PATH];
    if (previous.size() != 38 || !FindUpgradeFolder(machine, directory, previous.c_str())) return ERROR_INSTALL_FAILURE;
    if (MsiSetPropertyW(install, L"PreviousFolder", directory) != ERROR_SUCCESS) return ERROR_INSTALL_FAILURE;

    auto selected = Property(install, L"INSTALLFOLDER");
    if (!selected.empty() && selected.back() == L'\\') selected.pop_back();
    if (!selected.empty() && CompareStringOrdinal(selected.c_str(), -1, directory, -1, TRUE) != CSTR_EQUAL)
        return MsiSetPropertyW(install, L"ChangingFolder", L"1");
    return MsiSetPropertyW(install, L"INSTALLFOLDER", directory);
}
