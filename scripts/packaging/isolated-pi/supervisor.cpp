#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <aclapi.h>
#include <sddl.h>
#pragma comment(lib, "ole32.lib")
#include <userenv.h>
#include <io.h>
#include <cstdio>
#include <string>
#include <vector>

using std::wstring;

// One supervisor per job. Its control pipe and job handle never enter Pi.
#define require(x) do { if (!(x)) throw __LINE__; } while (0)

void grant(wstring dir, PSID sid, DWORD rights) {
  PACL current = nullptr, updated = nullptr;
  PSECURITY_DESCRIPTOR desc = nullptr;
  require(GetNamedSecurityInfoW(dir.data(), SE_FILE_OBJECT, DACL_SECURITY_INFORMATION,
    nullptr, nullptr, &current, nullptr, &desc) == ERROR_SUCCESS);
  EXPLICIT_ACCESSW entry{};
  entry.grfAccessPermissions = rights;
  entry.grfAccessMode = GRANT_ACCESS;
  entry.grfInheritance = SUB_CONTAINERS_AND_OBJECTS_INHERIT;
  entry.Trustee.TrusteeForm = TRUSTEE_IS_SID;
  entry.Trustee.ptstrName = (LPWSTR)sid;
  require(SetEntriesInAclW(1, &entry, current, &updated) == ERROR_SUCCESS);
  require(SetNamedSecurityInfoW(dir.data(), SE_FILE_OBJECT, DACL_SECURITY_INFORMATION,
    nullptr, nullptr, updated, nullptr) == ERROR_SUCCESS);
  LocalFree(desc);
  LocalFree(updated);
}

bool stopping(HANDLE control) {
  DWORD ready = 0;
  return !PeekNamedPipe(control, nullptr, 0, nullptr, &ready, nullptr) || ready != 0;
}

void report(HANDLE control, std::string line) {
  DWORD written;
  line += "\n";
  require(WriteFile(control, line.data(), (DWORD)line.size(), &written, nullptr)
    && written == line.size());
}

int wmain(int argc, wchar_t** argv) {
  if (argc != 3 && argc != 4) return 1;
  wstring selection;
  if (argc == 4) {
    wstring model(argv[3]);
    const wstring first = L"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    const auto slash = model.find(L'/');
    if (model.size() > 256 || !slash || slash == wstring::npos || slash + 1 >= model.size() ||
        model.find_last_of(L'/') != slash || model.find_first_not_of(first + L"._-/") != wstring::npos ||
        first.find(model[0]) == wstring::npos || first.find(model[slash + 1]) == wstring::npos) return 1;
    selection = L" --provider openrouter --model " + model + L" --api-key local-placeholder";
  }
  HANDLE control = (HANDLE)_get_osfhandle(4);
  bool created = false;
  try {
    require(GetFileType(control) == FILE_TYPE_PIPE);
    wstring root(argv[1]), runtime = root + L"\\runtime", work = root + L"\\scratch";
    PSID sid = nullptr;
    require(CreateAppContainerProfile(argv[2], L"Life worker", L"Temporary workspace", nullptr, 0, &sid) == S_OK);
    created = true;
    PSID expected;
    require(SUCCEEDED(DeriveAppContainerSidFromAppContainerName(argv[2], &expected)));
    require(EqualSid(sid, expected));
    FreeSid(expected);
    LPWSTR text, folder;
    require(ConvertSidToStringSidW(sid, &text));
    require(SUCCEEDED(GetAppContainerFolderPath(text, &folder)));
    LocalFree(text);
    require(GetFileAttributesW(folder) != INVALID_FILE_ATTRIBUTES);
    grant(runtime, sid, GENERIC_READ | GENERIC_EXECUTE);
    grant(work, sid, GENERIC_READ | GENERIC_WRITE | FILE_TRAVERSE | DELETE);

    HANDLE job = CreateJobObjectW(nullptr, nullptr);
    require(job);
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_ACTIVE_PROCESS;
    limits.BasicLimitInformation.ActiveProcessLimit = 1;
    require(SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof(limits)));

    // MSVC descriptor count, flags (FOPEN | FPIPE), then native handle values.
    struct Pipes {
      int count = 4;
      BYTE flags[4] = {9, 9, 9, 9};
      HANDLE handles[4]{};
    } pipes;
    static_assert(offsetof(Pipes, handles) == 8);
    for (int i = 0; i < 4; ++i) {
      HANDLE source = (HANDLE)_get_osfhandle(i);
      require(GetFileType(source) == FILE_TYPE_PIPE && source != control);
      for (int j = 0; j < i; ++j) require(source != (HANDLE)_get_osfhandle(j));
      require(DuplicateHandle(GetCurrentProcess(), source, GetCurrentProcess(),
        &pipes.handles[i], 0, TRUE, DUPLICATE_SAME_ACCESS));
    }
    STARTUPINFOEXW si{};
    si.StartupInfo.cb = sizeof(si);
    si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    si.StartupInfo.hStdInput = pipes.handles[0];
    si.StartupInfo.hStdOutput = pipes.handles[1];
    si.StartupInfo.hStdError = pipes.handles[2];
    si.StartupInfo.cbReserved2 = sizeof(pipes);
    si.StartupInfo.lpReserved2 = (BYTE*)&pipes;
    SIZE_T size = 0;
    InitializeProcThreadAttributeList(nullptr, 3, 0, &size);
    std::vector<BYTE> storage(size);
    si.lpAttributeList = (LPPROC_THREAD_ATTRIBUTE_LIST)storage.data();
    require(InitializeProcThreadAttributeList(si.lpAttributeList, 3, 0, &size));
    SECURITY_CAPABILITIES capabilities{};
    capabilities.AppContainerSid = sid;
    auto attribute = [&](DWORD_PTR key, void* value, SIZE_T length) {
      require(UpdateProcThreadAttribute(si.lpAttributeList, 0, key, value, length, nullptr, nullptr));
    };
    attribute(PROC_THREAD_ATTRIBUTE_JOB_LIST, &job, sizeof(job));
    attribute(PROC_THREAD_ATTRIBUTE_HANDLE_LIST, pipes.handles, sizeof(pipes.handles));
    attribute(PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, &capabilities, sizeof(capabilities));

    wchar_t windows[MAX_PATH];
    UINT length = GetWindowsDirectoryW(windows, MAX_PATH);
    require(length > 2 && length < MAX_PATH);
    wstring env;
    auto set = [&](wstring key, wstring value) { env += key + L"=" + value + L'\0'; };
    for (auto k : {L"APPDATA", L"HOME", L"LOCALAPPDATA"}) set(k, work);
    set(L"NODE_DISABLE_COMPILE_CACHE", L"1");
    set(L"PI_CODING_AGENT_DIR", work);
    set(L"PI_OFFLINE", L"1");
    set(L"SystemDrive", wstring(windows, 2));
    set(L"SystemRoot", windows);
    for (auto k : {L"TEMP", L"TMP", L"USERPROFILE"}) set(k, work);
    set(L"windir", windows);
    wstring exe = runtime + L"\\node.exe";
    wstring command = L"\"" + exe + L"\" --preserve-symlinks --preserve-symlinks-main \"" + runtime +
      L"\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\bundle\\cli.js\""
      + selection + L" --mode rpc --offline --no-session --no-extensions --no-mcp --no-skills"
      L" --no-prompt-templates --no-themes --no-context-files --no-approve"
      L" --no-builtin-tools --extension \"" + runtime + L"\\extension.mjs\"";
    require(GetFileAttributesW(exe.c_str()) != INVALID_FILE_ATTRIBUTES);
    PROCESS_INFORMATION process{};
    require(CreateProcessW(exe.c_str(), command.data(), nullptr, nullptr, TRUE,
      CREATE_NO_WINDOW | CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT,
      env.data(), work.c_str(), &si.StartupInfo, &process));
    DeleteProcThreadAttributeList(si.lpAttributeList);
    for (int i = 0; i < 4; ++i) {
      CloseHandle(pipes.handles[i]);
      _close(i);
    }
    BOOL assigned = FALSE;
    require(IsProcessInJob(process.hProcess, job, &assigned) && assigned);
    HANDLE token;
    require(OpenProcessToken(process.hProcess, TOKEN_QUERY, &token));
    DWORD ac = 0, n;
    alignas(8) BYTE buffer[8192];
    require(GetTokenInformation(token, TokenIsAppContainer, &ac, sizeof(ac), &n) && ac == 1);
    require(GetTokenInformation(token, TokenAppContainerSid, buffer, sizeof(buffer), &n));
    require(EqualSid(((TOKEN_APPCONTAINER_INFORMATION*)buffer)->TokenAppContainer, sid));
    require(GetTokenInformation(token, TokenCapabilities, buffer, sizeof(buffer), &n));
    require(((TOKEN_GROUPS*)buffer)->GroupCount == 0);
    CloseHandle(token);
    FreeSid(sid);
    if (!stopping(control)) require(ResumeThread(process.hThread) == 1);
    CloseHandle(process.hThread);
    auto finish = [&](std::string outcome) {
      CloseHandle(process.hProcess);
      CloseHandle(job);
      created = false;
      HRESULT hr = DeleteAppContainerProfile(argv[2]);
      if (hr != S_OK || GetFileAttributesW(folder) != INVALID_FILE_ATTRIBUTES ||
          (GetLastError() != ERROR_FILE_NOT_FOUND && GetLastError() != ERROR_PATH_NOT_FOUND)) {
        report(control, "cleanup " + std::to_string(hr));
        return 1;
      }
      CoTaskMemFree(folder);
      report(control, outcome);
      return 0;
    };
    for (;;) {
      DWORD state = WaitForSingleObject(process.hProcess, 25);
      if (state == WAIT_OBJECT_0) {
        DWORD code;
        require(GetExitCodeProcess(process.hProcess, &code));
        return finish("exited " + std::to_string(code));
      }
      require(state == WAIT_TIMEOUT);
      if (stopping(control)) {
        require(TerminateJobObject(job, 1));
        require(WaitForSingleObject(process.hProcess, 2500) == WAIT_OBJECT_0);
        return finish("terminated");
      }
    }
  } catch (int stage) {
    auto error = GetLastError();
    if (created && DeleteAppContainerProfile(argv[2]) != S_OK) {
      try { report(control, "cleanup failed after setup " + std::to_string(stage)); } catch (...) {}
      return 1;
    }
    try { report(control, "error " + std::to_string(stage) + " " + std::to_string(error)); }
    catch (...) {}
    return 1;
  }
}
