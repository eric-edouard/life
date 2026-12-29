# Every released Life.app contains the Life app window again [DRAFTING]

Created: 2026-12-29
Branch: t3/mac-app-in-release
Exposure: Strict (signing, releases, pairing).

## Outcome

Every Mac release, promoted or public, carries the signed and notarized app window (`Contents/Helpers/Life.app`), and one without it cannot be offered. A second Mac opens it and can pair it.

## Decisions

1. **Build the window on `xcode-27`, sign it in today's job.** A new job without secrets or environment, `window`, builds it unsigned with Xcode 27.2 and hands it over as a run artifact. `release` (Xcode 26.3, unchanged outer app) embeds, stamps the version, signs inside out and notarizes.
   - Xcode 26.6 on `macos-26` cannot replace it: shared code uses iOS 27 and 27.1 symbols with no SDK guard (`DesignSystem/Sheets.swift`, `HealthReporter.swift`).
   - Moving the outer app to 27.2 would change its compiler, Sparkle and helper signing for no gain.
   - Cost: 18 minutes on a second Mac, before `release` (26 to 56 minutes of its 120). `xcode-27` is scarce: 10 of 20 recent jobs never got one. `mac-feed.ts` already reruns such a run; a public tag needs a rerun by hand or by the promoter.
2. **Same build in the warm-up.** `release-cache.yml` gets `window` too, saved under the commit (the app carries its git stamp, so no other key is right). `release.yml` looks it up on Linux, as for the Windows T3, and skips the job on a hit. `warm-mac` keeps its skip: embedding adds nothing to its cache.
3. **The finished files are checked, never a flag.** One `checkAppWindow(app)` in `catalyst.ts`, called on the unpacked zip by `checkUpdate` (CI, and `mac-feed.ts` before it offers a version) and on the app copied from the DMG by `check-mac-dmg.ts`. It fails unless: ids and minimum versions hold; the window's version is the outer one; same team; signature whole and notarized; its entitlements name its own keychain group; its profile allows that group and names the certificate that really signed it. The previous release is not held to it (1.7.0 has none). Signing refuses a certificate the profile does not name, before the build.
4. **It is launched where it can run.** `release` tries `macos-26` first (26.7.3) and `macos-15` on a retry. On 26.5 or later the DMG check also opens the signed window for 15 seconds. On `macos-15` it prints that it did not; decision 3 still holds.
5. **iPhone code counts as Mac code.** `release-platforms.ts` calls `apps/ios/` iPhone only, so a public release could keep an old window. It becomes both.
6. **No silent fallback.** Below macOS 26.5, "Open Life" says once per run: "The Life window needs macOS 26.5 or later. This Mac has <version>. Life keeps running." and then opens today's window. A window that is missing or will not open says to install Life again.
7. **Skips.** Removed from `release.yml`; `LIFE_SKIP_CATALYST` stays only for `warm-mac` and `mac-rehearsal-builds.sh` (three throwaway hosts, never opened). `--skip-catalyst` stays in the packaged checks of `portable.yml` and `nightly-e2e.yml`, which test the host. The swap scripts go with their own plan (`2026-12-29-mac-follows-production.md`, M4).

## A second Mac that never paired the window

Today it opens the helper's own page. With the window it would see "Connect Life" and "Paste a pairing link from your main computer", but **no screen makes that link**: only the host's own local socket reaches `POST /mac-app/pair-link`. So shipping the window alone is a dead end there.

**PR 1, first or in the same promotion:** in Add a computer on the host, beside Copy key and also once a helper is paired, a **Copy app link** button. It uses `mintMacAppLink` as it is (one use, five minutes) behind the same local door as Copy key. The window's page says where that button is. The window gets its own Mac app grant, which reads his Life; the helper's token keeps only `/satellite/*`, with a test that it still gets 403 elsewhere. The helper's page stays under "This Mac…". A Windows host shows the button only once checked there.

**PR 2:** decisions 1 to 7.

PR 1 overlaps #6521 (`PairPage`, `MenuBar`, `overview.js`, `overview-page.ts`): it goes on top of it. #6413 and #6520 don't conflict.

## Proof

- Before landing: tests feed `checkAppWindow` an app with no window, another version, another team, no keychain group and a profile naming another certificate; each must fail. A hosted unsigned run of both jobs.
- **Signed, offered to nobody:** both signing environments take only `production` or a `v*` tag, so this can only follow promotion.
  1. The coordinator runs `tools/release-main.sh hold "window proof"` before the promotion. A plain hold is the one that stops `mac_feed`; `hold mac` does not. It also pauses phone builds.
  2. `gh workflow run release.yml --ref production -f version=<promoted x.y.z>`, without `mac_only`. It signs, notarizes and publishes nothing. `mac-feed.ts` takes only runs titled "Sign production for the Mac"; this one is titled "Rehearse…". Its zip stays downloadable from the run for a day, as today.
  3. It must land on `macos-26` and print the launch line. In this kind of run alone, before the signing keychain goes, a small probe takes the window's place in two copies of its bundle, versions A and B, signed with the shipped entitlements and profile: A saves a keychain item, B reads it.
  4. Clear: `resume`, and the feed asks for its own build. Not clear: revert, promote, resume. His Mac keeps its version throughout.
- Live, after his tap: the window opens on the host and the second Mac, and a pairing outlives the next update.

## Risks

- **Pairings from development-signed builds.** The keychain group is the same team and id, so its items should stay. The sandbox folder is tied to the signature: macOS may ask once to allow access, or he pairs once more. Not provable on a runner.
- A version promoted before PR 2 but offered after it lands is refused by the new check. Hold the feed across that promotion.
- Download: 419 to 453 MB. Each feed has one zip, so there are no Sparkle deltas. The rollback shape doesn't change. Quitting Life already quits the window, and phone updates clear it (`LifeProcesses`).
- Undo: revert PR 2. Earlier zips still install.

## Milestones

- [x] Trial · W0 unsigned hosted build, seal and launch
- [ ] Plan review · W1
- [ ] Copy app link · W2
- [ ] Window in the release and its check · W3
- [ ] Signed proof under hold · W4
- [ ] Live on both Macs · W5

## Evidence, 29 Dec 2026

[Run 52571109935](https://github.com/eric-edouard/life/actions/runs/52571109935), `xcode-27` (macOS 27.0.1, Xcode 27.2), waited 16 minutes for its Mac. The window built cold in 15 min 3 s, 118 MB. Placed inside public 1.7.0 and signed ad hoc, the whole app verifies and both minimum versions hold (14.0 and 26.5). The window alone stayed open for 20 seconds. The `macos-26` half never got a Mac. Public 1.7.0 (tag environment) and 1.7.3 (manual environment) are signed by the one certificate the new profile names. Not shown: anything signed with that profile, notarization of the window, its keychain, or a pairing.
