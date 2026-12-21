# Effortless Mac & Windows Onboarding [DRAFT]

Created: 2026-12-21
Updated: 2026-12-21
Base: origin/main (ea6120a06d)
Branch: t3/plan-effortless-desktop-onboarding
PRs: pending

Work-Outcome: Reduce Mac and Windows first-run onboarding to only the decisions and operating-system permissions that require the person (6 calm Mac steps with Full Disk Access up front; 5 calm Windows steps), perform all eligible preparation concurrently in the background, and reach a confirmed phone pairing and working first Ask Life answer without forcing users through optional sources, messaging bridges, historical imports, custom addresses, or completed model downloads.

## Objective

Make desktop onboarding feel like Life is already setting itself up while the person meets it:
- **Background everything eligible:** hardware/environment probes, provider installation, semantic model and speech preparation (where consented/eligible), and random `*.hostedbyme.app` web-address provisioning once the paired phone sends its proof.
- **Stop asking users to do work that belongs on Life's side:** put Mac Full Disk Access before `init` so Quit & Reopen happens once cleanly at the start instead of killing running services mid-flow; wire Windows Claude Code to a verified bundled shell so it never demands manual Git for Windows; prefill trustworthy local display names on Windows; remove manual `AddressStep` from first-run.
- **Spoon-feed every remaining unavoidable OS or OAuth moment:** minimize window-switching, keep one continuous stage with one question and one strongest action, and make deferred setup (sources, messaging bridges, historical range, encrypted backup, custom web address, iMessage automation) genuinely discoverable and resumable after pairing rather than buried.

## Target First-Run Flows

### Mac (6 calm steps)
1. **Welcome (`computer`)**: short introduction, setup reporting toggle, **Get started** — checks install location, capabilities, storage, existing setup, permissions, and available accounts in background.
2. **Full Disk Access (`full_disk_access`)**: offered before `init` (skipped automatically if already granted, with **Later** for cloud/voice-only users) — opens System Settings beside Life, explains Quit & Reopen, persists state, detects grant, and resumes cleanly without killing services or duplicating work.
3. **You (`you`)**: confirm editable name (optional email/phone behind disclosure); infers language and time zone locally. Includes compact always-on disclosure where appropriate (or surfaces before watcher applies holds) and inline Login Item approval only if macOS requires it.
4. **How Life thinks (`ai`)**: choose Claude, ChatGPT (Codex), or DeepSeek (memory-only disclosed up front with direct agent-account action) — initializes Life, installs chosen provider, reuses verified sessions, proves memory and agent capabilities independently (building on shared overview in `8da4b67b02`), and starts eligible background preparation.
5. **Connect your phone (`pair`)**: scan one QR code (with actual installation route if phone app is missing) — detects pairing, receives App Attest proof, and provisions a random `*.hostedbyme.app` address automatically with zero artificial wait.
6. **You're connected**: quiet confirmed state showing what works right now, where Life lives in the menu bar, and one next useful action (first relevant source connection or backup) + **Done**.

### Windows (5 calm steps, same browser setup page)
1. **Welcome (`computer`)**: opens immediately in one browser tab (not blocked on full integration reconciliation), explains Life lives in the system tray, runs checks concurrently.
2. **You (`you`)**: confirm locally suggested display name (never raw machine/directory name) or enter one; compact always-on disclosure explaining lid/sleep/battery consequences accurately (never claiming unavailable thermal sensing) before any `powercfg` hold runs.
3. **How Life thinks (`ai`)**: choose provider, complete authentication with bundled verified Git Bash (`CLAUDE_CODE_GIT_BASH_PATH`) scoped to Life's managed child environments (including embedded T3), verify memory and agent readiness independently.
4. **Connect your phone (`pair`)**: same QR pairing and automatic random web-address provisioning as Mac.
5. **You're connected**: confirmed capabilities, tray location, next useful action, **Done**; narrow actionable tray notifications for future computer handoffs.

### Deferred out of compulsory first-run (progressively offered after pairing, never buried)
- **Languages & speech (`langs`)**: infer suggestion; ask when speech is enabled or cloud processing requires consent.
- **Sources (`sources`)**: offered right after pairing with direct entry to the chosen source and consistent Google verification/Workspace disclosure on both platforms.
- **Messaging bridges (`messaging`)**: installed and configured only when the person chooses a messaging network.
- **Historical import (`far`)**: chosen when connecting a source so holding counts, cost, and duration are real.
- **Encrypted backup (`backup`)**: prominent post-connection action with verified repository-and-key readiness on both Mac and Windows.
- **Custom web address (`address`)**: Settings only (random address provisions automatically after phone proof).
- **Agent account administration (`agents`)**: inline repair when needed, otherwise Settings.
- **iMessage automation**: explicit feature activation with its separately approved live test.

## Exposure & Invariants

**Exposure:** **Strict** (touches authentication, provider credentials, setup reporting, power management, remote web-address provisioning, authority boundaries, protected data probes, and release packaging).

1. **Send & authority boundaries:** preserve every existing send boundary (`acts-and-sends.md`). Opening a setup pane grants no new authority; iMessage automation proof keeps its explicit tap; no new connector write or automatic send.
2. **Localhost & helper boundaries:** keep Windows setup on `127.0.0.1` with local key, validated `Host`/`Origin`, restricted commands, and zero remote assets; preserve the Mac helper boundary.
3. **Explicit consent:** preserve explicit cloud transcription consent, provider choice, spending limits, source enablement, and historical import approval. Never infer consent from an existing credential or account.
4. **Remote reachability & encryption:** preserve phone-token authority, App Attest verification, connector-off behavior, certificate checks, and end-to-end encryption.
5. **Setup reporting privacy:** keep setup reporting independently switchable, fixed events/outcomes only, zero account data/answers/QR/credentials; update `SECURITY.md` and welcome copy in the same PR when reporting end-of-flow changes (removing post-pair address selection).
6. **Layering:** keep business decisions and shared setup vocabulary in server/wire layers; platform adapters own OS interactions; Swift and browser views render verified state (`.claude/rules/one-way.md`).
7. **Embedded T3 boundary:** keep T3 as the single agent runtime; Life exposes verified capabilities, actionable failures, and existing account controls without building a second agent orchestration layer.
8. **Data preservation:** preserve existing valuable user data on reinstall/upgrade. No implicit reset, replay, migration, deletion, or credential copying. Any stored-data conversion requires separate approval.
9. **Doc & policy sync:** update `SECURITY.md`, `.claude/rules/acts-and-sends.md`, `docs/status-reads.md`, and product docs in the same milestone as any changed exposure.

## Ordered Milestones

Each milestone is an independently landable PR with focused synthetic tests, rendered evidence, and independent review for affected Strict boundaries.

- [ ] D1 · Separate first-run navigation from available setup pages
  - **Scope & files:** `apps/server/src/wire/settings/mac-step-catalog.ts`, `apps/mac/Sources/LifeAppCore/Setup.swift`, `apps/mac/Sources/LifeAppCore/SetupRules.swift`, `apps/mac/Sources/LifeApp/SetupSteps/SetupView.swift`, `apps/server/src/host/windows/setup/setup-state.js`, `apps/server/src/host/windows/setup/setup.js`, `apps/server/src/host/setup/setup-reporting.ts`.
  - **Details:** Keep one catalog of addressable setup pages while expressing first-run order separately from externally opened pages (Settings, tray, menu bar, phone handoffs). Derive progress from authoritative host state plus saved position, keeping initialization, provider readiness, and phone pairing as distinct facts (unknown helper answers remain unknown). Delete superseded navigation aliases and order-dependent continuation shims once both clients adopt the contract.
  - **Checks:** Bun `setup-state.test.ts`, `setup-state-pages.test.ts`, `setup-page.test.ts`, and `setup-reporting.test.ts`; Swift `SetupFlowTests` and `SetupProgressTests`; fresh, interrupted, completed, additional-pairing, external-page entry, obsolete saved position, and failed status read cases rendered on both clients.

- [ ] D2 · Put Mac Full Disk Access before initialization
  - **Scope & files:** `apps/server/src/host/setup/mac-access.ts`, `apps/server/src/host/status/app-answer.ts`, `apps/mac/Sources/LifeAppWire/HelperAnswers.swift`, `apps/mac/Sources/LifeApp/LifeApp.swift`, `apps/mac/Sources/LifeAppCore/Supervisor.swift`, `apps/mac/Sources/LifeAppCore/SetupSources.swift`, `apps/mac/Sources/LifeAppCore/SetupAI.swift`, `ComputerStep.swift`, `SetupView.swift`, `SetupRules.swift`, and setup persistence.
  - **Details:** Expose the read-only protected-file FDA probe directly through the Mac bootstrap answer (`life app`) without calling the broader access scan or waiting on `gateway`/`supervisor.integrations` (which is empty pre-`init`). Keep app relocation ahead of the probe. Show Full Disk Access immediately after Start when missing (skipping automatically if already granted, with **Later** available). Persist return position before opening System Settings; recheck on activation and relaunch; retain source-specific repair for later grants/revocations. Prevent fresh-install service activation and unnecessary voice provisioning before this decision while keeping configured installations untouched.
  - **Checks:** Bun tests for granted, missing, unreadable, and unavailable probes (no protected content leaked); Swift `SetupFlowTests`, `SetupSourcesTests`, and supervisor ordering tests proving zero `init` calls, supervised child starts, or provider sign-ins before the early FDA decision; signed packaged Mac test covering grant + Quit & Reopen, denial, Later, pre-existing grant, relocation, and later revocation (exactly one resumed window, no reopen loop, one `init`).

- [ ] D3 · Make Windows startup and bundled provider dependencies reliable
  - **Scope & files:** `apps/server/src/host/windows/supervise.ts`, `apps/server/src/host/windows/supervisor-loop.ts`, `apps/server/src/host/windows/setup-server.ts`, `apps/server/src/host/windows/children.ts`, `scripts/packaging/windows.ts`, `apps/server/src/core/helper-environment.ts`, `apps/server/src/agent-service/runtimes/t3/t3-server.ts`, `apps/server/src/host/setup/provider-sign-in.ts`.
  - **Details:** Open the Windows setup browser tab as soon as minimal authoritative startup state shows setup is needed, without blocking on full integration reconciliation. Recover cleanly from delayed reads, browser-launch failure, and unavailable setup server without duplicate tabs. Inspect the pinned MinGit archive in packaging, resolve and verify its actual Bash executable (upgrading to a pinned verified distribution if absent), and set `CLAUDE_CODE_GIT_BASH_PATH` strictly within Life's managed child environments (helper + embedded T3) without touching global user env vars.
  - **Checks:** Bun `supervise.test.ts`, `supervise-helpers.test.ts`, `children.test.ts`, `setup-server.test.ts`, `provider-sign-in.test.ts`, `paths.test.ts`, and `t3-server.test.ts` (slow reads, first-read failure + recovery, repeated activation, blocked browser launch, already configured host, negative `Origin`/`Host`/local-key/refused-command tests); clean Windows test (`scripts/e2e/windows-install.ps1`) with no system Git verifying packaged Bash runs, Claude reaches authentication, and T3 resolves the executable from a path with spaces.

- [ ] D4 · Simplify identity and make power an informed choice
  - **Scope & files:** `apps/server/src/host/setup/computer.ts`, `apps/server/src/host/commands/computer-command.ts`, `apps/server/src/host/windows/host-platform-windows.ts`, `apps/mac/Sources/LifeApp/SetupSteps/YouStep.swift`, `apps/mac/Sources/LifeAppCore/SetupYou.swift`, `apps/server/src/host/windows/setup/setup-steps.js`, `apps/server/src/host/windows/setup/setup-actions.js`, `apps/server/src/host/setup/init.ts`, `apps/server/src/host/platform/never-sleep.ts`, `apps/server/src/host/windows/power-windows.ts`, `apps/server/src/wire/settings/setting-rows.json`, `SetupPower.swift`, `PowerStep.swift`, and Windows setup settings writer.
  - **Details:** Suggest a trustworthy local display name on Windows (never raw hostname, account ID, or folder name); require only the name needed for `init`, tucking optional email/phone behind disclosure. Place the always-on decision before the first applicable watcher power action: persist the fresh-install choice through the settings writer before `never-sleep` applies any hold (fixing the current absent-setting-means-enabled silent `powercfg` mutation on Windows), preserve explicit saved choices, and describe lid/sleep/battery consequences accurately per platform (never promising thermal sensing on Windows where `isHot` is `false`). On Mac, prompt for admin grant only on affirmative choice and surface Login Item approval inline when `SMAppService` requires it.
  - **Checks:** Bun `computer`, `init`, `never-sleep`, and `power-windows.test.ts`; Swift identity, optional phone validation, power refusal, and Login Item approval tests; Windows local/domain/missing/non-Latin display name tests; assert zero `powercfg` mutations before decision, plus decline, accept, partial failure, low-battery, Quit, and uninstall restoration.

- [ ] D5 · Make AI selection prove the capabilities it promises
  - **Scope & files:** `apps/server/src/wire/settings/mac-step-catalog.ts`, `apps/server/src/host/settings/settings-gate.ts`, `apps/server/src/models/providers/codex-sign-in.ts`, `apps/server/src/host/setup/provider-sign-in.ts`, `apps/server/src/agent-service/runtimes/t3/t3-catalog.ts`, `SetupAI.swift`, `Setup+Codex.swift`, `Setup+Agents.swift`, `AIStep.swift`, `AgentsStep.swift`, and Windows `setup-steps.js`, `setup-actions.js`, `setup-handlers.js`, `setup-agents.js`.
  - **Details:** Build on `8da4b67b02`'s shared AI accounts overview to expose verified memory readiness and agent readiness independently. For Claude and ChatGPT, reuse verified eligible sessions and explain distinct auth contexts before any second Codex login becomes necessary while preserving private Codex homes and linking rules. For DeepSeek, disclose memory-only behavior and costs before activation and offer a direct agent-account action for Ask Life without silently switching providers or forcing a second subscription. Auto-return on browser auth completion with clean Cancel/Retry for timeouts or blocked popups.
  - **Checks:** Bun provider sign-in, Codex sign-in, settings-gate, and T3 catalog tests; Swift `SetupFlowTests` (cancel, existing session, failed agent readiness, switching accounts); Windows rendered auth, blocked popup, callback timeout, and reload-during-sign-in tests; independent memory-ok/agent-down and inverse cases; authenticated Ask Life end-to-end check on each supported desktop platform.

- [ ] D6 · Pair first and provision the web address automatically
  - **Scope & files:** `apps/server/src/host/http/web-address.ts`, `apps/server/src/host/http/web-address-rules.ts`, `apps/mac/Sources/LifeAppCore/SetupPair.swift`, `apps/mac/Sources/LifeAppCore/Setup.swift`, `PairStep.swift`, `AddressStep.swift`, Windows `setup.js`, `setup-state.js`, `setup-steps.js`, `setup-actions.js`, `apps/server/src/host/setup/setup-reporting.ts`, `SECURITY.md`.
  - **Details:** Remove `address` from first-run navigation. Trigger existing random-name generation and registration immediately when valid phone App Attest proof arrives and no explicit choice exists, removing the superseded one-hour initial-choice wait. Keep custom naming in Settings, preserve existing registered names, pending changes, proof refusal handling, renewal, and transparency checks. Remove Mac pairing's dependency on an address read so pairing confirmation and remote reachability are distinct facts. Replace Mac's silent 3-second window disappearance with a clear confirmed state; keep *Pair later* explicitly incomplete and resumable; align setup reporting end-of-flow and `SECURITY.md` disclosure on both platforms.
  - **Checks:** Bun address rules, registration, setup-reporting, and Windows setup-state tests; Swift pairing tests (QR expiry, existing phone, repeated confirmation, transient address failure); prove zero registration before phone proof or with connector off and zero duplicate registration on repeated proof; cover invalid proof, delayed proof, relay outage, cert failure, and preserved custom name; render paired-while-provisioning state with zero second QR and no false remote-ready claim.

- [ ] D7 · Start eligible background preparation immediately
  - **Scope & files:** `apps/server/src/host/watcher/watch-jobs.ts`, `apps/server/src/host/processes/embedder-model.ts`, `apps/server/src/host/processes/voice.ts`, `apps/server/src/host/setup/setup-languages.ts`, `apps/server/src/host/windows/setup-server.ts`, `apps/server/src/host/windows/speech-windows.ts`, `SetupLanguages.swift`, `LangsStep.swift`, Windows speech controls, `SECURITY.md`.
  - **Details:** Trigger Mac semantic-model download as soon as the installation becomes eligible instead of waiting for phone pairing + next 10-minute watcher tick (keeping watcher for reconciliation, lock safety, digest verification, and cancellation, and updating `SECURITY.md` timing disclosure in the same PR). Do not enable semantic-model downloads on Windows until a working Windows consumer exists. Start local speech preparation as soon as language and local processing choice is established while keeping explicit cloud consent and letting pairing proceed concurrently. Read `apps/voice-server/AGENTS.md` before any voice-pipeline edit.
  - **Checks:** Bun watcher, `embedder-model`, `voice`, and `speech-windows` tests; Swift language/capability/cancellation tests; assert single download under concurrent startup + watcher execution; test offline, interruption, low disk space, corrupted file, digest mismatch, cancellation, restart, disabled semantic search (zero download), unselected Windows speech (zero download), and unsupported local speech never silently enabling cloud; exercise real Ask Life while preparation continues.

- [ ] D8 · Move optional connections into progressive setup
  - **Scope & files:** `apps/server/src/wire/settings/mac-step-catalog.ts`, `SetupSources.swift`, `SetupMessaging.swift`, `SetupFar.swift`, `SetupBackup.swift`, `SourcesStep.swift`, `MessagingStep.swift`, `FarStep.swift`, `BackupStep.swift`, `apps/server/src/host/setup/mac-steps.ts`, `apps/server/src/host/setup/connect-google.ts`, Windows `setup.js`, `setup-actions.js`, `setup-steps.js`, `setup-whatsapp.js`, `apps/server/src/host/night/backfill.ts`, and relevant phone Settings entry points.
  - **Details:** Remove optional pages (`sources`, `messaging`, `far`, `backup`, `langs`) from compulsory first-run while keeping direct entry from phone Settings, menu bar, tray, and the post-pair "You're connected" next-action card. Keep Google OAuth, Synapse/bridge installation, Telegram API keys, WhatsApp sign-in, and iMessage automation scoped to their selected feature. Surface Google verification/Workspace restrictions consistently on both Mac and Windows. Require explicit historical range before backfill. Verify Windows backup readiness via actual repository-and-key validation matching Mac instead of settings presence alone.
  - **Checks:** Bun setup-page, integration, Google connection, messaging, backfill, backup, and command-allowlist tests; Swift `SetupSourcesTests` and `SetupFlowTests`; prove first-run completion triggers zero unsolicited bridge downloads, automation tests, sends, or historical imports; test refused Google scopes, Workspace block, cancel, and return; test Windows backup with missing key vs inaccessible repo vs valid repo; render every deferred page from its real external entry point.

- [ ] D9 · Finish the handoff and prove the complete experience
  - **Scope & files:** `apps/mac/Sources/LifeApp/SetupWindow.swift`, `apps/mac/Sources/LifeApp/MenuBar.swift`, `apps/mac/Sources/LifeApp/SetupSteps/SetupView.swift`, `apps/server/src/host/windows/tray.ps1`, `apps/server/src/host/windows/supervise.ts`, `apps/server/src/host/windows/setup/setup.css`, `apps/server/src/host/windows/setup/setup.js`, `apps/server/src/host/setup/mac-steps.ts`, `apps/server/src/core/platform.ts`, `scripts/e2e/packaged-onboarding.ts`, `scripts/e2e/windows-setup.ts`, `scripts/e2e/windows-install.ps1`, `scripts/e2e/windows-ask-life.ts`.
  - **Details:** Add narrowly scoped actionable Windows tray notifications for computer setup handoffs in `tray.ps1` (avoiding unrelated report spam via broad `platform.ts` changes). Build the calm "You're connected" closing state on both platforms showing what is ready, where Life lives (menu bar / system tray), and the single most useful next action, matching Life's visual aesthetic (`.claude/skills/life-design/SKILL.md`), light/dark support, keyboard navigation, accessibility, and reduced motion.
  - **Checks:** Bun `tray.test.ts`, `supervise.test.ts`, setup-page, and handoff tests; Swift setup window/navigation tests; packaged Mac + Windows E2E journeys across fresh, interrupted, restored, already-paired, and deliberately unpaired installations; rendered visual evidence across all steps plus observed metrics (launch-to-first-action, launch-to-pair, pair-to-first-answer, user interventions, window switches, background work still running at first answer).

## Explicitly Separated / External Items

| Item | Agent-Executable Work | External Dependency |
|---|---|---|
| Windows code signing | Signing integration, package verification, and release checks | EV/Trusted Signing certificate acquisition & org verification |
| Google OAuth verification | Consistent disclosure, scope handling, callback recovery | Google production app approval & Workspace admin policies |
| Phone app distribution | Configured install link/QR & pairing persistence across install | Active TestFlight invite or public App Store release |
| OS permission grants | Open exact pane, explain action, detect grant, resume cleanly | User OS approval / Touch ID / admin password |
| Provider subscriptions | Detect eligible accounts, install tools, guide auth | Third-party account ownership & billing |
| Live App Attest proof | Registration, refusal, and recovery implementation + tests | Supported physical iPhone, signed build, live external services |

## Review History

- **Draft (`t3/plan-effortless-desktop-onboarding`, authored from Hydrogen forensic audit + Astra opinion):** Ready for Claude Fable 5.2 independent plan review.

## Next Safe Action

Run independent plan review with **Claude Fable 5.2** against this committed plan and live `origin/main` (`ea6120a06d`), fold any blockers until `Plan: passes`, then present Astra's opinion and the approved plan to the owner before starting code execution.
