# Pendant firmware updates inside Life [IMPLEMENTING]

Created: 2026-12-19
Updated: 2026-12-19
Branch: t3/firmware-f1
PRs: #3815 (plan), #3824 (D), #3827 (F2), F1 (this branch)

## Goal

No Life user ever needs the Omi app (the owner, 19 Dec: "We cannot have people download the Omi app"). Every Omi
or Limitless Pendant either works with Life as it is, is updated by Life, or is told plainly that Life doesn't support
it. Builds on [pendant pairing, second try](2026-12-19-pendant-pairing-second-try.md) Decision 5 and its amendment
(PR D: bundled 3.0.26, MCUmgr, first-setup step, Pendant-screen row, battery gate, no retry after a failed install).

Success: on the owner's iPhone, a 3.0.19 Omi updates during setup and syncs; no screen, card or notification names the Omi app; PostHog shows each outcome.

## Evidence (19 Dec, BasedHardware/omi at 9af1c20e58, its live API, read-only)

- **3.0.20 speaks the ring** (`storage.c` at `Omi_CV1_v3.0.20`: INFO 0x10, READ 0x11, ADVANCE 0x12) and **frees only on
  ADVANCE**: freeing on delivery (`sync_checkpoint_advance`) arrived in 3.0.21. The pairing plan's B1 floor of 3.0.21
  would block 3.0.20 for nothing (told to the coordinating thread).
- **3.0.20/3.0.21 loaders can't be told apart over the air.** The stock loader (no SD prelude) shipped in the 3.0.20
  and 3.0.21 HEXes and on factory 3.0.21 units; no SMP or GATT read on ≤ 3.0.25 identifies it
  (`cv1-manufacturing-and-field-recovery.md`). Every observed failure from it is `not_installed` (old firmware kept,
  #26635, #24100); a brick is possible in principle (validate, then a second corrupted read during the copy), never
  reproduced. Omi's own channel moves 3.0.18–3.0.20 to 3.0.21 and offers 3.0.21 nothing; 3.0.26 needs ≥ 3.0.22.
  Recovery is a wired reflash or a return to Omi, nothing an app can do (the loader's flash is SPU-locked).
- **From 3.0.26 the loader is readable**: characteristic `19B10043` (service `19B10040`), 44 bytes, SHA-256 of
  0–0x10000; approved hashes in Omi's `cv1-bootloader-policy.json` (`6cfd4a70…` the .19 loader, `c80cf2fd…` factory .8).
- **Omi's signing key is public** (`omi/firmware/bootloader/mcuboot/root-rsa-2048.pem`): MCUboot's signature proves
  integrity, not that Omi made the image. D's SHA-256 pin of the bundled image is the only authenticity check.
- **Omi's app** uploads in `confirmOnly` with `eraseAppSettings: true`, `estimatedSwapTime: 0`, after dropping its own
  link and waiting 2 s; it waits 3 min for the new revision. D uses `testAndConfirm` (review finding below).
- **Other Omi hardware**: DevKit 1 (`Friend DevKit 1`, 1.0.4) and DevKit 2 (`Omi DevKit 2`, 2.0.10) update over legacy
  Nordic DFU and have no ring; Omi Glass (`OMI Glass`) updates itself over Wi-Fi and is no pendant; no newer
  consumer hardware exists. Identify by Device Information model (0x2A24), never by service UUIDs (Glass's OTA
  service reuses CV1's settings UUID).
- **Limitless**: Meta bought it (Dec 2025); every `limitless.ai` host, firmware hosts included, has no DNS today and
  the App Store page is gone. The Pendant updates over MCUmgr, but only Limitless-signed images boot and none is
  redistributable. Field versions 1.0.1, 1.1.0, 1.1.5 (verified with Life), 1.1.9, 1.1.20; the storage commands
  didn't change from 1.1.5 to 1.1.20. Life reads no Limitless firmware version today (`Message.swift:234-239`).

## Review (Fable, one round, 19 Dec): reshape, all taken

3.0.20 floor needs an owner by name; factory-era CV1s (3.0.2–3.0.9 report hardware "Based Hardware Omi", not "5.0")
were never offered; nothing below 3.0.6; failed and unreadable states had no end; the "Omi app" string test misses
"Omi's support" and "its own app"; device step 3 can't run (no 3.0.24 unit after step 1); the catch-up gate and the
loader read were overbuilt; 3.0.20/3.0.21 are one row; telemetry's version strings need SECURITY.md's line named.
Checked after the review: Omi's loader audit (`cv1-bootloader-release-audit.md`) classes 3.0.6–3.0.19 HEX loaders A
(SD prelude) and 3.0.2–3.0.5, 3.0.20, 3.0.21, 3.0.23 and **3.0.24** B (stock). So a 3.0.24 unit may carry the stock
loader too; Omi's own 3.0.26 release takes that risk for ≥ 3.0.22, whose observed failure is `not_installed`.

## Decisions

1. **Every Omi CV1 revision has a Life path, none the Omi app.** CV1 = Device Information model "Omi CV 1", or an
   unreadable model with a 3.x revision (DevKits report 1.x/2.x, Glass 2.x). No hardware-revision check (D's
   `cv1Hardware` goes: 3.0.2–3.0.9 report "Based Hardware Omi").
   | Revision | Life |
   | --- | --- |
   | < 3.0.6 | "Life can't use or update this Omi's firmware" (stock loader in every HEX, Omi's own floor is 3.0.6, its API offers nothing); not supported |
   | 3.0.6–3.0.19 | updates it at setup (D); loaders A, proven by Omi's jig from .19; Omi's 3.0.26 floor (3.0.22, PR #28982) was raised for 3.0.21's loader alone, so Life may go below it; recordings from before Life are lost and the copy says so plainly |
   | 3.0.20–3.0.21 | syncs it as is with the existing frees-on-delivery warning; never updated; no card, no support pointer |
   | 3.0.22–3.0.25 | syncs it; quiet update row (D); same risk Omi's own release takes (observed failure: old firmware kept) |
   | 3.0.26 | current |
   **3.0.20's floor:** `OmiFirmware.oldestSpoken = [3, 0, 20]` with a Kit test that 3.0.20 drains. B1 owns it (told
   to the coordinating thread); if B1 lands without it, F1 changes it.
2. **Not a CV1 → "not supported".** A readable model other than "Omi CV 1" (DevKit 1/2, Glass, OpenGlass) ends
   pairing with "Life works with the Omi pendant (CV1). This one is an <model>." No drain, no update, telemetry
   reason `unsupported_model`.
3. **Every end state stays inside Life.**
   - Unreadable revision: B1's fail-closed state says "Life couldn't read its firmware", with Try again (re-reads).
   - Upload failed: Try again (D).
   - `notInstalled` (old firmware kept, harmless): Try again, by his tap only, never automatic. After a second
     `notInstalled`: 3.0.6–3.0.19 → "This Omi can't take the update, so Life can't use it" (not supported);
     3.0.22–3.0.25 → the row goes quiet, it syncs as before.
   - `unreachable`: Check again (D), then the same as `notInstalled`.
   - No string names Omi's app or support. The check asserts outcomes: every revision row and failure state maps to
     an action inside Life or to "not supported" (a Kit table test), plus a test over user strings for "Omi app",
     "Omi's app", "Omi’s app", "its own app", "Omi's support", "Omi’s support". Strings to change: D's
     `OmiUpdateCard.swift` (support lines, "save it in the Omi app first"), `CaptureCondition+Copy.swift:82`,
     `PendantPairing.swift:63,68,74,79`, `OmiCustodyCard.swift:24` if B1 keeps it, the `Omi.swift:255` comment.
     `apps/android/AGENTS.md:77` is a developer's hand check, not a user string: left.
4. **Updates after setup: no gate.** The row's Update starts at once; copy: "What's on it stays on it and syncs
   after." The ring survives an update (omi #27949: a 3.0.26 unit served what 3.0.21 left); the framing problem there
   is 3.0.20/3.0.21's, which Life never updates. Quiet: one row, never a notification, never at the top of the
   healthy face.
5. **Bundle, don't fetch.** A fetched image would still need a hash Life trusts, and the only trustworthy hash ships in
   the app (Omi's signing key is public; releases carry no checksum but GitHub's digest). So a fetch adds egress
   without removing the app release. New rungs ship as app releases; no new host.
6. **Vetting a new rung** (written into `docs/voice/research/omi.md`, "Updating it"): bundled only when (a) not
   `blocked`, rollout at 100 %, two weeks with no open install-failure issue; (b) its `minimum_firmware_required` and
   `required_bootloader_sha256` are read and any departure from them is written down with its reason (as for
   3.0.6–3.0.19 above); (c) its storage/custody diff is read against `Omi.swift`; (d) the image SHA-256 is pinned;
   (e) one device run. From 3.0.26 on, the loader is readable (`19B10043`): the PR bundling the next rung reads it
   and offers only on an approved hash. Not built now.
7. **Limitless: document, read the version.** No updater (nothing Life may flash). F2 reads its firmware version
   (field 3) into `CaptureStatus.firmwareRevision` and reporting, so a unit on untested factory firmware (1.0.1,
   1.1.0) shows up; `docs/voice/pendant.md` says Life can't update it and why, and corrects the "unknown service" row.
8. **Telemetry, fakes, docs** ride on D's `omi_firmware_update` event: add `unsupported_model`, `unsupported_firmware`
   (< 3.0.6, failed twice), `not_offered` (3.0.20/3.0.21), and Limitless's version. Versions are sent as numbers
   ("3.0.19"): D already widened SECURITY.md's phone-reporting line for Omi versions; F2 extends it to Limitless's.
   Fake scenarios for each revision row, DevKit, unreadable revision and each failure. `docs/product.md`,
   `docs/voice/pendant.md`, glossary.

## Review findings on D to fix while taking it over

- `upgradeMode: .testAndConfirm` → `.confirmOnly`, as Omi's app and jig: on overwrite-only, test means nothing and the
  post-reset confirm reconnect is a wait that can fail after a good install.
- Drop its own link and wait 2 s before the uploader's link (Omi's `prepareDFU`), if D doesn't already.
- Drop `cv1Hardware`; add the < 3.0.6 bound; `needsOmiSupport` and its card go (decisions 1, 3). Small enough to do in
  D rather than F1.

## PRs

- **D** (take over): review on Fable, the fixes above, land after B1.
- **F1 · every end inside Life** (after D): decisions 1 (floor if B1 didn't), 2, 3, 4, 8 for Omi. iOS only; Android
  isn't in the pilot.
- **F2 · Limitless version + docs** (parallel to F1, independent files): decisions 6's doc, 7, 8 for Limitless.

Two builders at most; D first. Each PR: focused Kit tests, simulator screenshots of its states, one Fable review.

## Owner's answers (19 Dec, all three as recommended)

Firmware ships only inside an app release; 3.0.20/3.0.21 (and pre-3.0.6) are never updated; what a ≤ 3.0.19 Omi
recorded before Life is lost on its update, no reader. The question as asked:

1. New firmware arrives only with an app release (recommended), or Life fetches Omi's GitHub releases (new egress to
   github.com, a SECURITY.md line, still pinned by hash, so it saves nothing real)?
2. 3.0.20/3.0.21 Omis: sync as they are and never update (recommended), or offer one update try (Omi's data: about
   half of 3.0.21 tries fail harmlessly; a brick is possible in principle, never seen)? Same question for the few
   pre-3.0.6 units, which can't be used otherwise (recommended: not supported).
3. ≤ 3.0.19: recordings made before Life are lost on update (recommended, nothing recorded under Life is), or build
   a reader for the old LittleFS storage first (about a week)?

## As built (19 Dec)

- **D (#3824)** took decisions 1 and 3 and the review findings in full, plus two reviews' fixes: Life stays off the
  link for the whole update and the outcome comes only from a revision read on a newer link; the setup step is decided
  by B1's firmware gate (#3817), which reads the battery (≤ 3 s) before letting go; a start needs a battery or charger
  reading under 10 minutes old (overwrite-only: power lost mid-copy is the one brick path); Not now after a failed try
  at setup. Decision 2 landed there too: a non-CV1 model or < 3.0.6 gets "Life can't use or update this Omi's
  firmware" (DevKits report 1.x/2.x and Glass 2.x, all below the gate's floor, so no model-specific copy).
- **F2 (#3827)**: Limitless version read and reported (`pendant_firmware_read`, also for Omi), docs, vetting rule.
- **F1 (this)**: the ui-copy gate fails on any phone string sending someone to Omi's or Limitless's app (it caught
  none left; "its own Omi or Limitless app holds it" is allowed, and the light guide's hardware-fault "Contact Omi
  support." stays: a broken part needs the maker, not an update); docs (product, pendant, omi research) and this plan.
  Not built, on purpose: the extra telemetry reasons of decision 8 (`pendant_firmware_read` carries the version, so
  every unsupported or not-offered Omi is already visible) and model-specific copy.

## Checks

- Kit: the revision table (every row's edges: 3.0.5/3.0.6, 3.0.19/3.0.20, 3.0.21/3.0.22, 3.0.25/3.0.26; "Based
  Hardware Omi" hardware; unreadable model with 3.x; DevKit model; unreadable revision); every row and failure state
  maps to an action inside Life or "not supported"; the user-string test above; 3.0.20 drains.
- Simulator (fake pendant): screenshots of every row above, DevKit, the Pendant-screen update, each failure.
- Device run (owner, below).

## Device run (owner's Omis, after one TestFlight with D and F1)

1. A 3.0.19 Omi: fresh pairing shows "Update your Omi", update finishes in about a minute, reads 3.0.26, no iOS
   pairing prompt, records and syncs.
2. A 3.0.20 or 3.0.21 Omi (if one is at hand): pairs and syncs without any update offer or Omi app mention.
3. Only if an Omi on 3.0.24 is at hand (3.0.22/3.0.25 were never published, 3.0.23 is blocked, 3.0.24 was
   allowlist-only, and nothing goes back below 3.0.26): with some recording on it, the Pendant row updates it and the
   earlier recording appears in Life. Otherwise proven by fakes only.
4. Fail on purpose: walk away mid-upload → "The update stopped", old firmware works, Try again succeeds.
5. Battery under 30 % off the charger → asks to charge first.
6. A Limitless Pendant: PostHog shows one `pendant_firmware_read` with its version (no screen shows it).
7. PostHog: `pendant_firmware_update` events (started, then succeeded or failed with its reason) per update.

## Milestones

- [x] Plan reviewed · P0
- [x] D landed · D
- [ ] Every end inside Life · F1
- [x] Limitless version and docs · F2
- [ ] Device run · DR
