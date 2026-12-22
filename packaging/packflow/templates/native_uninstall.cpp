// 原生卸载程序（无 Python 运行时）：确认 -> 删快捷方式 -> 复制自身到 LocalAppData -> 递归删除安装目录
#include <windows.h>
#include <shlobj.h>
#include <shellapi.h>
#include <string>
#include "pack_config.h"

static std::wstring ExePath() {
    wchar_t buf[MAX_PATH * 4];
    GetModuleFileNameW(nullptr, buf, MAX_PATH * 4);
    return buf;
}

static void DelTree(const std::wstring& p) {
    WIN32_FIND_DATAW fd;
    HANDLE h = FindFirstFileW((p + L"\\*").c_str(), &fd);
    if (h != INVALID_HANDLE_VALUE) {
        do {
            if (wcscmp(fd.cFileName, L".") == 0 || wcscmp(fd.cFileName, L"..") == 0) continue;
            std::wstring c = p + L"\\" + fd.cFileName;
            if (fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) DelTree(c);
            else {
                SetFileAttributesW(c.c_str(), FILE_ATTRIBUTE_NORMAL);
                DeleteFileW(c.c_str());
            }
        } while (FindNextFileW(h, &fd));
        FindClose(h);
    }
    RemoveDirectoryW(p.c_str());
}

static void KillShortcuts() {
    wchar_t buf[MAX_PATH];
    std::wstring name = std::wstring(L"\\") + APP_SHORTCUT_BASENAME + L".lnk";
    if (SHGetSpecialFolderPathW(nullptr, buf, CSIDL_DESKTOPDIRECTORY, FALSE))
        DeleteFileW((std::wstring(buf) + name).c_str());
    if (SHGetSpecialFolderPathW(nullptr, buf, CSIDL_PROGRAMS, FALSE))
        DeleteFileW((std::wstring(buf) + name).c_str());
}

static void SelfDelete(const std::wstring& self) {
    MoveFileExW(self.c_str(), nullptr, MOVEFILE_DELAY_UNTIL_REBOOT);
}

int WINAPI WinMain(HINSTANCE, HINSTANCE, LPSTR, int) {
    int argc = 0;
    LPWSTR* argv = CommandLineToArgvW(GetCommandLineW(), &argc);

    if (argc >= 3 && wcscmp(argv[1], L"--purge") == 0) {
        std::wstring dir = argv[2];
        DelTree(dir);
        SelfDelete(ExePath());
        LocalFree(argv);
        return 0;
    }

    std::wstring self = ExePath();
    std::wstring dir = self;
    size_t pos = dir.find_last_of(L"\\/");
    if (pos != std::wstring::npos) dir = dir.substr(0, pos);

    std::wstring msg = L"确定要卸载「" APP_DISPLAY_NAME L"」吗？\n\n安装目录：\n" + dir +
                       L"\n\n本地数据与配置会保留在 " APP_DATA_HINT L"。";
    bool autoYes = (argc >= 2 && wcscmp(argv[1], L"--auto") == 0);
    if (!autoYes && MessageBoxW(nullptr, msg.c_str(), L"卸载" APP_DISPLAY_NAME,
                    MB_YESNO | MB_ICONQUESTION | MB_DEFBUTTON2) != IDYES) {
        LocalFree(argv);
        return 0;
    }

    KillShortcuts();

    wchar_t tmp[MAX_PATH];
    std::wstring copy;
    if (SHGetSpecialFolderPathW(nullptr, tmp, CSIDL_LOCAL_APPDATA, FALSE)) {
        std::wstring stage = std::wstring(tmp) + L"\\" + APP_INSTALL_SUBDIR + L"_setup";
        CreateDirectoryW(stage.c_str(), nullptr);
        copy = stage + L"\\" + APP_UNINSTALL_TMP;
        if (!CopyFileW(self.c_str(), copy.c_str(), FALSE)) copy.clear();
    }
    if (copy.empty()) {
        MessageBoxW(nullptr, L"无法启动卸载程序：临时目录不可写。", L"卸载失败", MB_ICONERROR);
        LocalFree(argv);
        return 1;
    }

    std::wstring cmd = L"\"" + copy + L"\" --purge \"" + dir + L"\"";
    STARTUPINFOW si{};
    si.cb = sizeof(si);
    PROCESS_INFORMATION pi{};
    CreateProcessW(nullptr, (LPWSTR)cmd.c_str(), nullptr, nullptr, FALSE,
                   CREATE_NO_WINDOW, nullptr, nullptr, &si, &pi);
    if (pi.hProcess) CloseHandle(pi.hProcess);
    if (pi.hThread) CloseHandle(pi.hThread);

    LocalFree(argv);
    return 0;
}
