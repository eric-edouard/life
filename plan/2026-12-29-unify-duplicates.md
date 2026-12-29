# Remove harmful iPhone / Mac duplicates [REVIEWING]

Created: 2026-12-29 · Updated: 2026-12-29 · Branch: `t3/unify-duplicates` · PRs: none yet

Goal: the iPhone app and the Mac app share the same component and logic, the iPhone and Android don't change, and the Mac
stops saying or offering things only an iPhone can do. Checked on main `bad33ed0b5` against an older duplicate hunt
(its 42 ids are kept below). Most of its bigger items have since landed; the worst problems left are Mac screens it missed.

## New on main (not in the old report)

- **N1** An admin-command card on the Mac shows a password field and **Run once**; the server takes `/admin/run` from the
  iPhone only, so it can only fail (`Items/AdminForm.swift`, `host/http/admin-routes.ts`).
- **N2** Computer backup on the Mac shows **This phone · Back up now** and **Export and restore**, which lands on "On your
  phone" (`Settings/Areas/BackupSheet.swift`).
- **N3** Shared words on the Mac: "Your phone will disconnect…" (Connection), "… isn't on this phone" (chat link),
  "Update the login saved on this phone" (Touch ID prompt), "Audio waiting on the phone" (Diagnostics).
- **N4** Dead: `UICopy.queuedToast` (no caller), `apps/mac/.../SetupComponents/FloatingGlass.swift` (30 lines, no caller).

## The PRs (each lands alone; line counts are net estimates)

**PR1 · The Mac says only what a Mac can do** (N1–N4, S3.4) · about −15
- `AdminForm`: without `PhoneServices.canUnlockComputer`, one line "Run this from Life on your phone." and nothing else.
- `BackupSheet`: phone row and export row only when `PhoneServices.permissions.contains(.bluetooth)` (it holds recordings).
- `ConnectionPage`, `ChatOpenLink`, `LifeStore+SignIn`, `DiagnosticsView`: use `DestinationCopy.phone`
  ("phone" on iPhone, "device" on Mac).
- `UpdatesPage`: `DestinationCopy.storeInstruction` (both `Destination.swift`): nil on iPhone (TestFlight / App Store
  text as today), "Choose Update from Life's menu bar icon." on the Mac. Latent: shows only on a protocol break.
- Delete the two dead items.

**PR2 · One write path for switches, complete Mac sheets** (S4.2, S1.3) · about −10
- `LiveSettingRow` and `LiveSwitch` hold the same pending / refusal / newest-pick code: one `LiveWrite` in
  `Settings/LiveSettingRow.swift`; `LiveSwitch` becomes its Bool face, `LiveSettingRow` keeps the setup-step line.
- `Root/Mac/SheetEnvironment`: re-inject `ReportedPendantStore` (in the app's list, missing in sheets; latent today,
  a crash if a sheet ever draws the pendant page), and write its two identical style chains once.
- Regression case in `scripts/gates/ios-destinations.test.ts`: every store in `stores(of:)` is in the Mac sheet's list.

**PR3 · One "connect an assistant" design** (S4.1) · about −100 · **only after the owner's yes**
- `ComputerConnectionPage` gets a row opening the existing `ConnectAppSheet`; delete `Settings/ConnectorAddress.swift`.
  Visible on iPhone and Mac.

No PR touches files owned by open work. Rebase on #6509 / #6514 / #6504 if they land first (no file overlap found).

## Proof the iPhone is unchanged

- Every change sits behind `Phone/` / `Mac/` compile-time values or yields the identical iPhone string; no runtime
  desktop check, no `#if`, no Mac type near the root view, nothing on a scroll path.
- PR1: diff of iPhone strings is empty; iPhone 18 captures of admin card, backup sheet and Updates match main.
- PR2: iPhone `Root/Phone/SheetEnvironment` is untouched; on iPhone 18 and Duo toggle a switch, see a refusal and the
  "Setup not finished" line.
- Tests: `bun test scripts/gates/ios-destinations.test.ts`, then hosted Swift and iOS groups once per PR; iPhone and Mac
  Catalyst builds (CI or the Mini). Captures of the changed Mac screens in the PR.

iPhone: unchanged in PR1 and PR2; PR3 changes the computer connection page.
Mac app: PR1 removes dead-end controls and phone wording; PR2 no visible change; PR3 as iPhone.
Android: unchanged in PR1 and PR2 (Mac-only or internal); PR3 needs a look at its own connection page before building.

## Old findings

| Id | Now | Verdict |
| --- | --- | --- |
| S1.1 pendant pages | changed: Mac and iPhone share `ReportedPendantView` | skip: the other poll loop caches and reports |
| S1.2 message menu labels | gone | |
| S1.3 sheet stores | changed: one store still missing | PR2 |
| S1.4 phone-only routes | changed: paths in `MacSettingsAvailability` | skip: the sheet list covers reachable ones |
| S1.5 wording seams | still | skip: compile-time seams; strings fixed in PR1 |
| S1.6 `mac.sock` twice | still | skip: 0 lines |
| S2.1 setup brand copy, green switch | still | skip: no restyling of host setup windows |
| S2.2–S2.7 spinner, copy chip, option card, chip, mark, QR, icons | still | skip: host setup look, may move into the Mac app |
| S2.8 owner-voice wire types | still | skip |
| S2.9 pendant default differs | still, cannot fire | skip |
| S2.10 telemetry buckets | gone (`LifeWire`) | |
| S3.1 Mac layout case | gone (`.desktop`) | |
| S3.2 header inset as "is Mac" | gone | |
| S3.3 sidebar row chrome | gone (`SidebarFooterRow`) | |
| S3.4 TestFlight words on Mac | still | PR1 |
| S3.5 `MacShell` duplicates | changed: one extra layout resolve left | skip: invisible, #6504 edits the file |
| S3.6 `.chatList` blur reused | still | skip |
| S4.1 pairing code twice | still | PR3 |
| S4.2 switch write code | still | PR2 |
| S4.3 / P2.1 failure line vs `TapLine` | still | skip |
| S4.4 date formatter | still | skip: not a bug |
| S4.5 poll loops | still | skip: a helper adds abstraction |
| S4.6 updating-computer words | still | skip: same words |
| S5.1 pendant rule in four places | still, cannot fire | skip |
| S5.2 buckets in three languages | changed: one Swift copy | skip |
| S5.3 phone-number regex | still, tested | skip |
| S5.4 overview wrapper | gone (`OverviewPane`) | |
| P2.2 row menus | gone (`RequestRowMenu`) | |
| P2.3 grouped row shell | gone (`GroupedThreadRowShell`) | |
| P2.4 "Last known" line | still | skip |
| P2.5 retry buttons | still | skip |
| P2.6 / P2.10 note lines live in Settings | still | skip: a move, no lines saved |
| P2.7 / P2.8 heading one-liners | still | skip |
| P2.9 link preview ignores "updating" | still | skip: same on every app, not a Mac difference |

## Milestones

- [ ] Plan review · R00
- [ ] Mac says only what a Mac can do · P01
- [ ] One switch write path, complete Mac sheets · P02
- [ ] One connect-an-assistant design, after the owner's yes · P03
