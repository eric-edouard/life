# End tool access when a turn is cancelled [REVIEWING]

Created: 2026-12-29
Updated: 2026-12-29
Branch: t3/cancel-tool-access

## Milestones

- [x] Cancellation · C01. Refuse new Life tool requests synchronously on explicit cancellation, before the runtime exits.

## Revision 1

A synthetic resumed plugin turn with exit withheld returned a new connector catalog including read_day after external abort. It returned 401 only after exit. The request arrived after abort. No evidence of access after settlement.

Mark the active turn in memory as closed to new tool requests before external cancellation in runAgentTurn (plugin and main asks), and before awaiting cancel in cancelOpenTurn and stopAndSettleOpenTurn (withdrawal, worker stop, move, timeout, closure). At the HTTP boundary deny both /mcp and /reads on that turn, root and children, before dispatch. Retain normal authentication, spending reports, power metadata, settlement and cleanup. No change to already authorized requests. Avoid marking internal lost-run reconciliation, which can legitimately start a reminder on the same turn. Do not revive a missing active turn. Document in SECURITY.md.

Prove fresh and resumed plugin reads with a fake runtime holding exit, a new lookup after Stop, marked and unmarked worker calls with delayed cancellation, a concurrently allowed turn, valid spending, retry with fresh credentials, and ordinary completion. Compare baseline and rerun recovery and guard tests. No storage change or new I/O. Revert and restart to roll back.

## Driver isolation remains unresolved

Applied the bundled Life patches to selected sources at T3 180b54c5. CodexAdapter shares one app-server per instance. A turn sandbox governs tool execution, already denied for restricted local tools. It cannot isolate that driver. The adapter sends detailed policy on turn/start, not thread/start. Only restart continuation explicitly adds coarse load permissions on resume. Claude SDK tool selection and Pi extension hooks do not establish OS isolation either.

Before any rollout on macOS and Windows, pair fresh, warm, resumed and restarted restricted sessions with a simultaneous full worker, in both start orders. Verify provider sign-in, allowed Life lookups, plugin lookup off and on, card approval and full file and network tasks. Check denied access to synthetic same-user data, backups, logs, temporary files, credentials, direct network and messaging. Measure latency and success, cancel and retry, verify isolation after power changes, then repeat after rollback. Never enable a denied tool to exercise a sandbox.

## Revision 2

Review found two direct timeout paths. Use the same synchronous closure with awaitEnd's existing turn number in host-updated-turn before runtime.cancel and in main-session via an endOfMainTurn callback before the late-run cancel. Test each delayed cancel observes the closed boundary. Confirm a response already authorized can finish while a subsequent request is denied. Retain the lost-run exception above. Only Life's tool HTTP authorization changes. Sign-ins, provider transport and full-mode permissions outside a cancelled turn are unchanged.

## Evidence

Independent review passed revision 2. A new read_day call returned a synthetic day summary during delayed exit before the fix. After Stop a new call returns 401, an authorized response finishes, and the next turn reads with its own grant. Worker cancellation preserves concurrent full workers and spending. Both timeout tests passed. No added first-use, repeat or retry step. No changes to provider sign-in or approval. No OS isolation or live rollout.
