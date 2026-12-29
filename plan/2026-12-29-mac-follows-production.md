# The owner's Mac follows production

Status: revision 2, awaiting independent recheck. Exposure: Strict (signed builds, the live host's app).

## Outcome

The owner, 29 Dec 2026: "anything that gets promoted to production should do a bundle swap like it used to do from main". Every promoted version reaches his own Mac without a public release. Public releases stay his word alone.

## What revision 1 got wrong

It built and signed on his Mac, then swapped with `swap-life.sh`. That needed the release key on an always-on Mac, could roll an older app back over migrated data, and raced Sparkle. The review blocked it. Two things that already exist avoid all three:

- `release.yml`, run by hand from `production` with a version, signs and notarizes that commit and publishes nothing (`release-manual`, no approval). The Mac job took 26 to 53 minutes in the last five published releases, once it had a Mac.
- Life's own updater installs with the write boundary, the team check and one owner of the installation. Sparkle reads `SUFeedURL` from the app's user defaults before its Info.plist, so the installed app can follow another feed without a new build.

## Change

1. **A signed build for each promotion.** The computer lane of `tools/release-main.sh` handles production before any of main's gates, with its own pinned commit and marks. When production's tip carries a version tag above what the feed offers, it starts one manual run for that version, Mac only (a new input), and remembers the run. A missing tag waits. Only the newest promotion is built: a superseded one is skipped.
2. **A private feed.** When the run succeeds and its `headSha` is the tagged commit, the job downloads the ZIP, checks version, signature, team and notarization, embeds the rollback shape, signs the feed entry with the Sparkle key as `release.ts` does, and publishes feed and ZIP together on the tailnet server that already serves phone builds. A public release newer than that takes its place in the feed.
3. **His Mac reads that feed** through the user default, set once. Life then offers the version on the Mac and the paired phone as any update. A tap on the phone installs under recovery. Nobody else's app changes. Removing the default restores the public feed.
4. **Helpers follow public versions only.** The host names the latest published version it has reached to its helpers, separately from the version it runs, and keeps its real version in refusals.
5. **The old swap goes.** Once step 3 is proved live: delete `build-and-swap.sh`, `swap-life.sh`, `MainUpdate.swift` and the mac target's code, tests and docs.

Open, the owner's: a tap for each update, or installed by itself once no agent works and the night is done. The second needs app code and comes after the first is proved.

## Proof

- Tests: a main landing starts nothing; a promotion starts one run; a missing tag waits; a run of another commit, a wrong team or a wrong version is never published to the feed; a failed run is retried once, then repaired; a public release replaces an equal or older entry; a helper is never offered a private version.
- Before the first use: the default is really read by the installed app, and the feed is reachable over HTTPS from it.
- Live: the installed version is the promoted tag, helpers are up, every permission still reads granted, and the phone reads and speaks against it.

## Milestones

- [ ] M1 Recheck clear
- [ ] M2 Built, strict review clear, merged
- [ ] M3 First promoted version installed live, permissions intact
- [ ] M4 Old swap deleted
