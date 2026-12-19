# Pendant firmware updates inside Life [REVIEWING]

Created: 2026-12-19
Branch: t3/firmware-updates-plan
PRs: D (t3/omi-firmware-update, taken over from its builder), F1, F2 below

## Goal

No Life user ever needs the Omi app (the owner, 19 Dec: "We cannot have people download the Omi app"). Every Omi
or Limitless Pendant either works with Life as it is, is updated by Life, or is told plainly that Life doesn't support
it. Builds on [pendant pairing, second try](2026-12-19-pendant-pairing-second-try.md) Decision 5 and its amendment
(PR D: bundled 3.0.26, MCUmgr, first-setup step, Pendant-screen row, battery gate, no retry after a failed install).

Success: on the owner's iPhone, a 3.0.19 Omi updates during setup and syncs; a 3.0.2x Omi already paired updates from
the Pendant screen after catching up; no screen, card or notification names the Omi app; PostHog shows each outcome.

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

## Decisions

1. **Every Omi CV1 revision has a Life path, none the Omi app.**
   | Revision | Life |
   | --- | --- |
   | ≤ 3.0.19 | updates it at setup (D); what it recorded before Life can't be read after (LittleFS) and the copy says so, no "save it in the Omi app first" |
   | 3.0.20 | syncs it as is (ring, frees only on ADVANCE); not updated |
   | 3.0.21 | syncs it as is with the frees-on-delivery warning the owner accepted; not updated |
   | 3.0.22–3.0.25 | syncs it; quiet update row (D, decision 3) |
   | 3.0.26 | current |
   3.0.20/3.0.21 get no update offer and **no card**: they work, and "contact Omi support" is a dead end for a
   working pendant. One line in the Pendant screen's facts: "Firmware 3.0.21 · Life can't update this version".
   D's `needsOmiSupport` card goes. Every remaining "Omi app" string goes (`CaptureCondition+Copy.swift:82`,
   `PendantPairing.swift:63,74`, `OmiCustodyCard.swift:24` if B1 keeps the card, `OmiUpdateCard.swift:166`, the
   `Omi.swift:255` comment). A test fails on "Omi app" in any user string.
2. **Not a CV1 → "not supported".** A model read that is neither "Omi CV 1" nor empty (DevKit 1/2, Glass, OpenGlass)
   ends pairing with "Life works with the Omi pendant (CV1). This one is an <model>." No drain, no update, telemetry
   reason `unsupported_model`. An unreadable model keeps today's behaviour (revision rules only).
3. **Updates after setup: catch up first.** The Pendant-screen row (3.0.22–3.0.25) is quiet: one row, never a
   notification, never on the healthy face's top. Its Update runs the usual sync until nothing is left on the
   pendant (bounded 15 min, the existing `NotOnTheMac` measure shows progress), then holds and uploads. Copy: "Life
   saves what's on it first. Nothing is lost." If the sync can't finish: "Update now anyway" says what stays on the
   pendant and syncs after (the ring survives an update: omi #27949 shows a 3.0.26 unit serving the records 3.0.21
   left; proven for 3.0.24 → 3.0.26 only by the device run). Why catch up at all: in #27949 those records came back
   in 3.0.21's framing and Omi's reader rejected them; Life's reader takes both today, but a first device run is
   unproven and catching up costs only waiting.
4. **Bundle, don't fetch.** A fetched image would still need a hash Life trusts, and the only trustworthy hash ships in
   the app (Omi's key is public; releases carry no checksum but GitHub's digest). So a fetch adds egress without
   removing the app release. New rungs ship as app releases: no new host, nothing in SECURITY.md changes. Owner ask
   drafted below with this default.
5. **Vetting a new rung** (written into `docs/voice/research/omi.md`, "Updating it"): a new `Omi_CV1_v*` release is
   bundled only when (a) it is not `blocked`, its rollout reached 100 %, and two weeks passed with no open
   install-failure issue; (b) its `minimum_firmware_required` and `required_bootloader_sha256` become Life's offer
   rules; (c) its storage/custody diff is read against `Omi.swift`; (d) the image SHA-256 is pinned; (e) one device
   run on the owner's Omi. From 3.0.26 on, Life reads `19B10043` before any update and offers only on an approved
   loader hash (F1 adds the read now so telemetry shows loaders before the next rung).
6. **Limitless: document, read the version.** No updater (nothing Life may flash). F2 reads its firmware version
   (field 3) into `CaptureStatus.firmwareRevision` and reporting, so a unit on untested factory firmware (1.0.1, 1.1.0)
   shows up; `docs/voice/pendant.md` says Life can't update it and why, and corrects the "unknown service" row.
7. **Telemetry, fakes, docs** ride on D's `omi_firmware_update` event: add `unsupported_model`, the 3.0.20/21
   "not offered" outcome (`skipped_revision`), the loader hash class (approved / other / unread, never the hash), and
   Limitless's version. Fake scenarios for each row of decision 1 plus DevKit and the catch-up-then-update flow.
   `docs/product.md` (what each state shows), `docs/voice/pendant.md`, glossary ("firmware update", "loader").

## Review findings on D to fix while taking it over

- `upgradeMode: .testAndConfirm` → `.confirmOnly`, as Omi's app and jig: on overwrite-only, test means nothing and the
  post-reset confirm reconnect is a wait that can fail after a good install.
- Drop its own link and wait 2 s before the uploader's link (Omi's `prepareDFU`), if D doesn't already.
- `needsOmiSupport` and its card: removed per decision 1.

## PRs

- **D** (take over): review on Fable, the fixes above, land after B1.
- **F1 · no Omi app** (after D): decisions 1, 2, 3, 5's loader read, 7 for Omi. iOS only; Android isn't in the pilot.
- **F2 · Limitless version + docs** (parallel to F1, independent files): decision 6, docs of decision 5.

Two builders at most; D first. Each PR: focused Kit tests, simulator screenshots of its states, one Fable review.

## Owner ask (one, consolidated; work goes on with the defaults)

1. New firmware arrives only with an app release (recommended), or Life fetches Omi's GitHub releases (new egress to
   github.com, a SECURITY.md line, still pinned by hash, so it saves nothing real)?
2. 3.0.20/3.0.21 Omis: sync as they are and never update (recommended), or offer one update try (Omi's data: about
   half of 3.0.21 tries fail harmlessly; a brick is possible in principle, never seen)?
3. ≤ 3.0.19: recordings made before Life are lost on update (recommended, nothing recorded under Life is), or build
   a reader for the old LittleFS storage first (about a week)?

## Checks

- Kit: the revision table (each row, unknown revision, unknown model, DevKit model); no user string contains
  "Omi app"; catch-up gate never uploads with a backlog unless "anyway"; loader-hash parse (44 bytes, status, class).
- Simulator (fake pendant): screenshots of every row above, DevKit, catch-up then update, each failure.
- Device run (owner, below).

## Device run (owner's Omis, after one TestFlight with D and F1)

1. A 3.0.19 Omi: fresh pairing shows "Update your Omi", update finishes in about a minute, reads 3.0.26, no iOS
   pairing prompt, records and syncs.
2. A 3.0.20 or 3.0.21 Omi (if one is at hand): pairs and syncs without any update offer or Omi app mention.
3. An Omi on 3.0.22–3.0.25 with some recording on it: the Pendant row; Update saves first, then updates; the earlier
   recording appears in Life.
4. Fail on purpose: walk away mid-upload → "The update stopped", old firmware works, Try again succeeds.
5. Battery under 30 % off the charger → asks to charge first.
6. A Limitless Pendant: Settings shows its firmware version.
7. PostHog: one `omi_firmware_update` event per run with its outcome.

## Milestones

- [ ] Plan reviewed · P0
- [ ] D landed · D
- [ ] No Omi app, catch-up, loader read · F1
- [ ] Limitless version and docs · F2
- [ ] Device run · DR
