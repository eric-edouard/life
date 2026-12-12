#!/bin/bash
# sweep.sh: one screen of everything in flight, for the 5-minute velocity tick. Read only.
unset GITHUB_TOKEN GH_TOKEN
ST=${LIFE_TOOLS_STATE:-/private/tmp/life-tools}
# One anonymous track per completed job. Never export paths, commands or absolute timestamps.
if [ "${1:-}" = "--trace" ]; then
  [ -s "$ST/history.jsonl" ] || { echo '{"traceEvents":[]}'; exit 0; }
  exec jq -cs '
    def span($name; $start; $seconds; $id):
      {name:$name, ph:"X", pid:1, tid:$id, ts:($start*1000000), dur:($seconds*1000000)};
    (map(.at - .run_s - .wait_s) | min) as $zero |
    {traceEvents:[to_entries[] | (.key+1) as $id | .value |
      (.at - .run_s - $zero) as $start |
      (if .wait_s > 0 then span("wait"; $start - .wait_s; .wait_s; $id) else empty end),
      ((if (.lane | IN("default","land","sim","push","release","light")) then .lane else "other" end) as $lane |
        span($lane; $start; .run_s; $id) + {args:{failed:(.rc != 0)}})
    ]}' "$ST/history.jsonl"
fi
# The 14-day audit is opt-in to keep the five-minute tick cheap and read-only.
if [ "${1:-}" = "--closures" ]; then
  cd "$(dirname "$0")/.." || exit 1
  exec bun scripts/doors/sweep-closures.ts
fi
source "$(dirname "$0")/memory-guard.sh"
read_memory_guard
echo "== machine: $(uptime | sed 's/.*load averages*: //')  free: $(df -h / | awk 'NR==2{print $4}')  mem free: ${memory_free_percent}%  swap: ${swap_used_mb}M"
# Guard (his ask, 21 Nov: the Mac crashed one night and blocked everything). High load is fine; a crash is not.
DISK_G=$(df -g / | awk 'NR==2{print $4}')
[ "$DISK_G" -lt 40 ] && echo "  !! disk under 40 GB: run the worktree sweep and clear old DerivedData"
is_memory_low && echo "  !! memory free under 10%: hold new heavy jobs"
is_swap_high && echo "  !! swap over 20 GB: hold new heavy jobs, find the hog"
ps -Ao %cpu,etime,command -r | awk 'NR>1 && $1>150' | grep -vE "swift|xcodebuild|clang|bun|node|SWBBuild|swiftpm" | cut -c1-120 | sed 's/^/  hog? /' | head -3
echo "== heavy: locks $(ls -d "$ST"/check.lock* 2>/dev/null | xargs -n1 basename | tr '\n' ' ')"
for d in "$ST"/check.lock*; do
  [ -f "$d/meta" ] || continue
  IFS=$'\t' read -r ts cwd cmd <"$d/meta"
  printf '  lock %-18s %4ds  %-24s %s\n' "$(basename "$d")" "$(( $(date +%s) - ${ts:-$(date +%s)} ))" "${cwd:-?}" "${cmd:-?}" | cut -c1-140
done
ps -Ao pid,etime,command | grep "heavy.sh" | grep -v grep | awk '{$1=$1; print}' | sed -E 's#/[^ ]*/tools/##; s#^#  #' | cut -c1-140
if [ -s "$ST/history.jsonl" ]; then
  since=$(( $(date +%s) - 86400 ))
  jq -s --argjson s "$since" '[.[] | select(.at >= $s)] | if length == 0 then empty else
    "  last 24h: \(length) runs, max wait \([.[].wait_s]|max)s, avg wait \(([.[].wait_s]|add/length)|floor)s, failed \([.[]|select(.rc!=0)]|length)" end' -r "$ST/history.jsonl" 2>/dev/null
fi
echo "== debt issues open: $(cd ~/Work/life && gh issue list --label debt --state open --limit 500 --json number -q length) (cap 80)"
echo "== merge trace: commits on main neither the door nor a checked push brought in"
(cd ~/Work/life && bun scripts/doors/merge-trace.ts --ref origin/main)
echo "== open PRs"
cd ~/Work/life && gh pr list --state open --json number,title,mergeable,headRefOid,body,updatedAt --limit 40 |
  jq -r '.[] | [.number, .mergeable, ((.body|[split("\n")[]|select(startswith("Verdict: "))][0]) // "NO VERDICT"),
    .headRefOid, .updatedAt[11:16], .title[0:45]] | @tsv' |
  while IFS=$'\t' read -r n m v h u t; do
    b=""; [ -f "$ST/blocked/$n" ] && [ "$(cat "$ST/blocked/$n")" = "$h" ] && b=" HELD(failed train)"
    printf '  #%s %-11s %-22s upd %s%s  %s\n' "$n" "$m" "${v#Verdict: }" "$u" "$b" "$t"
  done
