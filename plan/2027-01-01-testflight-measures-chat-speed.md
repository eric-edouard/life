# TestFlight measures chat speed again [READY]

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

1. `testflight-ipa.ts archive`: when `LIFE_PHONE_COMPILE` is set and `--source` is a clean commit, the gate is that command on that commit, in place of the local simulator. The gate compiles its own simulator app from the commit, so the verdict is about the same source. The App Store archive is still made, signed and exported here; the command's own archive is checked for the commit's stamp, then dropped.
   - exit 65 fails the commit, with the command's reason, as for the phone installer.
   - any other failure, no archive, or another commit's stamp is "could not check" (75): the delivery waits. No local fallback and no upload.
   - unset, or uncommitted changes: the local gate, as today.
2. The speed result is heard. `phone-speed-check.ts` says its count on stderr, which is what a compile command passes on. `runCompileCommand` relays only `Heavy chat N: X instructions` or `speed not measured`, never other output, and `testflight.ts` prints the archive step's output.
3. `docs/releasing.md`: TestFlight uses the command; a manual delivery from another worktree must pass the main checkout's `.env`.

Unchanged: 332 billion instruction limit, three slow runs to fail, all time limits, the 1 MB stack gate, the phone installer's route, GitHub's.

Rejected: longer time limits (an instruction count there includes the constant re-reading, so it is not comparable); restarting the Mac or touching shared memory (it hosts the owner's Life, and the counter would grow back); shipping the command's archive (it carries another version and build number).

Budget: archive 30 min plus command 48 min, inside TestFlight's 90.

## Checks

- Tests with made-up commands: exit 0 with the commit's archive passes and never starts the local gate; 65 rejects with its reason; 75, a crash, no archive and another commit's stamp are "could not check"; unset and uncommitted use the local gate; only the speed line is relayed from noisy output.
- Live: the real command route on this commit through the build queue gives an instruction count.
- Not run: an upload or a full delivery.
