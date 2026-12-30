# The owner's Mac follows production

Status: plan review clear (revision 3, 29 Dec 2026). Exposure: Strict (signed builds, the live host's app).

## Outcome

The owner, 29 Dec 2026: "anything that gets promoted to production should do a bundle swap like it used to do from main". The newest promoted version is offered on his own Mac without a public release. Each contains all before it, so one overtaken before its build is skipped. He chose one tap per update (29 Dec 2026). Public releases stay his word alone.

**Changed 30 Dec 2026:** waiting for the newest build alone offered nothing while promotions came hourly and builds took about 90 minutes (1.7.6 was built, then dropped for 1.7.7, then 1.7.8). While the newest is waited for, the newest one already built is now offered.

## What revision 1 got wrong

It built and signed on his Mac, then swapped with `swap-life.sh`. That needed the release key on an always-on Mac, could roll an older app back over migrated data, and raced Sparkle. The review blocked it. Two things that already exist avoid all three:

- `release.yml`, run by hand from `production` with a version, signs and notarizes that commit and publishes nothing (`release-manual`, no approval). The Mac job took 26 to 53 minutes in the last five published releases, once it had a Mac.
- Life's own updater installs with the write boundary, the team check and one owner of the installation. Sparkle reads `SUFeedURL` from the app's user defaults before its Info.plist, so the installed app can follow another feed without a new build.

## Change

1. **A signed build for each promotion.** The computer lane of `tools/release-main.sh` handles production before any of main's gates, with its own pinned commit and marks. When production's tip carries a version tag above what the feed offers, it starts one manual run for that version, Mac only (a new input), and remembers the run. A missing tag waits. Only the newest promotion is built: a superseded one is skipped.
2. **A feed only his Mac reads.** A manual Mac run also uploads the `appcast.xml` that `release.ts` already signs. When the run succeeds and its `headSha` is the tagged commit, the job downloads both, checks version, signature, team and notarization, embeds the rollback shape, changes the download address alone and publishes them together on the tailnet server that already serves phone builds. The Sparkle key stays in CI. A run refused because a newer public release exists counts as overtaken, never as a failure. An artifact that expired (1 day) is built again if still the newest. A public release newer than the entry takes its place.
3. **His Mac reads that feed** through the user default, set once. Life then offers the version on the Mac and the paired phone as any update. A tap on the phone installs under recovery. Nobody else's app changes. Removing the default restores the public feed.
4. **Helpers follow public versions only.** The host names the latest published version it has reached to its helpers, separately from the version it runs, and keeps its real version in refusals.
5. **The old swap goes.** Once step 3 is proved live: delete `build-and-swap.sh`, `swap-life.sh`, `MainUpdate.swift` and the mac target's code, tests and docs.

The first version, 1.6.1, is promoted before the workflow uploads its feed entry. For that one alone the entry is signed on the Mac by the documented maintainer path, which reads the Sparkle key from the vault for that call and stores nothing.

## Settled, not changed here

- **An update accepted at the Mac has no recovery.** True for every user today and documented (`docs/releasing.md`, "Updates from a paired iPhone"). This plan neither adds nor widens it. The owner is told to tap on the phone. Bringing recovery to the Mac's own window is its own change.
- **Anyone signed in to GitHub can download the build for a day.** Already so for every manual run, and documented. The source of every promoted commit is public and the app holds nothing of his, so the build is unannounced, not secret. `SECURITY.md` says so and names the new feed.

## Proof

- Tests: a main landing starts nothing; a promotion starts one run; a missing tag waits; a run of another commit, a wrong team or a wrong version is never published to the feed; a failed run is retried once, then repaired; a public release replaces an equal or older entry; a helper is never offered a private version.
- Before the first use: the default is really read by the installed app, and the feed is reachable over HTTPS from it.
- Live: the installed version is the promoted tag, helpers are up, every permission still reads granted, and the phone reads and speaks against it.

## Milestones

- [x] M1 Recheck clear
- [x] M2 Built, strict review clear, merged (#6428)
- [x] M3 First promoted version installed live, permissions intact: 1.7.3, 29 Dec 15:24
- [ ] M4 Old swap deleted. Not started: `mac.hold` keeps it off, and it is woven into the release lane (`release-main.sh`, its fixture and four test files), so it needs its own change
