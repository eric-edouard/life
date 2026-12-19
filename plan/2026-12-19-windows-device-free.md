# Windows, fixed once: every gap closed and proven without a Windows device [REVIEWING]

Created: 2026-12-19
Updated: 2026-12-19
Branch: t3/windows-plan-v2 (plan); each milestone lands on its own `t3/windows-m<N>-…` branch
PRs: #3746 (first draft)
Supersedes: `2026-12-19-windows-first-class.md` (its pipeline milestones landed; its pilot milestone is dropped)

## Objective

The owner stopped the Windows pilots on 19 Dec 2026: too many errors and too much friction on a real person's PC. Each
problem surfaced live, one at a time, and each fix shipped as an untested installer built on a Mac.

The new rule: **no person installs Life on Windows again until a Windows runner has installed the release build and
driven setup, pairing, Ask Life, speech, an update and a freeze, start to finish.**

Observable success: the Windows job that promotion already requires (`portable.yml` → `windows-codex.yml`) installs
the runner-built release artifact and passes the acceptance list below, with screenshots and logs attached. That
covers setup driven in a browser, pairing, an Ask Life turn, a freeze, a crash and an update. After that, the next
real PC is a formality.

## Decisions

- **Extend the required Windows job; no new workflow.** `windows-codex.yml` already runs on every promotion via
  `portable.yml`, so its new jobs gate promotion with no change to `docs/workflow.md`.
- **Test the shipped binary with no test switches.** Freezes come from suspending the process from outside, and the
  update feed is baked at build time with the existing `LIFE_UPDATE_FEED_URL` define. This keeps the "no compat paths"
  and "nothing leaves the Mac" rules intact.
- **No live remotes in automatic runs.** Pairing uses a loopback fixture, and the n0 relay is used only in the manual
  M8 proof. The runner rules require synthetic, read-only and secret-free runs.
- **Diagnostics come first.** The next failure, on a runner or a PC, must name its own cause. It goes out as consented,
  fixed-word events through the setup-reporting path that already exists (#3734). No new third party.
- **Off-loop reads.** The supervisor and setup page must never run a synchronous read that can block on the loop that
  serves the page and the tray. Bounded is not enough: `withSyncLock` blocks up to 10 s with `Atomics.wait`.
- **Rejected:** a fake iPhone on the live relay (a second implementation plus a live remote); a runtime feed variable
  and a compiled-out freeze switch (switches in shipping code); a weekly AWS run (recurring spend and a live remote).

## Affected callers

- **Supervisor:** `host/windows/supervise.ts` (the loop, the tray and the children) and `setup-server.ts` (`/app`,
  `/run`).
- **Sync reads on that loop:** `status/app-answer.ts` (`hasPairedPhone`, `readOwner`, `localKey`, `settings`) and
  `core/lock.ts` `withSyncLock` (`oauth-store.ts`, `settings.ts`, `computer-handoffs.ts`).
- **Packaging:** `scripts/packaging/windows.ts` and `windows-t3.ts`; `check-windows-install.ps1`.
- **CI:** `.github/workflows/windows-codex.yml`, `portable.yml` (`windows` job), `scripts/ci/hosted-plan.ts`.
- **Reporting:** `host/windows/setup-reporting.ts`, `SECURITY.md` "What leaves the Mac", and
  `scripts/gates/what-leaves.test.ts`.

## What the pilot taught (19 Dec 2026, installers 0.12.90 to 0.12.99)

- **Built on a Mac, it isn't what ships.** It had no icon or version, the auto-launch was never checked, and each fix
  went out unproven. Test the runner-built artifact only.
- **Long steps had no bound and no voice.** The speech check took 45 minutes with no progress shown, and Bun's timeout
  doesn't kill a process tree on Windows. Those were fixed in #3729 and #3733. Every step needs a bound, progress and an
  error message.
- **One process does everything.** The supervisor serves the page, feeds the tray and runs the children. When it froze
  during pairing, the page spun, the reload failed and the tray went dead. #3737 and #3743 now bound the freeze and add
  "Restart Life", but the root cause was never found.
- **The pairing error is unexplained.** No code, no QR, and "error on the pairing" on the PC. We had no logs from the
  field.
- **Diagnosing in the field didn't work.** Logs meant asking a non-technical person to zip a folder. The setup telemetry
  (#3734) arrived late, and the PostHog personal key in `~/.zshrc` is invalid, so nothing could be read back.
- **The UI broke on real hardware.** An entrance animation froze at opacity 0 and left "How far back" blank. Layout was
  never checked at large window sizes.

## Gaps (inventory of 19 Dec, code at `1d3c4dd452`)

Real gaps only. Mac-only sources (iMessage, Notes, Photos and the rest), launchd and iCloud are excluded by nature.

| # | Area | Gap | Evidence |
|---|---|---|---|
| G1 | Testing | Nothing drives setup in a browser on Windows. | `windows-codex.yml` |
| G2 | Testing | No synthetic phone pairs over the relay and then calls `/mcp`. | #1956, #2863 |
| G3 | Testing | No update from N to N+1 runs in CI. CI packages carry no feed. | `windows.ts:181` |
| G4 | Testing | Nothing tests a supervisor freeze or crash, "Restart Life", job-object grandchildren, or quitting during a nightly. | #2460 |
| G5 | Testing | No real Ask Life or T3 turn runs in the installed app. | plan AskLife |
| G6 | Testing | Local speech is never installed and checked in CI, and no voice note goes through. | `windows-local-speech.md` |
| G7 | Testing | `host/windows/*.test.ts` and the platform-sensitive suites never run on Windows. | `hosted-plan.ts:25` |
| G8 | Pairing | The cause of the pilot's pairing error is unknown. | this plan |
| G9 | Pairing | No public web address on Windows. Phone pairing depends on the iroh native module loading. | #2775, `phone-link.ts` |
| G10 | Supervisor | A crashed child restarts on a fixed delay with no backoff or crash-loop limit. The Mac's doubles up to 300 s. | `supervise.ts`, `Supervisor.swift:7` |
| G11 | Supervisor | Sleep and wake are not handled. | `Supervisor.swift:379` |
| G12 | Supervisor | It awaits in-process sync reads (`appAnswer`) on its one loop. A blocking read freezes the page, tray and pairing together. | hang review |
| G13 | Setup | #3742: "Pair an app…" can land on the closing screen. | #3742 |
| G14 | Install | Auto-launch after install is unverified, and `life.exe` has no icon when built on a Mac. | pilot |
| G15 | Install | Unsigned builds, so SmartScreen shows "Run anyway". The owner chose this. | `releasing.md` |
| G16 | Diagnostics | Supervisor errors stay in a local log, and there's no one-click way to send logs. | `supervise.ts:56` |
| G17 | Diagnostics | Nothing can read PostHog: the personal key is invalid. | owner action |
| G18 | Tray | No toast notifications. The nightly report notifies nothing on Windows. | `platform.ts:137` |
| G19 | Docs | `use/windows.md` still says "cloud transcription only". | `use/windows.md` |
| G20 | Backups | A restore on Windows has never been proven. | inventory |
| G22 | Locks | A stale lock whose pid Windows has reused counts as live until reboot (`isLiveLock`: pid alive and newer than boot). Each `withSyncLock` then blocks the loop for 10 s and throws. A strong candidate for the pilot's pairing error (G8): OAuth redeem goes through `oauth.lock`. | `core/lock.ts:64` |
| G21 | Speech | The search worker has never run on Windows. Windows speech runs on CPU and is slow on weak PCs. | #2693 |

Out of scope unless the owner asks: messaging bridges on Windows, Windows signing (G15), and ARM64.

## Testing strategy without a Windows device

Extend the Windows job promotion already requires (`windows-codex.yml`, through `portable.yml`'s `windows` job),
split into parallel jobs that each stay under 45 minutes. No new workflow and no change to promotion's rules.

Test the shipped binary, with no test-only switches in it:

- A freeze is the real supervisor process suspended from outside (`NtSuspendProcess` via P/Invoke).
- An update feed is baked at build time with the existing `LIFE_UPDATE_FEED_URL` define, pointed at a loopback feed.

**The build.** A macOS job stages the T3 bundle, as `windows-t3-isolation.yml` already does, and passes it as an
artifact, so the Windows build carries T3. Without that bundle, `copyWindowsT3` silently ships no T3. The Windows
runner compiles the build, so the icon and version metadata are real. It differs from a release only in having no
Google client (that build secret is absent) and no signing. Budget the macOS minutes.

1. **Unit tier, every Windows-path dispatch (G7).**
   - Run `bun test` on `host/windows`, `core/proc`, `core/platform` and the T3 runtime on `windows-latest`.
   - Kill a real job-object grandchild (#2460).
   - Run `tray.ps1` headless: feed it a menu, go silent, and assert on what it writes. It needs one small change: the
     tray writes `{"state":"frozen"}` when it gives up.
   - Do a backup and restore round trip (G20).
   - Start with one cheap step that takes a screenshot, to prove the runner's interactive desktop is there before
     building on it.
2. **Installed tier, every promotion and every Windows-path dispatch.**
   - **Install and launch.** Install silently as the runner's user, then assert:
     - Velopack auto-launches Life. First check Velopack's docs on whether `--silent` skips the launch by design.
     - `life.exe` carries the Life icon and version.
     - The page answers.
   - **Freeze (G4, G12).**
     - Suspend the supervisor. The tray must report frozen, and "Restart Life" must bring the page back.
     - Kill the gateway. It must come back, with backoff (G10).
     - Quit during a fake nightly.
   - **Setup in a browser.** Drive setup with Playwright (Chromium) through every step, on synthetic data.
     - Screenshot each step at 1280×800 and 2560×1440.
     - Assert that nothing is stuck at opacity 0 or clipped, that the "How far back" step has its choices, and that
       each long step shows its progress line.
   - **Pairing (G2, G8).**
     - Host side: from the page, mint the code and assert the QR appears within a bound. This is where the pilot failed.
     - Phone side: a small loopback fixture, not a phone. It dials the host's `life/pair/1` over a direct loopback
       address with relay discovery off, completes OAuth and does one `/mcp` read.
     - Then assert that `phonePaired` flips and the closing screen shows.
     - No live remote, and no second copy of the Swift phone side.
   - **Ask Life (G5).** Point Claude and Codex at the loopback fake model endpoint that `windows-t3-isolation.yml`
     already uses. Do one Ask Life turn through the installed T3, and check that a simulated send is refused.
   - **Update (G3).** Build N with its feed baked to a loopback feed that serves N+1, then assert:
     - N picks up N+1 at its idle minute and restarts;
     - the pairing and settings survive;
     - `life.exe` reports N+1.
   - **Artifacts on every run:**
     - all of `%LOCALAPPDATA%\Life\Logs`;
     - the screenshots;
     - the setup events, captured by a local fake PostHog endpoint and checked against the funnel the dashboards
       expect.
3. **Weekly tier.** Download the real speech model and cache it in the runner's tool cache. Run the offline check and
   transcribe one synthetic voice note on a 4-CPU `windows-latest` runner, within the check's 10-minute bound (G6,
   G21).
4. **One manual proof before the next real PC.** The AWS Windows instance runs the installed build. The Mac's iOS
   Simulator pairs with it through n0's real relay, then sends one voice note and asks one question. This needs the
   owner's yes on the spend.

A failed tier blocks Windows from a tag, as the release job's Windows gate already does.

## Fixes the tests will force, in order

1. **Diagnostics (G16), because the field needs them now.**
   - Supervisor errors and each stage of the supervisor join setup reporting's consented events, as fixed words with no
     free text. `SECURITY.md` and the gate get updated.
   - A "Copy diagnostics" item in the tray zips the logs and the supervisor's stage log to the Desktop. A model reading
     the zip can then name the stuck step without a person describing it. Nothing is uploaded.
2. **Locks and the supervisor's one loop (G22, G12).** Make a lock's identity survive pid reuse, for example by
   recording the process start time next to the pid and comparing it. Add a test that reproduces a reused pid. Move `appAnswer` and the menu reads off it (`setup-server.ts:404`,
   `supervise.ts:468`), into a worker or a bounded child. The pilot's freeze and its pairing error are probably this
   one bug (G8).
3. **Supervisor backoff and sleep (G10, G11)**, like the Mac's.
4. **Install (G14).** Auto-launch, if the test shows it's needed. The icon comes from building on the runner.
5. **Setup leftovers:** #3742 (G13) and `use/windows.md` (G19).
6. **Tray toasts (G18)**, only if the owner still wants them once the rest is green.

## Milestones

- [ ] M1 · Diagnostics: supervisor stage events and "Copy diagnostics". Unit tier on Windows: suites, job-object grandchild, headless tray, backup and restore, the screenshot probe (G16, G7, G20).
- [ ] M2 · Suspend-freeze and gateway-crash tests on the installed build; lock identity survives pid reuse; `appAnswer` and menu reads moved off the loop; backoff and sleep (G4, G12, G22, G10, G11, likely G8).
- [ ] M3 · macOS-staged T3 bundle feeds a runner build; install, auto-launch and icon asserts; Playwright setup with screenshots; artifacts (G1, G14).
- [ ] M4 · Pairing: QR within a bound; loopback `life/pair/1` fixture through OAuth and `/mcp`; closing screen (G2, G8, G13).
- [ ] M5 · Fake-endpoint Ask Life turn and refused send in the installed app (G5).
- [ ] M6 · Update from N to N+1 on a loopback feed (G3).
- [ ] M7 · Weekly real-speech job with a cached model; `use/windows.md` fixed (G6, G21, G19).
- [ ] M8 · Manual proof: iOS Simulator against AWS Windows through the real relay (owner spend). Then the owner decides on the next real PC.

## Checks that would expose a wrong result

- A reused-pid lock test: a lock file naming a live, unrelated pid must not block `withSyncLock`.

- The E2E must fail on known bugs. Revert #3733's animation fix or #3743's tray fix on a scratch branch: Playwright
  and the fault tests must go red.
- The pairing fixture must fail against a gateway that isn't running, and against an expired code.
- With the off-loop fix reverted, the suspend-freeze test must leave the page dead.
- The update test must fail when N+1's feed is missing or its hash is wrong.

## Owner actions

- Replace the PostHog personal API key in `~/.zshrc` (Personal API keys, project read).
- Approve the AWS Windows spend for the single M8 proof. About 4 of the earlier 60 approved minutes are left.

## Review

Independent plan review: reshape. All of its findings are folded in:

- Extend the required Windows job rather than adding a workflow.
- Use no test switches.
- Use a loopback pairing fixture rather than a fake phone on the live relay.
- Pass a macOS-staged T3 bundle to the Windows build.
- Move diagnostics and G12 to the front.
- Keep the AWS proof manual.

## Next safe action

M1: diagnostics and the unit tier on Windows, one PR.
