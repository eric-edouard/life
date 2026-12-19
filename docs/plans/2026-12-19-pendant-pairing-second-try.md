# Pendant pairing, second try [IMPLEMENTING]

Created: 2026-12-19
Branch: t3/pendant-plan

## Goal

A new user on iOS 26.5 or 27 with a used Omi or a Limitless Pendant pairs it alone, understands what its light says
at each step, never loses audio (his or a neighbour's), and sees how long the first sync has left. A pilot failed
today on all of these: old Omi firmware looped on "Checking", several Omis nearby, no light guide, an endless first sync.

Success: on the owner's iPhone with a used Omi, pairing, the light hints, the old-firmware block and first-sync
progress all behave as below; the same flow runs on an iOS 26.5 simulator with the fake pendant; PostHog shows the
onboarding funnel for that run.

## What exists (verified on main)

- Scan listens 1.5 s and hands every pendant heard to `ConnectionMachine` strongest signal first
  (`CoreBluetoothTransport.handOverClosestFirst`); the machine connects the first one not `forgotten`.
- Firmware revision is read (`OmiFirmware.isTooOld`, < 3.0.21 → `omiFirmwareTooOld`); < 3.0.24 frees records on
  delivery (only warned today).
- One light line in pairing (`PendantPairingBox.light(of:)`, #3741). The old Settings "Light guide"
  (`LightGuideView`, Limitless only) went out in 14af8475df with the old Settings, by accident; its table is
  `docs/voice/pendant.md` "Button and lights". Omi light facts: red = on, not connected; blue = connected; blinking
  red = clock set on first connect (firmware 3.0.26 `set_led_state`).
- `NotOnTheMac` + the Replace sheet's progress bar measure what is left on the pendant.
- Onboarding telemetry (#3745) is merged; it reaches PostHog once the user's Life runs it.

## Review (Fable, one round, 19 Dec): changes needed, all taken

- The drain starts at `.sessionStarted` before the revision is read: B1 gates `startCycle` for `.omi` on the revision,
  with a timeout that fails closed (unknown revision is treated as too old), releases the link into a
  non-reconnecting state, and rechecks only on his Try again.
- Picker protects neighbours on any firmware (≥ 3.0.24 frees on ADVANCE_ID): B1 and B2 land before A and C.
- Machine needs one batch event: one candidate connects as today, more than one → `.choosing` + `stopScan`,
  `.choose(id)`; `forgotten` excluded first; scan only the chosen model; map `.choosing` in `PendantPairing` and
  `CaptureCondition`. Keep 1.5 s; "found, waiting" names it with "Not this one" (the `forget` path). Snapshot RSSI plus
  Rescan, no live sorting.
- One floor, 3.0.24, reusing `firmware_too_old`; delete what it supersedes (`OmiCustodyCard`, `oldestSpoken`, the
  3.0.21 fake case, the `carriesDrainIntoNewLife` path) or say why one stays. This blocks 3.0.21–3.0.23 users who sync
  today, losing audio on delivery: told to the owner.
- Light: no "clock" hint (no such condition, Life sets the clock each cycle; guide only); replace
  `PairPendantSheet`'s hardcoded line too; Settings row plus a link on problem states only; Omi light facts checked on
  the device run.
- Progress: indeterminate "Checking what is left…" until `NotOnTheMac` knows; the baseline is the first known amount
  this connection; check Omi INFO feeds `Backlog`.
- The imports gate is not this goal: a separate small PR.

## Amendment (19 Dec, after Fable's firmware review and the D builder's source check)

- Omi's own channel leaves most field units on 3.0.21 (3.0.24 rollout 0 %, 3.0.26 needs ≥ 3.0.22). **B1's floor is
  3.0.21** (answers INFO): below it, no drain; 3.0.21–3.0.23 drain as before with the frees-on-delivery warning.
- **D's eligibility:** CV1 ("Omi CV 1", hardware 5.0) on ≤ 3.0.19 or 3.0.22–3.0.25 → bundled 3.0.26 (SHA-256 pinned).
  Never 3.0.20/3.0.21: some shipped with a stock MCUboot that erases the staged image (omi #23940, PR #28982), and the
  revision can't tell them apart; those say contact Omi support. ≤ 3.0.19 has the loader Omi's jig proved.
- MCUboot is overwrite-only: no rollback. Battery gate, keep-close copy, success only on re-read == 3.0.26, no retry
  after a failed install, Try again only after a failed upload.
- 3.0.19 stores audio in LittleFS, 3.0.20+ in a raw ring: updating 3.0.19 makes recordings made before it unreadable;
  the first-setup copy says so. No save-first flow (nothing drainable is eligible).
- Device proof (the owner's run): a 3.0.19 unit updates, reconnects without an iOS pairing prompt, records.

## Decisions

1. **One light table, two uses.** `PendantLight` in Kit: per `DeviceKind`, each light (colour, pattern, meaning,
   what to do). (a) A one-line contextual hint only where the light decides the next step: pairing "looking"
   (what it should show to be found), "found, waiting" , and the Pendant screen's problem states (not connected,
   not answering, busy elsewhere, clock, storage full). Never on the healthy recording face. (b) The full guide as a
   sheet behind one small "Light guide" link on the Pendant screen and a row in Settings › Pendant, both models.
   Replaces `PendantPairingBox.light(of:)`.
2. **Choose only when it matters.** One Omi heard: pair as today. More than one heard while pairing a new pendant
   (no known device): no connect; a list "Which one is yours?" sorted by live signal, "closest" marked, with "Hold
   yours next to the phone". Nothing connects, so nothing is read, until he picks. Known-device reconnects unchanged.
   Omi has no light command, so we cannot blink one to identify it.
3. **Old firmware is blocked, not warned.** Omi < 3.0.24: the drain never starts (no INFO, no read, no ack); the
   screen says update it in the Omi app with the steps, and pairs once the firmware read says ≥ 3.0.24. The drain
   must wait for the firmware read (verify the ordering; add it if missing).
4. **First sync shows progress.** The Pendant screen shows "X left", a bar and a time estimate from observed
   throughput while catching up, reusing the Replace sheet's measure. Onboarding stays non-blocking.
5. **Life updates Omi firmware itself** (owner, 19 Dec: "bake it in"; replaces the earlier pushback). Omi's own app
   uses MCUmgr over BLE (MIT, `BasedHardware/omi`); the CV1 OTA image (release `Omi_CV1_v3.0.26`, 200 KB, one MCUboot
   signed `omi.signed.bin`) is bundled in the app, flashed with Nordic's iOSMcuManagerLibrary (Apache-2.0): nothing new
   leaves the phone. **First setup:** right after the link and the firmware read, before any drain, an Omi below the
   bundled version gets "Update your Omi" as a pairing step, so no one records on old firmware first (today's pilot
   recorded 20 min, then was stuck choosing between saving and updating). **Later:** a quiet row on the Pendant
   screen; save what is on it first (existing catch-up progress), then update; "Update now anyway" states what is
   lost. The Omi app stays the fallback when the update fails. The UI is designed first (life-design brief,
   simulator screenshots).
6. **26.5 verified on a simulator** with `FakeScenario`: onboarding, pairing (fake), recording, dictation, audio
   interruption, Recording control. Fixes land as found.

## PRs and order

Wave 1, three builders in separate worktrees:

- **B1 · firmware gate** (Kit drain gate, timeout, release, copy, deletions above, tests).
- **B2 · choose** (machine batch event and `.choosing`, picker in onboarding and the pair sheet, "Not this one",
  telemetry reason `several_nearby`, tests incl. forgotten and mixed kinds).
- **C · first-sync progress** (Pendant screen).

Also wave 1: **D · firmware update** (bundled image, MCUmgr engine, first-setup step, Pendant screen row, save-first
flow). Merges right after B1.

Wave 2, after B2 merges: **A · light guide** (Kit `PendantLight`, hints on pairing and problem states, the guide sheet
and Settings row; replaces both hardcoded lines).

Me meanwhile: the imports-gate PR, then **E · iOS 26.5 pass** on main once A–C are in.

Merge order: B1, D, B2, C, A, E. Later PRs rebase on shared files. One TestFlight build after E, then the owner's device
run.

## Checks

- Unit: `PendantLight` covers every condition the hints reference for both kinds; machine never emits `connect`
  with >1 candidates and no known device; drain never starts on 3.0.19/3.0.23, starts on 3.0.24; progress estimate.
- Simulator 26.5 and 27.2 with the fake pendant: screenshots of each hint, picker, firmware block, progress.
- Device (owner, used Omi): one nearby; two nearby; old firmware if one is at hand; first sync shows a time left.
- PostHog: funnel `onboarding_step_shown` → `pendant_paired` → `pendant_first_sync_done` built through the API.

## Milestones

- [ ] Plan reviewed · P0
- [ ] Firmware update in Life · D
- [ ] Light guide · A
- [ ] Choose and firmware block · B
- [ ] First-sync progress · C
- [x] Imports gate · G0 (#3756)
- [ ] iOS 26.5 pass · E
- [ ] TestFlight and device run · F
- [ ] PostHog funnel · G
