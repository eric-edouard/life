# The launch gate waits out a slow first boot [DONE]

Created: 2027-01-01
Branch: t3/launch-gate-slow-first-launch
PRs: #6890

Goal: a simulator that is slow right after its first boot no longer stops an iPhone delivery, and the gate stays exactly as strict about Life.

## Cause

`bootstatus` returns while a new simulator's own services still take the CPU. On iOS 27.3 the first `simctl launch` of any app then takes 57 to 70 s: measured with Apple's Settings, so it is not Life. `LAUNCH_CMD_LIMIT` in `scripts/release/phone-launch-check.ts` is 60 s, so a launch that was about to succeed is killed and the release waits (exit 75).

## Change

- `LAUNCH_CMD_LIMIT` becomes 300 s, the time a local boot already gets (`bootStatus`). A normal launch returns as fast as before.
- `docs/releasing.md` says so.

Unchanged: the 1 MB stack, a dead process fails at once, 60 s with no call to fake Life (counted after the launch returns) then one relaunch then failure, a launch still hanging at the limit is "could not check" (75) with no retry.

Rejected:
- Relaunching after a timeout: `--terminate-running-process` would kill a Life that may have started, so a crash in the first launch could be hidden by the second.
- Waiting for the simulator to settle, or a warm-up launch of another app: more code and a guess at "settled", for the same wait.

Budget: a hung launch costs 4 more minutes, 8 if a slow launch with no calls is relaunched and hangs, inside the 48 min compile command, 63 min workflow and TestFlight limits.

## Checks

- Test: a launch that needs 70 s passes (fails with the old limit); one that never returns is still unavailable after a single attempt.
- The existing crash, no-call and stay-open tests pass unedited.
- Several real gate runs on the build Mac, with the launch time of each.

## Outcome

Three real gate runs on the build Mac passed. `simctl launch` took about 76, 71 and 72 s, so the old limit would have stopped all three.
