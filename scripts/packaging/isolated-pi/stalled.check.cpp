// A substitute supervisor for the parent's teardown deadline test. No child.
#include <windows.h>
int main() {
  Sleep(30000);
  return 0;
}
