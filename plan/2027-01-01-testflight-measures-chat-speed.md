# TestFlight measures chat speed again [DONE]

Created: 2027-01-01
Branch: t3/chat-speed-check-measures

Goal: a TestFlight build gets a real chat speed result, with the same instruction limit, and says so when it has none.

## Cause

On the release Mac's signed-in account every new iOS 27.3 simulator is several times slower than on the separate build account. Back to back, same Mac, same simulator type, same load from other work:

| | Build account | Signed-in account |
| --- | --- | --- |
| First launch of Settings after boot | 5 s | 79 s |
| Preference service log lines | 11 thousand | 805 thousand |
| Heavy chat test | passes in 33 to 40 s, 95 and 118 billion instructions | killed at its 180 s limit, three of three |

Each preference read compares a cached generation with a counter. In a new simulator there the counter reads 2,675 while the cached values are about 20, so 242,682 of 244,880 checks found the cache stale and every process reads everything again. Why the counter starts that high is not proven (macOS, not Life). Ruled out: languages, other load, the chat itself.

Every other offered build already runs this gate away from that account, through the compile command. TestFlight alone runs it there.

## Change

1. `testflight.ts` runs the gate first, before signing unlocks and before the archive. When `LIFE_PHONE_COMPILE` is set and `--source` is a clean commit, the gate is that command on that commit, through the existing `compileRemotely`, which lends the release lane to other local jobs meanwhile and takes it back after. The gate compiles its own simulator app from the commit, so the verdict is about the same source. The command's archive must carry the commit's stamp, then is dropped: the App Store archive is still made, signed and exported here.
   - exit 65 fails the commit, with the command's reason, as for the phone installer.
   - any other failure, no archive, another commit's stamp or a lane that can't be taken back is "could not check" (75): the delivery waits. No local fallback and no upload.
   - unset, or uncommitted changes: the local gate, as today.
   - `LIFE_PHONE_COMPILE` comes from the environment (an empty value turns it off), else from the main checkout's `.env`, as `install-phone-usb.ts` reads its devices. Automated deliveries run from the promoter's own checkout, and manual ones often from a worktree: neither has a `.env`.
   - `testflight-ipa.ts archive --launch-checked <sha>` skips the local gate and its simulator lookup only if `--source` is still exactly that clean commit. Otherwise it runs the local gate.
2. The speed result is heard. `phone-speed-check.ts` says its count on stderr, which is what a compile command passes on. `runCompileCommand` relays only whole `Heavy chat N: X instructions` or `speed not measured` lines, each once, never other output, and `testflight.ts` prints the archive step's output.
3. `docs/releasing.md` and `docs/SECURITY.md` say TestFlight uses the command too.

Unchanged: 332 billion instruction limit, three slow runs to fail, all time limits, the 1 MB stack gate, the phone installer's route, GitHub's.

Rejected: longer time limits (an instruction count there includes the constant re-reading, so it is not comparable); restarting the Mac or touching shared memory (it hosts the owner's Life, and the counter would grow back); shipping the command's archive (it carries another version and build number).

Budget: the command has its own 48 min and runs before the archive, so TestFlight's 90 min archive limit no longer holds the gate.

## Checks

- Tests with made-up commands: exit 0 with the commit's archive passes and never starts the local gate; 65 rejects with its reason; 75, a crash, no archive and another commit's stamp are "could not check"; unset, empty and uncommitted use the local gate; the value is found in the main checkout's `.env` from a worktree; `--launch-checked` with another commit or a changed tree still runs the local gate; only the speed line is relayed from noisy output.
- Live: the real command route on this commit through the build queue gives an instruction count.
- Not run: an upload or a full delivery.

## Outcome

PR #6908. The command route on commit `57f982a431`, through the build queue, passed in 13.9 min and printed `Heavy chat 1: 188883614732 instructions` (limit 332 billion). That is higher than the 95 and 118 billion measured earlier on the same account; the Mac was under heavy load, and why it varies is not proven.

The first live run passed but printed no count: the owner's command ran its build through a terminal, which puts errors on stdout, where Life does not read. The command now sends that output to stderr, which also brings back the reason for a 65. `docs/releasing.md` says so.

Not run: an upload or a full delivery.
