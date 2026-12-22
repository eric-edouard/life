# Continuous Updates, Stored-Data Migrations, and Phone-First Update UX [IMPLEMENTING]

Created: 2026-12-22
Updated: 2026-12-22
Branch: t3/host-data-migration-playbook
Base: 92c30be486
Revision: 5 — **Astra verdict: `Plan: passes`**, Owner approved all 3 scope items + prompt changes + unified strict/unhobbled data-shape gating ("full send, each phase gets its own Astra review")

## Goal

Give Life a permanent, continuous upgrade architecture across macOS (`Life.app`), Windows (`life.exe`), iOS, Voice Server, Embedded T3, and backups so any user can upgrade continuously across versions (including skipping releases, updating phone and computer out of order, and restoring older backups) with:

- Zero runtime compatibility shims in business logic or readers (fresh installs and upgraded installs run identical code).
- Write-boundary-aware recovery so no slow or interrupted migration is ever overwritten by an older executable.
- A phone-first, spoon-fed update experience where the user can tap **Update** on their iPhone, put it away, and come back to a working Life without touching their computer — with unmistakable live progress and zero dead/stuck screens.

## Revision 4 Changelog (from Astra Round-3 review)

1. **Eliminated phone-first disconnect risk in two-device ordering:** Never instruct the user to update the iPhone first unless either (a) the running host already requires a newer phone (`PhoneVersionFit.updatePhone`), or (b) authenticated release metadata (`targetPhoneProtocolRange`, never unauthenticated `pilot-ios.json`) proves the new iPhone overlaps the running host's `Life-Protocol`. When `targetPhoneProtocolRange` is absent or unknown, fall back safely to **computer first**: the running host accepts the update on the current protocol, updates autonomously, and keeps `GET /host-update` readable across breaking protocol generations (`docs/releasing.md:417`) so the phone confirms completion and immediately advances to Step 2 ("Update this iPhone to reconnect").

## Revision 3 Changelog (from Astra Round-2 review)

1. **Milestone ordering fixed:** Moved write-boundary-aware recovery + continuous minimal gateway ahead of startup admission, and kept `convertFlash` in place until startup admission lands so no intermediate state breaks historical settings or exposes converted data to unguarded rollback.
2. **Continuous minimal gateway during migration:** The authenticated minimal gateway starts *before* preflight/migration, stays reachable throughout `Preflight → Migrating → Verifying` (so the phone receives real live migration progress with zero blackout), and promotes cleanly to full connector serving once verified (or stays in diagnostic mode on failure).
3. **Diagnostic permissions & `SECURITY.md` contract alignment:** Preserved `updateChecks` opt-out independently of strict `settings.json` parsing (failing closed for remote lookups and `POST` actions whenever `updateChecks` is `false` or unknown, returning `Life-Protocol` alone). Bound `skip` strictly to a fresh host-issued `offerId` / `recoveryOfferId` (never a phone-supplied `target`). Listed the expanded `/host-update` contract (`check`, `retry`, `skip`, progress/diagnostic fields, and retrying a failed target) as an explicit Owner Approval + `SECURITY.md` update requirement.
4. **Authenticated `targetProtocolRange` for two-device ordering:** Added `targetProtocolRange` (from authenticated release metadata) to `/host-update` so the phone deterministically knows whether updating the computer first preserves connectivity, with explicit fallback rules when unknown or incompatible.

## Revision 2 Changelog (from Astra Round-1 review)

1. **Write-boundary-aware recovery transaction:** Extended existing Mac (`MacRecovery`) and Windows (`windows-recovery.ts` / `recover-update.ps1`) recovery transactions with explicit durable write-boundary handoff (`Prepared → Installing → Preflight → Migrating → Verifying → Complete | Repair needed`) so 90s/10m validation timeouts never roll an older binary back over newly converted data.
2. **Layer-clean startup admission (no universal writer):** Preserved `scripts/gates/imports.test.ts` (nothing outside `agent-service/` imports `agent-service/`). One exclusive host bootstrap admission barrier precedes settings reads, `readInfo()`, setup reconciliation, and worker launches, delegating each store's conversion to its existing owner (including an explicit migration-only command for `agent-service` with mandatory final schema validation).
3. **Staged restore migration + export exclusions:** Moved restore migrations *inside* staging before `rehomeRestoredAgentServiceNotes()` (`store-copies.ts`) and before publishing live directories; excluded `host-update/`, executable backups, migration snapshots, and diagnostic state from both future exports and restores of older exports.
4. **Closed-enum wire safety & single status publisher:** Kept `/host-update`'s `phase` closed enum unchanged for older iPhones; added open-ended optional refinement fields (`attemptId`, `stage`, `startedAt`, `stageAt`, `progress`, `reason`, `requiredBytes`, `dataState`, `capabilities`, `recoveryOfferId`) and capability-gated `POST` actions (`check`, `retry`) routed through the single active status publisher per attempt.
5. **Ponytail trims:** Cut stepping-stone epoch compaction, automatic overnight updates, and automatic whole-installation data rollback from initial scope. Kept all forward steps until history cost actually justifies stepping-stones; chose forward recovery after the first durable write.
6. **Honest bootstrap & trust boundaries:** Explicitly documented the one-time desktop update needed for existing installs to acquire remote-update capability; bound recovery eligibility metadata to signed bundles / independently authenticated release metadata rather than unauthenticated appcast tags or same-feed hashes.
7. **Full Phone-First UX Spec:** Adopted Astra's complete UX design (one update, one place, one next action; Inbox + Settings entry points; shared `PageShell` via `OutsideThread.swift`; coordinated two-device flow; honest restart/reconnect handling; verified recovery copy).

---

## Part 1. Continuous Architecture & Migration Strategy

### 1. Core Principles

- **Strict runtime, boundary migrations:** Runtime code parses ONLY the current schema (zero `if (v1)` compatibility branches in readers or business logic). Conversions happen strictly at two boundaries: **host startup admission** and **staged backup restore**.
- **Forward recovery after the first durable write:** Before any durable user file is mutated (`Prepared → Installing → Preflight`), automatic binary rollback to the previous app is always safe. Once the first durable write boundary is acknowledged (`Migrating` onward), **never** automatically restore an older binary over newer data: resume forward, or park safely in diagnostic mode with verified backups and phone-reachable recovery.
- **Keep all supported forward steps initially:** Do not add a 6-month expiry or stepping-stone feed machinery yet. Users return after a year and backups outlive releases. Retire a historical generation only when a tested upgrade and restore path exists for it (revisit stepping-stone releases only if migration history becomes expensive).
- **Explicit one-tap updates first:** Check and prepare eligibility automatically, but require explicit 1-tap acceptance on phone (or computer). Defer any overnight auto-update toggle until installed recovery is proven across releases.

### 2. Storage Taxonomy (Every Durable Surface)

| Surface | Owner | Migration Mechanism | Boundary / Invariant |
|---|---|---|---|
| `truth/` | Owner | Never auto-migrated; additive optional keys only; breaking renames require explicit owner approval. | `changeDirectoryEntry` only. |
| `memory/*.jsonl` | Memory writers | Prefer `.optional()` additive fields (zero migration). Breaking conversions run under host bootstrap via designated memory writers (`memory-lock` + file lock → dated backup → atomic `writeWhole` → `commitMemory`). | Append-only; never rewritten in place. |
| Derived projections (`index.sqlite`, `matter-index.sqlite`, `period-cursors.sqlite`, `chat-search.sqlite`) | `openProjection()` | Bump `PRAGMA user_version` → auto-drops and refills in one `BEGIN IMMEDIATE`. | Zero migration scripts; $0; never exported (`DERIVED_STORES`). |
| `watch/voice.sqlite` | `voice-store.ts` | Mixed store (feed projection + Life-owned `seen_at`, `marks`, `button_presses`). Bump `STORE_VERSION` → preserves Life-owned state (`refold_turn_seen`), resets `cursor.json`, gates reads via `requireCaughtUp`. | Preserve existing retention & replay behavior. |
| `settings.json` & non-rebuildable `LIFE_STATE_DIR/*.json` | Settings / state owner | Convert explicitly at startup admission before normal readers initialize (stop mutating inside `readSettings()`, keep existing lock + exclusive backup, add `isAppState` checkout guard). | Strict Zod validation before `writeWhole`. |
| `agent-service.sqlite` | `agent-service` | Existing `STORE_STEPS` + `STORE_VERSION` (`store-step.ts`) with `VACUUM INTO` (`backUpDb`), invoked via an explicit migration-only CLI/subcommand so nothing outside `agent-service/` imports it (`imports.test.ts`). **Must validate final `STORE_VERSION` + schema parity** (never treat silent pre-epoch return as success). | Fresh === migrated parity enforced by `store-step.test.ts`; never writes to open turns. |
| `archive/*.sqlite` | Archive openers | Never destructively migrated or wiped; additive index-only DDL via `ARCHIVE_INDEXES`; new tables/columns require owner approval. | Only live copy of deleted messages & note versions. |
| Voice server (`packages/voice-db`) | Voice server | Drizzle forward-only SQL migrations + versioned `openapi.json` REST contract (host degrades gracefully on missing endpoints). | Independent process. |
| iOS local stores (`library.sqlite`, `source.sqlite`, `timeline.sqlite`) | iOS `SQLite.swift` | Existing transactional `SQLite.migrate()` with `fullfsync` and `tooNew` downgrade guard. Pendant capture receipts (`source.sqlite` + `.pack`) and `Outbox` are strictly forward-migrated; cached feed rows (`library.sqlite`) can drop & re-sync if needed. | Protects offline pendant audio & unsent edits. |
| Embedded T3 & bridges | Packaging / host processes | Pinned lockstep with desktop releases (`embedded-t3-pin.json`, `pinned.ts`), hashed in `rollback-shape.ts`; Synapse/bridge compatibility preserved per `docs/releasing.md`. | Never exported (`EMBEDDED_T3_IN_EXPORT`). |
| Backups & restores (`export.ts` / `restore.ts`) | Host backup owner | Stamp optional `hostVersion` & store versions in `manifest.json` while keeping full compatibility with existing Format-1 exports. Migrate staged copies **before** rehoming and publishing. | Reject unknown future formats; exclude update/recovery/diagnostic artifacts. |

### 3. The 5-Category PR Playbook

- **Category A (Additive optional fields & wire capabilities):** `.optional()` on strict Zod schemas, `CATALOG` bump + mandatory plain `fallback` for new rich blocks, additive `ARCHIVE_INDEXES`. Assess forward readability and downgrade safety independently (an optional field still breaks an older strict reader once emitted!). Zero migration.
- **Category B (Derived / projection changes):** Bump `PRAGMA user_version` (`openProjection`) or `STORE_VERSION` (`voice-store.ts`). Deterministic rebuild, $0.
- **Category C (Breaking durable store changes):** Ordered forward-only step owned by the store's module, with pre-migration backup, atomic write, explicit post-step schema validation, fresh-vs-migrated parity test, and `rollback-shape.ts` coverage.
- **Category D (Retiring wire blocks or strict-schema fields):** Two-step sunset:
  1. Stop producing in prompts/tools; degrade cleanly on wire (`CATALOG`, `Life-Protocol`, `mcp-compat-gate.test.ts`).
  2. When deleting from strict disk schemas, run a Category C step preserving readable history (e.g., flatten retired ```` ```life:<old> ```` fences in `thread_entry` into their plain Markdown `fallback`; strip dead keys from JSONL), then delete dead parsers/renderers.
- **Category E (Semantic / LLM reprocessing):** Never part of app-update startup migrations. Startup migrations stay deterministic, offline-safe, and $0. Historical reprocessing stays opt-in and budget-bounded (`host/night/backfill.ts`).

### 4. Write-Boundary-Aware Recovery Transaction (Mac & Windows)

Extend the existing recovery transaction (`apps/mac/Sources/MacRecovery/Transaction.swift` + `Observation.swift` + `LifeRecovery/main.swift` and `apps/server/src/host/windows/windows-recovery.ts` + `recover-update.ps1`) as the single durable coordination record, adding: source & target fingerprints, recovery protocol version, migration state, durable write-boundary acknowledgement, and `attemptId`.

| Transaction State | What Happens | Allowed Recovery |
|---|---|---|
| `Prepared` | Verify package, signer/authenticity, disk space, writable install path, previous app backup | Cancel safely |
| `Installing` | Drain workers, replace app bundle/package, launch isolated startup | Restore previous app if replacement/launch fails |
| `Preflight` | Boot helper, verify requirements, inspect stores, prepare verified backups (`VACUUM INTO` / dated copies) | Restore previous app (durable state untouched) |
| `Migrating` | Request write boundary from recovery watcher → wait for durable acknowledgement → run owner steps with independent heartbeat + step progress + bounded stall detection | **Forward recovery only:** resume forward or park safely (`Repair needed`). Never restore old binary over converted data. (Crash between ack and first write conservatively resumes forward.) |
| `Verifying` | Validate final schemas, start full workers (`archive`, `watch`, `gateway`, `agent-service`), prove connector + 90s sustained health | Restore binary only when explicitly safe (unchanged shape & no write boundary crossed) |
| `Complete` | Publish verified `updated` outcome | Normal operation |
| `Repair needed` | Preserve evidence + backups; run minimal diagnostic `gateway` | Retry (fresh `recoveryOfferId`) or install verified corrective release |

**Key safety rules:**
- Recovery watcher holds sole authority over recovery transitions and never overwrites an unrelated newer manual installation.
- Keep **migration liveness** (independent heartbeat + step progress + bounded stall detector) completely separate from **application worker health** (`Supervisor.swift` / Windows helper liveness) so a >10-minute migration or a parked diagnostic gateway never triggers an accidental rollback.

### 5. Unlocking Safe Phone-Triggered Updates (Honest Bootstrap & Trust Model)

- **Retain `rollback-shape.txt`** as a conservative fingerprint covering schemas, migrators, `bun.lock`, embedded T3, and Voice.
- **Replace the pre-baked `"old:target:shape"` allowlist** (`Transaction.swift:103`) and `recoveryProven = false` (`windows-recovery.ts:19`) with a **rehearsed recovery protocol + authenticated release metadata**:
  - Each release declares its recovery protocol version and supported source storage generations.
  - Source and target fingerprints must each match their own artifacts — they no longer have to equal each other for an upgrade.
  - **Trust boundaries (mandatory):**
    - macOS: Sparkle archive EdDSA signature does *not* authenticate arbitrary `appcast.xml` XML tags. Bind recovery metadata inside the signed/notarized application bundle (verified before `Preflight`) or an independently signed metadata payload, verified locally before installation. Preserve team/bundle ID, ownership, writable `/Applications`, disk-space, and installer-quiescence checks.
    - Windows: A SHA-256 in the same feed proves consistency only, not authenticity. Require independently authenticated release metadata (e.g., signed release manifest / Ed25519 signature verified by the installed updater) or publisher signature before enabling remote install. Preserve Velopack's early startup hooks ahead of ordinary startup and migrations.
  - Keep installed recovery rehearsals and Synapse compatibility conditions in `docs/releasing.md` until replaced by equivalent proven guarantees.
- **Bootstrap exception (explicit & honest):** Already-shipped hosts with empty Mac eligibility (`rehearsed = []`) and disabled Windows recovery (`recoveryProven = false`) cannot be unlocked remotely by a phone alone — they require **one update via their existing desktop mechanism** to install the new recovery protocol. Every eligible release after that is 1-tap phone-first.

### 6. Layer-Clean Host Startup Admission & Continuous Minimal Gateway

- **Continuous authenticated minimal gateway (zero blackout during migration):** Start a minimal authenticated HTTP listener serving `/host-update` + OAuth on the public port (zero new public routes) and local `/status/migration` (beside existing `/status/*` on `LOCAL_PORT`) *before* preflight and migration begin, keeping it reachable throughout `Preflight → Migrating → Verifying`:
  - Authenticates the paired native phone directly from OAuth/pairing state without depending on `settings.json` or `memory/` readers.
  - **Preserves `SECURITY.md` `updateChecks` opt-out independently:** Read the `updateChecks` opt-out independently of strict `settings.json` parsing (e.g. a dedicated local opt-out mirror updated by `changeSetting`, plus raw pre-validation check). Whenever `updateChecks` is `false` **or cannot be verified (unknown)**, **fail closed**: return `Life-Protocol` header alone on `GET /host-update` and refuse all remote lookups and `POST` decisions (`403`).
  - On admission/verification success, hand off cleanly to full connector serving (same port/process promotion) and launch workers.
  - On failure, keep `watch`, `nightly`, and `agent-service` stopped while the minimal gateway remains up in diagnostic mode so the phone and desktop UI see exact failure state and safe recovery options (subject to verified `updateChecks` permission).
- **Exclusive admission barrier BEFORE any normal read:** On both macOS (`Supervisor.swift` before `readInfo()`, setup checks, and worker launches) and Windows (`supervise.ts` before setup page/initial reads and helper launches), run one host startup admission phase:
  1. Hold exclusive machine startup lock (`host-migrations.lock`); refuse `isAppState` from dev checkouts.
  2. Delegate each store to its own owner in strict lock order (never wrap the whole sequence in `memory-lock`, because memory converters acquire `memory-lock` and `agent-service` has its own locking rules):
     - Settings owner: run explicit settings conversion before any normal `readSettings()` call (move `convertFlash` out of `readSettings()` *only when this admission step lands*, keeping lock + backup and adding `isAppState` guard).
     - Memory owner: run approved memory conversions through designated writers.
     - Agent service owner: invoke an explicit migration-only command (`life agent-service migrate` or equivalent inside `agent-service/`) that runs `runStoreSteps()` **and explicitly verifies `openAgentServiceStore()` / `STORE_VERSION` parity** before returning success.
     - Voice server / Embedded T3 / bridges: keep their own startup migration & readiness contracts.
     - Derived stores: lazy rebuild via `PRAGMA user_version`.
  3. **Single status publisher per attempt:** Never let migration code independently overwrite `host-update/status.json` (which would race `UpdateSession.publish()` on Mac and the Windows heartbeat). Route migration stage, progress, and heartbeat through the active updater/recovery publisher, preserving the 1-minute freshness rule even during synchronous SQLite work.

### 7. Staged Backup Restore & Export Hygiene

Fix `restore.ts` (`apps/server/src/host/backups/restore.ts:401`) so old backups migrate **before** `rehomeRestoredAgentServiceNotes()` (`store-copies.ts:26` rejects non-current `STORE_VERSION`):

1. Validate source `manifest.json` (support existing Format-1 exports with no new metadata; reject unsupported newer formats), hashes, row counts, original commit, and archive compatibility.
2. Stage the export and keep its original verified contents untouched.
3. Run supported store migrations against the **explicitly supplied staging paths** (settings, memory, agent-service).
4. Validate resulting stores at current schema versions, then run `rehomeRestoredAgentServiceNotes()`.
5. Preflight destination conflicts and publish with resumable placement.
6. Start normal workers only after final verification.

**Export & restore exclusions (`export.ts` + `restore.ts`):** Explicitly exclude `host-update/` (pending decisions, recovery transactions, `Previous.app`), `migrations-backup/`, temporary migration snapshots, and diagnostic state from both future exports and restores of older exports so restoring a backup can never replay an old update decision.

---

## Part 2. Phone-First Update & Migration UX (Lead Design by Astra)

**Guiding principle:** *One update, one place, one next action.* Users never have to know that Life is multiple independently updated components across devices. All UI follows `.claude/skills/life-design/SKILL.md` and `.claude/rules/surfaces.md` (zero borders/shadows, pure black/light themes, Liquid Glass chrome, DM Sans headline + SF Pro body, calm sage `Palette.ok` checkmark only, zero em/en dashes, zero technical jargon).

### 1. Entry Points, Badges & Navigation

- **Inbox (`InboxTab.swift`):** One compact, text-first row using existing Inbox placement:
  - Example: **Life is ready to update** / `Your Mac and iPhone` (or `Your PC and iPhone` on Windows).
  - Show an inline **Update** pill only when a single, fully explained computer update is ready; if two devices need attention, tapping opens the coordinated update page.
  - **Badge discipline:**
    - `1` badge when a user decision or genuine recovery action is required (even if both devices need updating).
    - `0` badges while downloading, restarting, migrating, verifying, or waiting for the computer.
    - Active updates stay visible in Inbox without a badge; confirmed completion clears quietly after the current visit.
    - **Later** hides that optional release from Inbox until its next legitimate reminder or a new release (always accessible in Settings). A required compatibility repair stays discoverable without repeated nagging.
- **Settings (`SettingsScreen.swift`):** Replace the verbose inline status block with one clean persistent **Updates** row and a concise trailing status (`Up to date`, `Update available`, `Updating…`, `Needs attention`, `Last checked yesterday`). Inside the page: **Check for updates** button, and quiet version/build info tucked at the bottom.
- **Navigation (`OutsideThread.swift`):** Reuse existing `SettingsPath` / `.settingsPage` pushing one shared `PageShell` from both Inbox and Settings. **Zero** new modals, floating banners, chat injections, or `OutsideThread` violations. Must remain reachable even when ordinary MCP reads fail.

### 2. Visual Stage & Motion

- Single continuous stage with generous breathing room; native Liquid Glass top bar and bottom `.safeAreaBar` action area.
- Large DM Sans headline, SF Pro body/metadata, quiet device labels, restrained `Glyph` icons, `Palette.flag` only when action is required, calm sage `Palette.ok` on the confirmed checkmark alone.
- One native progress bar for measurable byte downloads; one small native spinner for indeterminate work; real step counts (`Step 2 of 4`) for multi-step migrations (never fictional percentage bars).
- Full-width primary `ActionPill`, secondary **Later** or **Check again**. Dynamic Type, ≥44 pt targets, VoiceOver phase announcements, Reduce Motion.
- Transition phases in place (exit previous content cleanly before entering next).
- For two-device updates, show a quiet **Step 1 of 2** eyebrow above the headline; omit step numbering on single-device updates.

### 3. Coordinated Two-Device Flows

| Situation | First screen | Primary action |
|---|---|---|
| Computer only | "Update Life on your Mac?" (or PC) | **Update** |
| iPhone only | "Update Life on this iPhone" | **Open TestFlight** / **Open App Store** |
| Both (compatible target) | "First, update your Mac" (Step 1 of 2) | **Update Mac** |
| Computer too old (`PhoneVersionFit.updateComputer`) | "Update your Mac to reconnect Life" | **Update Mac** |
| iPhone too old (`PhoneVersionFit.updatePhone`) | "Update this iPhone to reconnect Life" | **Open TestFlight** / **Open App Store** |
| Compatibility unknown | "Checking which update you need…" | **Check again** (if unresolved) |

- **Two-device ordering rule (using authenticated `targetProtocolRange` and optional `targetPhoneProtocolRange`):**
  - `Life-Protocol` describes only the *running* host; the host also publishes the target computer release's authenticated `targetProtocolRange` (e.g. `"1-2"`) and optionally the authenticated `targetPhoneProtocolRange` (bound to the signed release metadata, never unauthenticated `pilot-ios.json`) when an offer is active.
  - **Running host already incompatible (`PhoneVersionFit.updateComputer` or `.updatePhone`):** Give protocol compatibility precedence so the out-of-range side updates first (`GET`/`POST /host-update` stays readable across breaking generations per `docs/releasing.md:417`).
  - **Both compatible (installed phone overlaps `targetProtocolRange`):** Default to **computer first** so the controlling phone stays live during the longer desktop update, then prompt Step 2 for the iPhone.
  - **Target computer requires newer phone (`targetProtocolRange.min > installedPhone.max`):**
    - If authenticated `targetPhoneProtocolRange` is present **and** overlaps the running host's `Life-Protocol`: update **iPhone first** (Step 1 of 2), then computer (Step 2 of 2), keeping both connected throughout.
    - If `targetPhoneProtocolRange` is **absent/unknown or does not overlap the running host**: **NEVER update iPhone first** (doing so could disconnect the phone before it triggers the computer update). Fall back safely to **computer first**: tell the user *"First, update your Mac. Then update this iPhone to reconnect."* The running host accepts the update on the current protocol, updates autonomously, and remains readable on cross-generation `GET /host-update` (`docs/releasing.md:417`) so the phone confirms completion and immediately presents Step 2 (**Open TestFlight / App Store**).
  - **Unknown `targetProtocolRange` (older host):** Fall back conservatively to **computer first** (or single-device phone update if only the phone has an update); never bounce the user between incompatible screens.
- After verified computer completion: **"Your Mac is updated"** / *"Now update Life on this iPhone."* → **Open TestFlight** (with concise instruction: *"Choose Life, then tap Update. Open Life again when it finishes."*) or **Open App Store** (*"Tap Update, then open Life again."* — tied strictly to verified distribution channel, never inferred from pilot build header).
- **Honest return verification:** Opening TestFlight / App Store counts only as handoff. On return or cold launch, compare installed build against expected build and refresh compatibility. If unchanged: **"The update hasn’t finished yet"** / *"If you don’t see Update, it may still be reaching your iPhone."* with **Check again** · **Open TestFlight**. Never claim success just because the handoff opened.

### 4. Complete Phase Copy & Live Progress State Machine

| State | Exact Headline | Supporting Copy |
|---|---|---|
| Checking | Checking for updates… | Checking this iPhone and your Mac. |
| Current | Life is up to date | Your iPhone and Mac work together. |
| Available | Update Life on your Mac? | Short verified **What’s new** summary (+ **Show more** when needed) + "Life will restart briefly. You can leave this screen." |
| Starting | Starting the update… | Waiting for your Mac to confirm. |
| Downloading | Downloading Life… | `42% downloaded` (only with real byte total) |
| Waiting | Finishing up… | Life is finishing its current work before restarting. |
| Preparing | Getting ready… | Checking that your Mac has everything it needs. |
| Backup | Making a safety copy… | Life is saving a copy of your data before updating it. |
| Installing | Installing Life… | Your Mac will reconnect when Life restarts. |
| Restarting | Restarting Life… | A short break in the connection is expected. |
| Migrating | Updating your data… | Your safety copy is ready. This may take a little longer. (`Step 2 of 4` when multi-step) |
| Verifying | Checking everything… | Life is back. We’re making sure everything works. |
| Complete | Life is updated | Your Mac is running Life `X.Y.Z`. |
| Both complete | You’re all set | Life is up to date on both devices. |

*(Only show Backup and Migrating when they actually run. Show `"You can leave this screen. Life will keep updating on your Mac."` only once the computer has accepted responsibility.)*

### 5. Never-Stuck Restart, Disconnect & Background Behavior

- **Root polling (`RootView.swift`):** Keep polling at the root while foregrounded so switching tabs never interrupts monitoring; backgrounding never interrupts the computer update; resuming triggers an immediate fresh `GET /host-update`. Persist `attemptId` + last confirmed progress beside the existing version expectation in `HostUpdates.swift` (still never replaying commands).
- **Graceful restart/disconnect timeline (never auto-fail purely on a timer):**
  - `0–15s` since last contact: preserve last confirmed state with expected restart copy.
  - `15–90s`: `"Waiting for Life to reconnect…"` + quiet elapsed time, polling every 5s.
  - `>90s`: `"This is taking a little longer"` + last confirmed progress + **Check again** pill, continuing automatic checks with backoff.
  - Prolonged silence: `"We haven’t heard from your Mac yet"` + time of last contact, keeping the attempt recoverable.
- **Explicit cause distinction (never guess):**
  - Local phone offline → `"Your iPhone is offline. We’ll check again when it reconnects."`
  - Verified sleep evidence only → `"Your Mac is asleep. We’ll check again when it wakes."`
  - Unreachable (unknown cause) → `"We can’t reach your Mac right now. The update may still be running."`
  - Confirmed failure → only when authenticated recovery state reports it.

### 6. Phone-First Failure & Recovery UX

| Confirmed Condition | User-Facing Copy | Actions |
|---|---|---|
| Failed download | "The download stopped. Nothing on your Mac changed." | **Try again** |
| Busy computer | "Life is still finishing its work. We’ll continue when it’s ready." | **Check again** |
| Safe automatic rollback | "Life is back on the previous version. Your data is safe." | **Try again** · **Skip this version** |
| Recoverable migration pause | "The update paused. Your safety copy is ready." | **Try again** |
| Corrective release available | "A fix is ready for your Mac." | **Install fix** |
| Insufficient disk space | "Your Mac needs 3 GB more space. Free up some space, then try again." *(measured `requiredBytes`)* | **Try again** |
| Required Mac approval | "Open Life in your Mac’s menu bar and approve the update." | **Check again** |
| Required Windows approval | "Open Life from the Windows system tray and approve the update." | **Check again** |
| Uncertain outcome | "We can’t confirm the update yet. We’ll keep checking." | **Check again** |
| Unverified data integrity | "Life paused to protect your data. Open Life on your Mac to continue." | **Check again** |

*(Copy rule: only say `"Your data is safe"` when `dataState` proves verified safety; a surviving backup alone supports `"Your safety copy is ready"`. Show **Try again** only when the host issues a fresh, bounded `recoveryOfferId` — never auto-repeat a destructive conversion or reuse an old offer.)*

### 7. Minimal Backwards-Compatible Wire Contract (`/host-update`)

- **Do NOT add new values to `phase`** (`HostUpdate.swift` is a closed enum; unknown phases break older phones into `.inactive`). Keep `phase` strictly within existing values (`checking` covers `preparing`, `backingUp`, `migrating`, `verifying`, `recovering`).
- **Add optional open-ended refinement fields** (older phones ignore them; newer phones ignore unknown future strings and fall back to `phase`):
  - `attemptId?: string` (UUID correlating install, restart, and outcome)
  - `stage?: string` (`preparing | backingUp | restarting | migrating | verifying | recovering`)
  - `startedAt?: number`, `stageAt?: number` (ms timestamps for elapsed time across relaunch)
  - `progress?: { completed: number; total?: number; unit: "bytes" | "steps" }`
  - `reason?: string` (`diskSpace | busy | permission | download | interrupted | ...`)
  - `requiredBytes?: number`
  - `dataState?: string` (`untouched | backupVerified | restored | verified`)
  - `targetProtocolRange?: string` (authenticated `"min-max"` protocol range of `target`, e.g. `"1-2"`, enabling safe two-device ordering before updating the computer)
  - `targetPhoneProtocolRange?: string` (optional authenticated `"min-max"` protocol range of the companion phone release, bound to signed release metadata, never unauthenticated `pilot-ios.json`; when absent, two-device ordering falls back safely to computer-first)
  - `capabilities?: string[]` (`["check", "retry", "skip"]`)
  - `recoveryOfferId?: string` (fresh, expiring host-issued authorization for explicit retry/skip on recoverable failure)
  - `lastCheckedAt?: number` (lets manual **Check for updates** confirm a finished lookup vs. queued request)
- **Strict `POST /host-update` union (capability-gated, zero phone-supplied targets/URLs/paths):**
  - Existing: `{ action: "update" | "later", offerId }` (`offerId` restricted to `phase === "available"`).
  - New (sent only when advertised in `capabilities`, and **requiring owner approval + `SECURITY.md` update** since `SECURITY.md:739–750` currently restricts `/host-update` to `update`/`later` on non-failed offers):
    - `{ action: "check" }`
    - `{ action: "retry", recoveryOfferId }`
    - `{ action: "skip", offerId }` (on an active `available` offer) or `{ action: "skip", recoveryOfferId }` (on a recoverable failure) — **always bound to a fresh host-issued opaque ID, never a phone-supplied `target` string.**
  - Preserve paired-phone auth, independent `updateChecks` fail-closed enforcement (when `false` or unknown, return `Life-Protocol` alone and refuse all `POST` actions), `no-store`, offer freshness, single winner, and receipt-only `202` semantics. On older hosts without `"check"`, **Check again** refreshes status without claiming a new feed lookup.

---

## Owner Approvals Recorded (2026-12-22)

All four approvals granted explicitly by the owner in this thread:

1. **Approved — Migration retention policy (`AGENTS.md`, `.claude/rules/memory.md`, `docs/releasing.md`):** Keep all supported forward migration steps across releases (instead of deleting converters right after running on the owner's Mac), retiring a generation only once a tested upgrade and restore path exists.
2. **Approved — Revised `/host-update` security contract (`SECURITY.md:739–750`):** Authorize the paired native phone to send `{ action: "check" }`, `{ action: "retry", recoveryOfferId }`, and offer-bound `{ action: "skip", offerId | recoveryOfferId }`, allow retrying a failed target via a fresh host-issued `recoveryOfferId`, and expose additive progress/stage/reason/`targetProtocolRange`/`targetPhoneProtocolRange` fields (while preserving fail-closed `updateChecks` opt-out and zero phone-supplied targets/URLs/paths).
3. **Approved — Remote phone-update enablement across storage-migrating releases:** Authorize replacing the empty Mac `rehearsed` allowlist and disabled Windows `recoveryProven` flag with the rehearsed write-boundary recovery protocol + authenticated release metadata once the Proof & Verification Matrix passes on both platforms.
4. **Approved — Prompt changes (if any) & unified strict/unhobbled data-shape gating:** Add a deterministic, unhobbled, unified data-shape gate (`scripts/gates/data-migration-gate.test.ts` + concise single-directive rules in `.claude/rules/memory.md` / `AGENTS.md`) so safe additive changes pass automatically with zero ceremony while any breaking durable-shape change that could break existing users fails loudly with clear, unified instructions pointing to the exact owner migration step and parity test.

**Changed 2026-12-22 (owner):** the separate signed release metadata and the target protocol ranges it carried are removed. No release ever carried them, so every update that changed a data file was refused from the phone. Mac updates keep Sparkle's EdDSA signature and the signing-team check; Windows keeps the feed's SHA-256, the same trust as an update accepted at the PC. Two-device ordering is computer first. The Mac switch is one constant, like Windows. Mac stays off: there is no spare Mac for the last check.

---

## Proof & Verification Matrix (Required Before Remote Enablement)

Extend existing suites with small synthetic fixtures per materially different stored generation and shipped wire contract (reusing identical fixtures across releases):

1. **Write-boundary & crash tests:** Crash immediately before AND immediately after durable write-boundary acknowledgement; migration lasting >10 minutes followed by successful verification; reboot, sleep, disk exhaustion, inaccessible backup, and interrupted recovery.
2. **Concurrency & idempotency:** Simultaneous desktop + phone acceptance, lost acknowledgement, stale offer, repeated taps, double-run migration idempotency, continued delivery of pending obligations without duplicated sends.
3. **Diagnostic mode:** Failed `settings.json` conversion with paired phone still authenticating and reaching `/host-update` diagnostic recovery.
4. **Restore continuity:** Restoring a Format-1 export holding an older `agent-service.sqlite` (and an occupied archive, plus stray `host-update/` files) migrates in staging, passes `rehomeRestoredAgentServiceNotes()`, excludes update/recovery artifacts, and boots cleanly.
5. **Installed platform recovery (macOS + Windows):** Signed/installed upgrade, failed launch, late crash, previous-version recovery, and installing a corrective release from diagnostic mode.
6. **True bidirectional wire tests:** Old phone ↔ new host AND new phone ↔ old host including actual response decoding and `/host-update` (not just MCP `tools/list` argument keys).

---

## Milestones

- [x] Architecture & UX design review Round 1 with Astra · M01
- [x] Final Astra sign-off (`Plan: passes`) on Revision 4 · M02
- [x] Phase 1: Policy, unified data-shape gate & golden fixtures (PR #4536 merged `0cbc34ca86`) · M03
- [x] Phase 2: Write-boundary recovery & continuous minimal gateway (PR #4543 merged `e3ab3ba0d7`) · M04
- [x] Phase 3: Layer-clean startup admission & staged restore migrations (PR #4546 merged `a793e6d8f4`) · M05
- [x] Phase 4: `/host-update` wire refinements & phone-first update UX (PR #4551 merged `86edd7a0e6`) · M06
- [x] Phase 5: Synthetic proof matrix, bidirectional wire proofs & rehearsal docs (live signed-installer rehearsals remain gated) · M07

---

## Delivery Status & Proof Coverage Matrix

All five implementation phases are implemented, tested locally (Bun, Mac SwiftPM, iOS Kit SwiftPM, and iOS Simulator app build), and reviewed by Astra:

- **Phase 1 (PR #4536, `0cbc34ca86`):** Unified 5-category continuous-upgrade policy (`AGENTS.md`, `.claude/rules/memory.md`, `docs/releasing.md`), frozen v0.14 fixtures (`fixtures/migrations/v0.14/`), and strict + unhobbled `scripts/gates/data-migration-gate.test.ts` (wired into `static-tests.json`).
- **Phase 2 (PR #4543, `e3ab3ba0d7`):** Write-boundary recovery protocol v2 (`preflight -> migrating -> validating -> updated | repairNeeded`) on Mac and Windows, shared `recovery-handshake.ts`, Ed25519 signed release metadata verification (TS + Swift), independent fail-closed `updateChecks` & `connector-origin.json` mirrors, and continuous promotable `minimal-gateway.ts`.
- **Phase 3 (PR #4546, `a793e6d8f4`):** Pure `readSettings()` + explicit `migrateSettingsFile()`, canonical `isPathInAppState()` checkout guard, explicit `life agent-service migrate`, exclusive `startup-admission.ts` wired into `gateway.ts` (with automatic `retryPromotion()`), Mac `Supervisor.swift`, Windows `supervise.ts`/`setup-server.ts`, and staged restore migrations with scoped backup exclusions.
- **Phase 4 (PR #4551, `86edd7a0e6`):** Revised `SECURITY.md` `/host-update` contract, live `migration.json` overlay, executable capability narrowing, Windows bounded `recoveryOfferId` retry/skip + `skippedVersions`, and phone-first `UpdatesPage` + `HostUpdates` (single-badge Inbox, authenticated two-device ordering with safe fallback, StoreKit 2 TestFlight/App Store handoff, unconfirmed manual-check state, `!life.hasPath` offline detection, DM Sans display headline, VoiceOver announcements).
- **Phase 5 (PR #4552):** End-to-end synthetic proof matrix (`apps/server/src/host/status/migration-matrix.test.ts` + Swift bidirectional frozen-v0.14/future-rich decode proofs in `HostUpdatesTests.swift`) and rehearsal checklist in `docs/releasing.md`.

### Proof Coverage Accounting (Automated vs. Remaining Live Rehearsal Gate)

| Matrix Requirement | Status | Where Proven / Remaining |
|---|---|---|
| Write-boundary state machine & pre/post-ack transition rules | **Automated (synthetic)** | Mac `UpdateSessionTests.writeBoundaryRecoveryProtectsMigratedData`, Windows `recover-update.ps1` harness, `migration-matrix.test.ts` Test 1 |
| Slow migration heartbeat + double-run migration idempotency | **Automated (synthetic)** | `migration-matrix.test.ts` Test 2 (live heartbeat + real `agent-service migrate` + second no-op run) |
| Simultaneous desktop + phone acceptance & competing HTTP taps | **Automated (synthetic)** | `migration-matrix.test.ts` Tests 1C & 3, `host-update-routes.test.ts`, `UpdateSessionTests.singleWinner` |
| Corrupt `settings.json` diagnostic gateway + external-origin phone JWT + repair promotion | **Automated (synthetic)** | `migration-matrix.test.ts` Test 3 (wired to real `runStartupAdmission`), `minimal-gateway.test.ts` |
| Format-1 backup restore continuity (v8 DB + Flash settings + archive + stray exclusions) | **Automated (synthetic)** | `apps/server/src/host/backups/restore.test.ts` |
| True bidirectional wire decoding (old phone <-> new host & new phone <-> old host) | **Automated (TS + Swift)** | `migration-matrix.test.ts` Test 4, `HostUpdatesTests.swift`, `data-migration-gate.test.ts`, `mcp-compat-gate.test.ts` |
| Installed macOS `/Applications` stapled upgrade, hard crash/reboot/sleep, Keychain/privacy & corrective release | **Gated (not yet executed)** | Requires signed/notarized Mac rehearsal; Mac `rehearsed` (`Transaction.swift`) intentionally remains empty |
| Installed Windows runner Velopack upgrade, PowerShell 5.1 runtime, reboot/AV & corrective release | **Gated (not yet executed)** | Requires Windows runner rehearsal; Windows `recoveryProven` (`windows-recovery.ts`) intentionally remains `false` |
