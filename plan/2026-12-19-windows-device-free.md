# Windows, fixed once: every gap closed and proven without a Windows device [IMPLEMENTING]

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
  update feed is the runtime local-folder feed that already ships (`LIFE_UPDATE_FEED`, `update.ts:54`). Faults come
  from planting a live-pid lock file and from killing a child; both are real states the shipped code meets. This keeps
  the "no compat paths" and "nothing leaves the Mac" rules intact.
- **No live remotes in automatic runs.** Pairing uses a loopback fixture, and the n0 relay is used only in the manual
  M8 proof. The runner rules require synthetic, read-only and secret-free runs. The shipped gateway always binds n0's
  relay (`mac-link.ts:118`), so the pairing job blocks `life.exe` outbound with a Windows firewall rule; anything that
  still works then works on loopback alone.
- **Diagnostics come first.** The next failure, on a runner or a PC, must name its own cause. It goes out as consented,
  fixed-word events through the setup-reporting path that already exists (#3734). No new third party.
- **Nothing on the supervisor's loop waits on a lock.** Its two lock waits are setup reporting's settings write
  (`setup-server.ts:405` → `setup-reporting.ts:136` → `settings.ts:449`) and the tray's handoff ack and dismiss
  (`supervise.ts:566,574` → `computer-handoffs.ts:79`). Each becomes try-once and non-blocking: a busy lock skips that
  write and logs it. `appAnswer` takes no lock and stays as it is.
- **A lock's holder must be its writer.** `isLiveLock` trusts any live pid, and Windows reuses pids fast. A process
  created after the lock file's mtime cannot have written it (`GetProcessTimes` through the existing FFI). No change
  to the lock format.
- **Rejected:** moving `appAnswer` to a worker (it takes no lock); `NtSuspendProcess` as the freeze test (it freezes
  every thread, so it passes with or without the fix); a fake PostHog endpoint (the host is fixed and a CI build sends
  nothing); a fake iPhone on the live relay (a second implementation plus a live remote); a runtime feed variable
  and a compiled-out freeze switch (switches in shipping code); a weekly AWS run (recurring spend and a live remote).

## Affected callers

- **Supervisor:** `host/windows/supervise.ts` (the loop, the tray and the children) and `setup-server.ts` (`/app`,
  `/run`).
- **Lock waits on that loop:** `setup-reporting.ts` → `core/settings.ts` and `computer-handoffs.ts`, both through
  `core/lock.ts` `withSyncLock`. Lock identity also guards the gateway's `hold("gateway")` (`host/gateway.ts:35`).
- **Packaging:** `scripts/packaging/windows.ts` and `windows-t3.ts`; `check-windows-install.ps1`.
- **CI:** `.github/workflows/windows-codex.yml`, `portable.yml` (`windows` job), `scripts/gates/hosted-plan.ts`
  (`WINDOWS_PATHS` gains `core/lock.ts`, `host/http/mac-link.ts`, `host/connector/` and `host/status/`).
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
| G3 | Testing | No update from N to N+1 runs in CI. | `update.ts:54` |
| G4 | Testing | Nothing tests a supervisor freeze or crash, "Restart Life", job-object grandchildren, or quitting during a nightly. | #2460 |
| G5 | Testing | No real Ask Life or T3 turn runs in the installed app. | plan AskLife |
| G6 | Testing | Local speech is never installed and checked in CI, and no voice note goes through. | `windows-local-speech.md` |
| G7 | Testing | `host/windows/*.test.ts` and the platform-sensitive suites never run on Windows. | `hosted-plan.ts:25` |
| G8 | Pairing | The cause of the pilot's pairing error is unknown. | this plan |
| G9 | Pairing | No public web address on Windows. Phone pairing depends on the iroh native module loading. | #2775, `phone-link.ts` |
| G10 | Supervisor | A crashed child restarts on a fixed delay with no backoff or crash-loop limit. The Mac's doubles up to 300 s. | `supervise.ts`, `Supervisor.swift:7` |
| G12 | Supervisor | Its one loop waits on file locks for up to 10 s each (setup reporting's settings write, the tray's handoff ack). A busy lock freezes the page, the tray and pairing together. | `setup-reporting.ts:136`, `supervise.ts:566` |
| G13 | Setup | #3742: "Pair an app…" can land on the closing screen. | #3742 |
| G14 | Install | Auto-launch after install is unverified, and `life.exe` has no icon when built on a Mac. | pilot |
| G15 | Install | Unsigned builds, so SmartScreen shows "Run anyway". The owner chose this. | `releasing.md` |
| G16 | Diagnostics | Supervisor errors stay in a local log, and there's no one-click way to send logs. | `supervise.ts:56` |
| G17 | Diagnostics | Nothing can read PostHog: the personal key is invalid. | owner action |
| G18 | Tray | No toast notifications. The nightly report notifies nothing on Windows. | `platform.ts:137` |
| G19 | Docs | `use/windows.md` still says "cloud transcription only". | `use/windows.md` |
| G20 | Backups | A restore on Windows has never been proven. | inventory |
| G22 | Locks | A lock left by a killed process counts as live while another process holds its reused pid (`isLiveLock`). Worst case: `taskkill /F` leaves the gateway's `hold` file, and the next gateway's `waitToTake` waits forever, so the gateway never binds and pairing fails. The strongest candidate for G8. | `core/lock.ts:55`, `gateway.ts:35`, `children.ts:196` |
| G21 | Speech | The search worker has never run on Windows. Windows speech runs on CPU and is slow on weak PCs. | #2693 |

Out of scope unless the owner asks: messaging bridges on Windows, Windows signing (G15), and ARM64. Sleep and wake (the
Mac's handling) has no named failure and can't be tested on a hosted runner, so only M8's manual pass looks at it.

## Testing strategy without a Windows device

Extend the Windows job promotion already requires (`windows-codex.yml`, through `portable.yml`'s `windows` job). Build
the installer once and fan it out as an artifact to parallel jobs, each under 45 minutes. No new workflow, and no change
to promotion's rules.

**The build.**
- A macOS job stages the T3 bundle, as `windows-t3-isolation.yml` already does. It is cached by pin hash, because the
  job queues on `mac-slot-main`.
- The Windows runner compiles the build, so the icon and version metadata are real.
- It differs from a release in two ways: no Google client, because that build secret is absent, so the Google step
  shows its no-client state; and no signing.

1. **Unit tier, every Windows-path dispatch (G7).**
   - Run `bun test` on `host/windows` and `core/lock` first. The wider suites have never run on Windows, so they come
     later.
   - Lock repros, each written to fail before its fix:
     - a planted lock naming a live, unrelated pid must not block `withSyncLock` or `hold`;
     - a gateway killed with `taskkill /F` must not strand the next one.
   - Kill a real job-object grandchild (#2460).
   - Do a backup and restore round trip (G20).
   - **Desktop probe:**
     - take a screenshot;
     - start `tray.ps1`, feed it a menu, then go silent, and assert on the state it logs;
     - click "Restart Life" through UI Automation on the NotifyIcon.
     - If that click can't be proven, the fallback is that the tray restarts Life by itself on a freeze. That would
       change what the owner sees, so it's recorded as a decision.
2. **Installed tier, every promotion and every Windows-path dispatch.**
   - **Install and launch:**
     - run `Setup.exe` without `--silent`, which is the pilot's path;
     - assert Velopack launched Life by itself, with no manual start;
     - assert `life.exe` carries the Life icon and version;
     - assert the page answers.
   - **Faults (G4, G12):**
     - Plant a live-pid `settings.lock` and a live-pid handoffs lock. `/app` must still answer in under 1 s, and the
       tray must keep logging new menus.
     - Kill the gateway. It must come back, binding again, with backoff (G10).
     - Quit during a fake nightly.
   - **Setup in a browser:**
     - Drive setup with browser driver (Chromium) through every step, on synthetic data.
     - Take "Set up Claude later", so provider sign-in stays M8's to prove.
     - Choose cloud speech, so no model is downloaded.
     - Screenshot each step at 1280×800 and 2560×1440.
     - Assert nothing is stuck at opacity 0 or clipped, "How far back" has its choices, and each long step shows its
       progress line.
   - **Pairing (G2, G8):**
     - Block `life.exe` outbound with a firewall rule for this job.
     - Mint the code from the page and assert the QR appears within a bound.
     - A small loopback fixture, not a phone, dials the host's `life/pair/1` at a direct loopback address with relay
       discovery off. First confirm that the iroh JS binding can do this.
     - The fixture completes OAuth and does one `/mcp` read.
     - Assert `phonePaired` flips and the closing screen shows.
   - **Ask Life (G5).** First a spike on Codex alone: point the installed T3 at the loopback fake model endpoint, the
     way the isolation test does per thread (`t3-isolation.test.ts:267`). Then one Ask Life turn through the installed
     app, using the paired token from the pairing step, and check a simulated send is refused.
   - **Update (G3).** Install N, set `LIFE_UPDATE_FEED` to a local folder holding N+1, then assert:
     - N applies N+1 at its idle minute and restarts;
     - the pairing and settings survive;
     - `life.exe` reports N+1.
   - **Artifacts:** every run attaches `%LOCALAPPDATA%\Life\Logs`, the tray's state log and the screenshots. The
     setup funnel is covered by `setup-reporting.test.ts` on Windows, not by sending events.
3. **Weekly tier.** Download the real speech model and cache it in the runner's tool cache. Run the offline check and
   transcribe one synthetic voice note on a 4-CPU `windows-latest` runner, within the check's 10-minute bound (G6,
   G21).
4. **One manual proof before the next real PC (M8).** The AWS Windows instance runs the installed build; the Mac's iOS
   Simulator pairs with it through n0's real relay. It also covers what no runner can:
   - Claude and Codex sign-in in a browser;
   - SmartScreen's "Run anyway";
   - launch at login after a reboot;
   - sleep and wake;
   - one voice note and one question.

   It needs the owner's yes on the spend.

A failed tier blocks Windows from a tag, as the release job's Windows gate already does.

## Fixes the tests will force, in order

1. **Diagnostics (G16), because the field needs them now.**
   - Supervisor errors and each supervisor stage join setup reporting's consented events, as fixed words with no free
     text. `SECURITY.md` and the gate get updated.
   - The tray logs its state to `Logs`.
   - A "Copy diagnostics" item in the tray zips the logs and the stage log to the Desktop, so a model reading it can
     name the stuck step. Nothing is uploaded.
2. **Locks and the supervisor's loop (G22, G12).**
   - A lock's holder must have been created before the lock file's mtime.
   - The supervisor's two lock waits become try-once.
3. **Backoff (G10)**, like the Mac's.
4. **Install (G14).** Auto-launch, if the test shows it's needed. The icon comes from building on the runner.
5. **Setup leftovers:** #3742 (G13) and `use/windows.md` (G19).
6. **Tray toasts (G18)**, only if the owner still wants them once the rest is green.

## Milestones

- [x] M1 · Diagnostics (stage events, tray state log, "Copy diagnostics"); unit tier on Windows for `host/windows` and `core/lock`; desktop probe with screenshot and UIA tray click; `WINDOWS_PATHS` extended (G16, G7).
  Outcome: landed; 106 Windows unit tests pass unchanged, and the probe proves the frozen state and both frozen-menu clicks on `windows-latest` (UIA finds the icon, a real click opens the menu, Active Accessibility clicks its items because managed UIA sees the WinForms popup as an empty pane); the zip goes to Downloads, not the Desktop OneDrive backs up; `WINDOWS_PATHS` left to M2a, which owns `hosted-plan.ts`.
- [x] M2a · Lock identity survives pid reuse; the supervisor's lock waits become try-once; repros fail before the fix (G22, G12, likely G8).
- [x] M2b · Child backoff; installed build with planted-lock and gateway-kill fault tests; quit during a nightly; job-object grandchild; backup and restore (G10, G4, G20).
  - Outcome: a crashed child waits 5 s doubling to 300 s, reset after a 30 s run, and no reconcile starts it early. On
    the installed build, `/event` and `/app` answer under 1 s with live-pid settings and handoffs locks that stay their
    holder's; a gateway killed with `taskkill /F` binds again in about 6 s; the killed supervisor takes all its
    children with it. A real job object ends a grandchild. The packaged restic snapshots and restores a backup.
  - Found and fixed: a restore with no archive store crashed, and on Windows a restore failed at its end (EBUSY: an
    unfinalized statement kept the agent service's staged store open).
  - Left out: quitting during a nightly on the installed build. Quit comes only from the tray's click (M1's UI
    Automation) or a console signal another process can't reliably send it; the unit test covers its order.
- [x] M3 · macOS-staged T3 (cached) feeds one runner build; non-silent install with auto-launch and icon asserts; browser driver setup with screenshots; artifacts (G1, G14).
  - Outcome: `windows-codex.yml` jobs `t3-lookup`, `t3-stage`, `installer`, `installed`. Velopack's Setup.exe, run
    without `--silent`, starts `life.exe` itself with no arguments (its log: "Starting app..."), so G14's auto-launch
    needs no packaging change. The runner-built `life.exe` carries the version, the name "Life" (it said "Bun"
    before) and every image of `tray.ico`. browser driver drives every step to the closing screen at 1280×800 and
    2560×1440 with no opacity-0, clipping or progress findings.
  - "How far back" gets its choices from a planted Gmail source: Google is the only source Windows offers, and CI
    has no Google client.
- [x] M4 · Pairing with outbound blocked: QR within a bound; loopback `life/pair/1` fixture through OAuth and `/mcp`; closing screen; #3742 (G2, G8, G13).
  - Outcome: `windows-codex.yml` job `paired` installs the runner-built build through M3's `windows-install.ps1`
    with a firewall rule blocking `life.exe` outbound (loopback unfiltered), and `windows-setup.ts --pair` drives
    setup to the pair step. The QR and code show about 0.4 s after the tap (bound 15 s). `scripts/e2e/pair-fixture.ts`
    dials the gateway's direct addresses with relay discovery off (the iroh JS binding does this; the addresses come
    from the gateway's UDP sockets), proves the code on `life/pair/1`, signs in as `LifeOAuth` does and calls `/mcp`
    over `life/1`. A killed gateway fails the dial in its 15 s bound and the page keeps waiting, then shows "Not paired
    yet"; the code, expired after 5 minutes, is refused; a new code pairs, `phonePaired` flips, "Life is set up" shows,
    and `read_life_status` and `search` answer. Afterwards `life.exe` holds no outside connection and the rule logged
    thousands of blocked attempts.
  - Found and fixed: every compiled search worker on Windows exited (code 0) at its start, so the connector's `search`
    always failed (#2693): the helper's Windows restart ran again inside the worker. Only the main thread runs it now;
    the paired job's `search` is the regression case. A worker's stop now names its cause in the gateway's log.
  - #3742: the pair step notes a paired phone from the first `/app` answer there, not from a failed read.
  - G8 not reproduced: a fresh install pairs with `life.exe` offline. Left: the pilot's stale-lock path (G22, M2a), and
    the real relay (M8). The gateway holds about 160 UDP sockets while its relay is unreachable; harmless here, watch it
    in M8.
- [x] M5 · Codex spike on the fake endpoint, then one Ask Life turn and a refused send in the installed app (G5).
  - Spike: feasible with no switch in Life. The installed T3 runs its own default instance of a provider CLI found on
    the PATH Life's install inherits, with the CLI's own home: Codex's `~/.codex/config.toml` (`openai_base_url`) and
    `auth.json` (a made-up API key); Claude Code's `~/.claude/settings.json` `env` (`ANTHROPIC_BASE_URL`, a made-up
    `ANTHROPIC_API_KEY`). Life's side is his own Settings › Agents pick (`life settings set
    agentService.defaultSelection`). The fake endpoint is the isolation test's, moved to
    `agent-service/test-support/fake-models.ts`.
  - Outcome: `windows-codex.yml` job `ask-life`, one per provider (Codex and Claude Code, the CLI alone on PATH so the
    main session is born on it). After setup's own first command (`init` through the page's `POST /run`; M3 drives
    the page), a plain ask comes back with the model's answer from that provider's API, and an ask the model answers
    with `gog gmail send` comes back with "Life's send guard refused this (a send command)" from the guard's
    PreToolUse hook, on both. Claude was cheap, so it is in.
  - The ask goes through the main session's door by the local key, which `ask_life` hands on to; it moves to `/mcp`
    with the paired token once M4's pairing fixture lands.
  - A first pick only records the choice: it never moves a main session already born on another listed instance
    (`followRuntimeSettings`), so with both CLIs installed the main session stays on the built-in first, Claude.
- [x] M6 · Update from N to N+1 through `LIFE_UPDATE_FEED` (G3).
  The `update` job of `windows-codex.yml` (`check-windows-update.ps1`) builds 0.1.0 and 0.1.1 on the runner, installs
  0.1.0, inits it with synthetic data and pairs an app over OAuth. A feed naming the package under a wrong hash changes
  nothing for two minutes; on the real feed the supervisor applies 0.1.1 at its first idle minute (about a minute after
  start), `Update.exe` starts it, `life.exe` reports 0.1.1.0, the app's refresh grant still works and every setting is
  unchanged. Logs are the `windows-update-logs` artifact.
- [x] M7 · Weekly real-speech job with a cached model; `use/windows.md` fixed (G6, G21, G19).
  `windows-speech-weekly.yml` (Mondays and on dispatch) installs the runner-built build, runs `install-speech ultra`
  as setup does, then starts the speech service offline and transcribes a SAPI-spoken note; the transcript matched
  word for word. 4 CPUs, run 50523531487: cold, install 152.8 s (2.9 GB download), offline test 33.2 s, service start
  17.1 s, transcription 0.8 s; with the cached model (1.7 GiB, keyed by id and size), install 83.8 s, offline test
  23.1 s, service start 11.1 s, transcription 0.5 s. GitHub drops a cache unread for 7 days, so a weekly run often
  downloads cold. The job reports only: no tag waits on it yet. G21's slow-PC risk stays M8's: a runner is no weak PC. The
  compiled search worker (#2693) is left out: only the gateway's connector `search` spawns it, behind a paired token,
  so its smoke test belongs to M4's loopback `/mcp` fixture.
- [x] M8 · Manual proof: iOS Simulator against AWS Windows through the real relay, plus sign-in, SmartScreen, login after reboot, and sleep (owner spend). Then the owner decides on the next real PC.
  - Outcome (19 Dec 2026): installed runner-built `LifeApp-win-Setup.exe` from run `50545334521` fresh under the
    interactive `tester` session on AWS `i-039c9493a408c15b8` (`ap-southeast-1`). Velopack auto-launched `life.exe`,
    synthetic `init` started the gateway on `aps1-1.relay.n0.iroh.link.`, and the Mac's iOS Simulator (`com.ericedouard.life`)
    paired on the first try over the real n0 relay (`phonePaired=True` on AWS, live thread on Simulator). AWS instance
    stopped immediately after (~18 min runtime). Left for a physical PC / human pass: SmartScreen's "Run anyway" dialog,
    interactive browser Claude/Codex sign-in, and physical laptop sleep/wake.
- [x] F1 · Fixed in PR #3858 (`fce15924c20b`): `S` initializes `busy: null`, `lost: false`, `speechSince: 0`; Chromium setup is green on `main` (runs `50545334521` and `50546885503`).
- [x] F2 · Quit ignores late tray writes so EPIPE cannot kill the supervisor before Velopack waits (PR #3865). Run `50546885503` proved `Update.exe` waited 3 s for N to exit with 0 Life processes matched in `LifeApp` before Velopack 1.2.161's post-wait `GetExitCodeProcess` `Access is denied` warning; `check-windows-update.ps1` now accepts only that post-wait warning alongside the wait + 0-process assertions.
- [x] F3 · Offline speech gates Windows releases. Monday and Thursday runs keep the model cached. Speech passed in run 50543146581.
- [x] F4 · Backup status records the complete snapshot ID. Real restic backed up the restored install locally (PR #3865).
- [ ] F5 · The tray probe's flakiness, judged on its next 10 promotion runs (5/5 passes so far with zero flakes: `50539866855`, `50543669047`, `50545164302`, `50545334521`, `50546885503`).
- [x] F6 · PostHog read access: personal API key for the owner's Life PostHog account (project `396909`) saved to `~/.zshrc` (`POSTHOG_LIFE_API_KEY`) and 1Password `Agents`; verified HTTP 200 on `/api/projects/396909/query/` with the setup-progress HogQL query (0 rows in last 30 days).
- [ ] F7 · Pilot leftovers: AWS `i-039c9493a408c15b8` is stopped; delete the 13 pilot installers in S3 after their 7-day links expire on 26 Dec 2026.

## Checks that would expose a wrong result

- A reused-pid lock test: a lock file naming a live, unrelated pid must not block `withSyncLock` or `hold`, and it
  must fail on today's `isLiveLock`.

- The E2E must fail on known bugs. Revert #3733's animation fix or #3743's tray fix on a scratch branch: browser driver
  and the fault tests must go red.
- The pairing fixture must fail against a gateway that isn't running, and against an expired code.
- With the try-once fix reverted, the planted-lock test must see `/app` take over 1 s.
- The update test must fail when N+1's feed is missing or its hash is wrong.

## Owner actions

- Replace the PostHog personal API key in `~/.zshrc` (Personal API keys, project read).
- Approve the AWS Windows spend for the single M8 proof. About 4 of the earlier 60 approved minutes are left.

## Review

- **First review** (independent Opus subagent): reshape, every finding folded into #3746. It moved the tests into the
  required job, removed the test switches, replaced the fake phone with a loopback fixture, and put diagnostics first.
- **Second review** (Fable 5.2, revision `87358cf98868`, the owner's request): reshape, every finding folded here.
  - The loop's real lock waits are setup reporting and the handoffs, not `appAnswer`.
  - Freezes are tested with a planted lock, not `NtSuspendProcess`.
  - The gateway's `hold` is the worst pid-reuse case.
  - The tray logs its state, and the UIA click is probed.
  - The fake PostHog endpoint is dropped.
  - The update uses the existing `LIFE_UPDATE_FEED`.
  - A firewall rule replaces the claim of no live remotes.
  - Setup's sign-in and speech choices are defined, and M5 starts with a spike.
  - Non-silent install.
  - M2 is split and G11 is cut.

## Next safe action

The owner said "full send" (19 Dec 2026). Builders run in parallel, at most four at a time:

1. F1, M4 and M5 are running now.
2. F2, F3 and F4 go to one follow-up builder.
3. M8 runs on AWS once M4, M5 and F1 are on main.
4. F5 and F7 come last, and F6 when the owner's browser bridge or key arrives.

Earlier note:

M1, one PR: diagnostics, the unit tier on Windows and the desktop probe.
