# The owner's own Mac build makes no DMG [IMPLEMENTING]

Created: 2027-01-01
Branch: t3/mac-only-no-dmg

## Goal

A promoted version reaches the owner's Mac about 8 minutes sooner, with the same checks on the app he receives.

## What was measured (5 signing runs of 1 Jan 2027)

`release.yml` with `mac_only` takes 42 to 94 minutes per version. Its `release` job runs 25 to 28 of them, after the window
build. Of that job:

- "dmg create, sign and notarize": 446 to 500 s in the two runs read in full.
- "Check signed DMG mount, packaged onboarding and app launch": 108 to 116 s.

A manual run uploads only the zip and its feed entry. Nobody receives this DMG: `mac-feed.ts` and `mac-recovery.yml` both
take the zip. The DMG's check is still the only step that starts the signed app and its window, so it must stay.

## Change

1. `release.ts` skips the DMG when `LIFE_MAC_ONLY` is exactly `true`, which `release.yml` sets from `inputs.mac_only`.
2. `check-mac-dmg.ts` also accepts the zip: it unpacks it with `check-mac-update.ts`'s `unpack` and runs the very same app
   checks (signature, Gatekeeper, ticket, window, packaged onboarding, both launches). Only what concerns the DMG itself is
   left out: its signature, mount, Finder layout and `/Applications` link. Any other file name is refused.
3. `release.yml`'s check step names the zip for `mac_only`, the DMG for everything else.
4. `docs/releasing.md` says so. The public releases page describes public releases, which keep their DMG.

| Run | `inputs.mac_only` | DMG |
| --- | --- | --- |
| Public tag `vX.Y.0` and trial `-rc.*` (push) | empty | built, notarized, checked |
| Manual dry run of both platforms | `false` | built, notarized, checked |
| Manual `mac_only` | `true` | none; the app from the zip is checked |
| `rehearse_recovery` | not read | never packaged, as before |

These rows are the fresh builds. A tag that reuses its trial build takes that build's checked DMG, and one that changes
nothing on the Mac carries the last release's.

## What stays

Every public release still builds and checks its own DMG before it publishes, and `release-assets.ts` refuses a release
without one. What is lost: a fault in the DMG step alone now shows at the next `-rc` build, not at the next promotion.

## Checks

- `check-mac-dmg.test.ts`: a zip is unpacked and its app reaches the shared checks, where a broken one is refused; a file that
  is neither is refused. One function checks the app of both kinds, so neither can lose a check alone.
- A workflow test: `LIFE_MAC_ONLY` and the checked file both follow `inputs.mac_only`, and the DMG stays in the tag's upload.
- After promotion, the next "Sign production for the Mac" run: no DMG step, the onboarding and launches still logged (the window opens on `macos-26` only, as today),
  the version offered, and the `release` job near 18 minutes instead of 26.

## Recovery

Revert the commit. Nothing is stored and no published file changes.
