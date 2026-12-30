#include <winsock2.h>
#include <cstdio>
int main() {
 WSADATA ws;
 if(WSAStartup(MAKEWORD(2,2),&ws))return 1;
 auto s=socket(AF_INET,SOCK_STREAM,IPPROTO_TCP);
 sockaddr_in a{}; a.sin_family=AF_INET;a.sin_port=htons(31982);
 if(bind(s,(sockaddr*)&a,sizeof(a))||listen(s,8))return 2;
 puts("listening"); fflush(stdout);
 for(int i=0;i<5;i++){
   SOCKET c=accept(s,nullptr,nullptr);
   if(c==INVALID_SOCKET)return 3;
   closesocket(c);
 }
}
