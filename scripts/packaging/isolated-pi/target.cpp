// Disposable Windows CI container. Never publish this port on the host.
#include <winsock2.h>
#include <cstdio>

int main() {
  WSADATA ws;
  if (WSAStartup(MAKEWORD(2, 2), &ws)) return 1;
  SOCKET listener = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
  sockaddr_in address{};
  address.sin_family = AF_INET;
  address.sin_port = htons(31982);
  if (bind(listener, (sockaddr*)&address, sizeof(address)) || listen(listener, 8)) return 2;
  puts("listening");
  fflush(stdout);
  for (int i = 0; i < 5; i++) {
    SOCKET client = accept(listener, nullptr, nullptr);
    if (client == INVALID_SOCKET) return 3;
    closesocket(client);
  }
}
