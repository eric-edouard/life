# Every released Life.app contains the Life app window again [IMPLEMENTING]

Created: 2026-12-29
Branches: t3/mac-app-in-release (PR 2), t3/mac-app-link (PR 1)
Exposure: Strict (signing, releases, pairing).

## Outcome

Every Mac release, promoted or public, carries the signed and notarized app window (`Contents/Helpers/Life.app`), and one without it cannot be offered. A second Mac opens it and can pair it.

## PR 2: the window

1. **`window` builds it unsigned on `xcode-27`** (Xcode 27.2, no secret, its own slot `mac-slot-window`), with the version from `prepare`. `release` runs only when it succeeded and takes it from the same run. Xcode 26.6 cannot build it: shared code uses iOS 27 symbols.
2. **A stale window cannot be signed.** Its `build-stamp.txt` must be a clean prefix of the commit, its version the release's. Nothing is restamped.
3. **The finished app is checked** (`checkAppWindow`): on the zip, on the app copied from the DMG, and by `mac-feed.ts` before an offer. The previous release is not held to it.
4. **It is opened where it can run.** `release` tries `macos-26` first; the DMG check opens the signed window for 15 seconds. The retry image, `macos-15`, says it did not.
5. **iPhone code counts as Mac code** in `release-platforms.ts`.
6. **No silent fallback.** When the app can't open, today's window opens and says why, once per run: macOS too old, missing, or refused (which covers macOS withholding the folder an earlier build used).
7. **An unattended helper update** brings the window back behind what is in front, if it was open.

Skips that stay: `warm-mac` (saves only what the outer app needs), `mac-rehearsal-builds.sh` (three throwaway hosts), the packaged checks of `portable.yml` and `nightly-e2e.yml` (they test the host). The swap scripts go with `2026-12-29-mac-follows-production.md`, M4.

## PR 1: pairing it from a second Mac

The panel of a connected computer gets **Copy app link**: one use, five minutes, local door only, never beside Copy key (one pairing can wait at a time). On a helper, the app's first screen makes pasting it the main action. The window gets its own Mac app grant; the helper's token keeps `/satellite/*` alone. `SECURITY.md` changes with it.

PR 1 and #6521 touch the same files: whichever lands second rebases.

## Proof, run by the coordinator

Signing environments take only `production` or a `v*` tag, so the signed proof follows promotion. The hold comes **before PR 2 lands**: main's feed check would refuse the windowless builds before it.

1. `tools/release-main.sh hold "window proof"` (plain: `hold mac` does not stop the feed; this one also pauses phone builds).
2. Land PR 2, wait for its promotion, and read the version: `git fetch --tags origin && git tag --points-at origin/production`.
3. `gh workflow run release.yml --ref production -f version=<x.y.z> -f mac_only=true`. It publishes nothing, and the held feed offers nothing.
4. `gh run list --workflow release.yml --limit 3`, then `gh run watch <id> --exit-status`. A run GitHub had no Mac for: `gh run rerun <id> --failed`.
5. `gh run view <id> --log | grep -E "app window|with its window"` must show the zip check, the DMG check and `the app window launch-alive check passed (15s)`. `was NOT opened here` means it ran on `macos-15`: not proof, run again.
6. Clear: `tools/release-main.sh resume` **within 23 hours of the run**, so the feed offers those exact bytes while production's head is unchanged. Not clear: revert, promote, resume.

**The second Mac needs nothing by hand.** P3 of `2026-12-29-satellite-matches-host.md` is done there, read on 29 Dec: 1.7.3 installed, paired as a helper, its feed the private one. It follows the host's next version by itself.

Live, after the owner's tap: the window opens on both Macs, and a pairing outlives the next update.

## Risks

- Pairings from development-signed builds: the sandbox folder is tied to the signature, so macOS may ask once, or the owner pairs once more. Not provable on a runner.
- `xcode-27` is scarce (10 of 20 recent jobs never got one). `mac-feed.ts` reruns such a run; a public tag needs a rerun.
- Undo: revert PR 2. Earlier zips still install.

## Milestones

- [x] Trial, plan and its review
- [ ] PR 1 and PR 2 built, reviewed and landed
- [ ] Signed proof under hold
- [ ] Live on both Macs

## Evidence, 29 Dec 2026

[Run 52571109935](https://github.com/eric-edouard/life/actions/runs/52571109935), `xcode-27`: the window built cold in 15 min 3 s, 118 MB. Placed inside public 1.7.0 and signed ad hoc, the whole app verifies, and the window alone stayed open for 20 seconds. The certificate that signs public 1.7.0 and promoted 1.7.3 is the one the new profile names. Download: 419 to 453 MB.
