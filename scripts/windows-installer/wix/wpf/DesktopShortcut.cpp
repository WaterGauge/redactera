#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <objbase.h>
#include <msiquery.h>
#include <shlguid.h>
#include <shobjidl.h>
#include <propkey.h>
#include <propvarutil.h>
#include <wrl/client.h>
#include <string>
#include <array>

using Microsoft::WRL::ComPtr;

namespace
{
    bool OwnedShortcut(IShellLinkW* link, IPersistFile* file, IPropertyStore* properties,
        const std::wstring& shortcut, const std::wstring& executable, const std::wstring& appId)
    {
        if (FAILED(file->Load(shortcut.c_str(), STGM_READ))) return false;
        wchar_t target[32768];
        if (link->GetPath(target, ARRAYSIZE(target), nullptr, SLGP_RAWPATH) != S_OK ||
            CompareStringOrdinal(target, -1, executable.c_str(), -1, TRUE) != CSTR_EQUAL) return false;

        PROPVARIANT identity{};
        const bool matches = SUCCEEDED(properties->GetValue(PKEY_AppUserModel_ID, &identity)) &&
            identity.vt == VT_LPWSTR && identity.pwszVal && appId == identity.pwszVal;
        PropVariantClear(&identity);
        return matches;
    }

    enum class Action { Inspect, Create, Remove };

    HRESULT UpdateShortcut(Action action, const std::wstring& shortcut, const std::wstring& executable,
        const std::wstring& appId, const std::wstring& previous)
    {
        const DWORD attributes = GetFileAttributesW(shortcut.c_str());
        if (attributes == INVALID_FILE_ATTRIBUTES)
        {
            const DWORD error = GetLastError();
            if (error != ERROR_FILE_NOT_FOUND && error != ERROR_PATH_NOT_FOUND) return HRESULT_FROM_WIN32(error);
            if (action != Action::Create) return S_FALSE;
        }
        else if ((attributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) ||
            (action == Action::Create && previous.empty()))
            return S_FALSE;

        ComPtr<IShellLinkW> link;
        HRESULT result = CoCreateInstance(CLSID_ShellLink, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(link.GetAddressOf()));
        if (FAILED(result)) return result;
        ComPtr<IPersistFile> file;
        result = link.As(&file);
        if (FAILED(result)) return result;
        ComPtr<IPropertyStore> properties;
        result = link.As(&properties);
        if (FAILED(result)) return result;

        if (attributes != INVALID_FILE_ATTRIBUTES)
        {
            const auto& owner = previous.empty() ? executable : previous;
            if (!OwnedShortcut(link.Get(), file.Get(), properties.Get(), shortcut, owner, appId)) return S_FALSE;
            if (action == Action::Remove)
                return DeleteFileW(shortcut.c_str()) ? S_OK : HRESULT_FROM_WIN32(GetLastError());
            if (action == Action::Inspect || CompareStringOrdinal(owner.c_str(), -1, executable.c_str(), -1, TRUE) == CSTR_EQUAL)
                return S_OK;
        }

        result = link->SetPath(executable.c_str());
        if (FAILED(result)) return result;
        result = link->SetWorkingDirectory(executable.substr(0, executable.find_last_of(L"\\/")).c_str());
        if (FAILED(result)) return result;
        // Loaded links already have the verified AppUserModelID. Their property store is read-only.
        if (attributes != INVALID_FILE_ATTRIBUTES) return file->Save(shortcut.c_str(), TRUE);
        PROPVARIANT identity{};
        result = InitPropVariantFromString(appId.c_str(), &identity);
        if (SUCCEEDED(result)) result = properties->SetValue(PKEY_AppUserModel_ID, identity);
        PropVariantClear(&identity);
        if (SUCCEEDED(result)) result = properties->Commit();
        return SUCCEEDED(result) ? file->Save(shortcut.c_str(), TRUE) : result;
    }
}

extern "C" __declspec(dllexport) BOOL WINAPI HasDesktopShortcut(PCWSTR shortcut, PCWSTR executable, PCWSTR appId)
{
    return UpdateShortcut(Action::Inspect, shortcut, executable, appId, L"") == S_OK;
}

extern "C" __declspec(dllexport) UINT WINAPI UpdateDesktopShortcut(MSIHANDLE install)
{
    wchar_t initial = 0;
    DWORD size = 0;
    if (MsiGetPropertyW(install, L"CustomActionData", &initial, &size) != ERROR_MORE_DATA) return ERROR_INSTALL_FAILURE;
    std::wstring data(++size, L'\0');
    if (MsiGetPropertyW(install, L"CustomActionData", data.data(), &size) != ERROR_SUCCESS) return ERROR_INSTALL_FAILURE;
    data.resize(size);
    std::array<std::wstring, 6> fields;
    size_t start = 0;
    for (auto& field : fields)
    {
        const auto end = data.find(L'|', start);
        if (end == std::wstring::npos && &field != &fields.back()) return ERROR_INSTALL_FAILURE;
        field = data.substr(start, end - start);
        start = end + 1;
    }
    const auto& [remove, desktop, executable, appId, previous, requested] = fields;
    if (desktop.empty()) return ERROR_INSTALL_FAILURE;

    const HRESULT apartment = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
    if (FAILED(apartment) && apartment != RPC_E_CHANGED_MODE) return ERROR_INSTALL_FAILURE;
    const auto action = remove == L"ALL" || requested == L"0" ? Action::Remove : Action::Create;
    const HRESULT result = UpdateShortcut(action, desktop + L"Redactera.lnk", executable, appId,
        previous.empty() ? L"" : previous + L"\\Redactera.exe");
    if (SUCCEEDED(apartment)) CoUninitialize();
    return SUCCEEDED(result) ? ERROR_SUCCESS : ERROR_INSTALL_FAILURE;
}
