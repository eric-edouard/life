// Test-only readback. Never enable event collection or change audit policy.
#define _WIN32_WINNT 0x0A00
#include <winsock2.h>
#include <windows.h>
#include <userenv.h>
#include <fwpmu.h>
#include <cstdio>
int wmain(int argc, wchar_t** argv) {
  if (argc != 6) return 1;
  unsigned a, b, c, d;
  if (swscanf_s(argv[4], L"%u.%u.%u.%u", &a, &b, &c, &d) != 4 ||
      a > 255 || b > 255 || c > 255 || d > 255) return 9;
  const auto dest = (a << 24) | (b << 16) | (c << 8) | d;
  PSID sid;
  HANDLE engine, cursor;
  if (FAILED(DeriveAppContainerSidFromAppContainerName(argv[1], &sid))) return 2;
  if (FwpmEngineOpen0(nullptr, RPC_C_AUTHN_WINNT, nullptr, nullptr, &engine)) return 3;
  FWP_BYTE_BLOB* app;
  if (FwpmGetAppIdFromFileName0(argv[5], &app)) return 7;
  unsigned drops = 0, target = 0;
  FWPM_NET_EVENT_ENUM_TEMPLATE0 query{};
  ULARGE_INTEGER start{};
  start.QuadPart = (_wtoi64(argv[3]) + 11644473600000ULL) * 10000;
  query.startTime = {start.LowPart, start.HighPart};
  GetSystemTimeAsFileTime(&query.endTime);
  if (FwpmNetEventCreateEnumHandle0(engine, &query, &cursor)) return 4;
  for (int page = 0; page < 32; ++page) {
    FWPM_NET_EVENT2** rows;
    UINT32 count;
    if (FwpmNetEventEnum2(engine, cursor, 128, &rows, &count)) return 5;
    for (UINT32 i = 0; i < count; ++i) {
      auto& h = rows[i]->header;
      if (rows[i]->type != FWPM_NET_EVENT_TYPE_CLASSIFY_DROP) continue;
      ++drops;
      if (
          h.ipVersion == FWP_IP_VERSION_V4 && h.ipProtocol == IPPROTO_TCP &&
          h.remoteAddrV4 == dest && h.remotePort == _wtoi(argv[2])) {
        ++target;
        bool matched = rows[i]->classifyDrop && !rows[i]->classifyDrop->isLoopback &&
          h.packageSid && EqualSid(h.packageSid, sid) &&
          h.appId.size == app->size && app->size && !memcmp(h.appId.data, app->data, app->size);
        if (matched) return 0;
      }
    }
    if (rows) FwpmFreeMemory0((void**)&rows);
    if (count < 128) break;
  }
  printf("WFP drops=%u target=%u\n", drops, target);
  return 6;
}
