# Release the host and the mobile apps separately [REVIEWING]

Created: 2026-12-30
Updated: 2026-12-30
Branch: t3/decouple-host-mobile-releases

The owner, 30 December: release the host without necessarily releasing mobile, and mobile without the host.
Host = the Mac and Windows app (the Mac app window rides inside it). Mobile = iPhone (TestFlight) and Android.
His own devices already update in separate lanes (`release-main.sh`); this is about public releases.

## Today

`tools/promote.sh release` cuts one tag. macOS, Windows and iOS build when their inputs changed, Android always. No way
to hold one side back, and shared or unknown inputs select everything.

## Decisions

1. **One optional choice:** `tools/promote.sh release [vX.Y.0] --only host|mobile`. Without it nothing changes. One tag,
   one version line, one audit and one approval stay. No second workflow, tag family or version line.
2. **The signed-off tag carries it:** one header line, `Ships: host` or `Ships: mobile`, absent when both ship. Every
   verifier rebuilds the expected header with the value read from the header block only (never the notes body), so older
   tags still verify. Workflow and signing Mac read it from the verified tag, no other input.
3. **`--only mobile`:** `release-platforms.ts` selects no desktop. The publish job already carries both desktops and feeds
   forward with their digests checked. Android and TestFlight proceed as today.
4. **`--only host`:** no Android build and no TestFlight enqueue (recorded as skipped, the last confirmed Pilots commit stays
   the baseline). The publish job carries `Life.apk` from the previous release, digest checked, in the same
   `gh release create`, so `latest/download/Life.apk` never answers 404.
5. **A carried `Life.apk` says so by a marker, not a version file** (amended after review). A host-only release also
   uploads a tiny `Life.apk.unchanged`. The host keeps its bodyless `HEAD` requests to `github.com`: when the newest release has
   the marker it steps back one minor at a time (at most 20) to the first release with `Life.apk` and no marker, and offers
   that version. No new outside host, nothing new in a release that ships mobile, older releases need nothing. Crossing a
   major version finds nothing, so no offer until the next mobile release.
6. **Nothing is missed after a skipped side.** The Mac compares to the version in the previous release's `Life-X.Y.0.zip`,
   as Windows does with its Full package, not to the previous tag. iOS already compares to its last confirmed delivery.
   The changelog gathers changes since the last release that shipped the side (the older of the two when both ship).
   `Since:` stays the previous published release, which verification and carrying need.
7. **A host release does not cancel a phone build on its way to pilots.** "Superseded by a newer release" counts only newer
   releases that ship mobile.
8. **Compatibility is judged before the tag.** The two sides will meet at more distant versions. The audit agent also checks
   the new side against the last released version of the other, in the contracts they share, and stops on a break.
   `Life-Protocol` stays the runtime guard. No compatibility matrix.
9. `ship --only` works but signs nothing early. Unscoped early notes are never reused for a one-sided release.

## Amendment after the first review (reshape at ffdf993f)

- Every place that reads the header learns the optional line, through one shared parser: `release-notes.ts`, `release-run.ts`
  (`auditedTagCommitOf`), `embed-release-notes.ts` (`releaseNotesBodyOf`), `testflight-verify.ts` (`assertExpectedTagMessage`), `packaging/bundle-release-notes.ts` (found by the recheck).
  Its one place is right after `Voice server contract:`, before the audit line. Exactly `Ships: host` or `Ships: mobile`;
  duplicates, other values, case, spaces, position or CRLF fail the exact header comparison. Never on an `-rc.` tag.
- `pending.header` alone holds the choice between `release` and `release-notes`; no new state field.
- `release.yml`: `prepare` sets `android=false` for `Ships: host`; `publish` expects 9 files, or 11 when it carries Android
  (`Life.apk`, `Life.apk.unchanged`). `android-publish` and `android-release.yml` stay as they are.
- Superseding (decision 7) fetches and reads each newer published tag. An unreadable one fails closed: the external hop
  already retries for 24 hours.
- `release` and `ship` both accept `[vX.Y.0] --only host|mobile`. `ship --only` waits for promotion, then releases.
- The Mac's baseline is read from the asset names `prepare` already lists. The changelog walks published tags back,
  treating a tag without the line as both.

## Built

- A host release never enters the TestFlight queue at all (`finishRelease` leaves out `awaitingTestFlight`), so a failed or
  waiting earlier phone delivery keeps its record and retries.
- The signing Mac's second tag check (`versions`) also let any newer tag block a phone build; it now ignores newer
  host-only ones.
- A previous release with no `Life.apk` (its Android job failed) carries none, so the desktops still ship.

## Known limit

A computer still on 1.8 or older reads the version from the address, so after the first host-only release it offers its
Android phone a file the phone already has, until that computer updates. Harmless.

## Checks

- Header, through all five readers: both scopes, none, an unknown value, the line in the notes body only, a tag whose scope differs from the pending one.
- Selection: `host` never builds Android; `mobile` never builds a desktop; host change, mobile-only release, then a full
  release still builds the Mac.
- Carry: APK digest mismatch, missing APK, marker missing or repeated across two host releases, Android fresh (nothing carried).
- iOS: `Ships: host` skips and keeps the baseline; the next mobile release queues; a pending external hop survives a
  host release and is still superseded by a mobile one.
- Host: one and several carried releases in a row, a skipped version number, step limit, no file, offline keeps the last answer.
- Real signing and publication are proven only by the first release the owner asks for.

## Milestones

- [x] Trace · D01
- [x] Plan review · D02
- [x] Build and focused tests · D03
- [ ] Independent PR review and landing · D04
