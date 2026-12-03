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

    HRESULT UpdateShortcut(bool remove, const std::wstring& shortcut, const std::wstring& executable,
        const std::wstring& appId)
    {
        const DWORD attributes = GetFileAttributesW(shortcut.c_str());
        if (attributes == INVALID_FILE_ATTRIBUTES)
        {
            const DWORD error = GetLastError();
            if (error != ERROR_FILE_NOT_FOUND && error != ERROR_PATH_NOT_FOUND) return HRESULT_FROM_WIN32(error);
            if (remove) return S_OK;
        }
        else if (!remove || (attributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)))
            return S_OK;

        ComPtr<IShellLinkW> link;
        HRESULT result = CoCreateInstance(CLSID_ShellLink, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(link.GetAddressOf()));
        if (FAILED(result)) return result;
        ComPtr<IPersistFile> file;
        result = link.As(&file);
        if (FAILED(result)) return result;
        ComPtr<IPropertyStore> properties;
        result = link.As(&properties);
        if (FAILED(result)) return result;

        if (remove)
        {
            if (!OwnedShortcut(link.Get(), file.Get(), properties.Get(), shortcut, executable, appId)) return S_OK;
            return DeleteFileW(shortcut.c_str()) ? S_OK : HRESULT_FROM_WIN32(GetLastError());
        }

        result = link->SetPath(executable.c_str());
        if (FAILED(result)) return result;
        result = link->SetWorkingDirectory(executable.substr(0, executable.find_last_of(L"\\/")).c_str());
        if (FAILED(result)) return result;
        PROPVARIANT identity{};
        result = InitPropVariantFromString(appId.c_str(), &identity);
        if (SUCCEEDED(result)) result = properties->SetValue(PKEY_AppUserModel_ID, identity);
        PropVariantClear(&identity);
        if (SUCCEEDED(result)) result = properties->Commit();
        return SUCCEEDED(result) ? file->Save(shortcut.c_str(), TRUE) : result;
    }
}

extern "C" __declspec(dllexport) UINT WINAPI UpdateDesktopShortcut(MSIHANDLE install)
{
    wchar_t initial = 0;
    DWORD size = 0;
    if (MsiGetPropertyW(install, L"CustomActionData", &initial, &size) != ERROR_MORE_DATA) return ERROR_INSTALL_FAILURE;
    std::wstring data(++size, L'\0');
    if (MsiGetPropertyW(install, L"CustomActionData", data.data(), &size) != ERROR_SUCCESS) return ERROR_INSTALL_FAILURE;
    data.resize(size);
    const auto desktopStart = data.find(L'|');
    const auto executableStart = data.find(L'|', desktopStart + 1);
    const auto idStart = data.find(L'|', executableStart + 1);
    if (desktopStart == std::wstring::npos || executableStart == std::wstring::npos || idStart == std::wstring::npos ||
        executableStart == desktopStart + 1) return ERROR_INSTALL_FAILURE;

    const HRESULT apartment = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
    if (FAILED(apartment) && apartment != RPC_E_CHANGED_MODE) return ERROR_INSTALL_FAILURE;
    const bool remove = CompareStringOrdinal(data.c_str(), static_cast<int>(desktopStart), L"ALL", -1, TRUE) == CSTR_EQUAL;
    const auto shortcut = data.substr(desktopStart + 1, executableStart - desktopStart - 1) + L"Redactera.lnk";
    const HRESULT result = UpdateShortcut(remove, shortcut,
        data.substr(executableStart + 1, idStart - executableStart - 1), data.substr(idStart + 1));
    if (SUCCEEDED(apartment)) CoUninitialize();
    return SUCCEEDED(result) ? ERROR_SUCCESS : ERROR_INSTALL_FAILURE;
}
