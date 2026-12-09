# Shared crash guard for queued builds, releases and the read-only sweep. Bash and zsh.
read_memory_guard() {
  memory_free_percent=$(memory_pressure | awk -F': ' '/free percentage/{print int($2)}')
  swap_used_mb=$(sysctl -n vm.swapusage | awk '{print int($6)}')
  memory_free_percent=${memory_free_percent:-100}
  swap_used_mb=${swap_used_mb:-0}
}
is_memory_low() { [ "$memory_free_percent" -lt 10 ]; }
is_swap_high() { [ "$swap_used_mb" -gt 20000 ]; }
is_memory_blocked() { is_memory_low || is_swap_high; }
