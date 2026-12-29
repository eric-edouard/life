# The owner's Mac follows production

Status: awaiting independent plan review. The signing choice (step 2) also awaits the owner's yes. Exposure: Strict (release signing, the live host's app).

## Outcome

The owner, 29 Dec 2026: "anything that gets promoted to production should do a bundle swap like it used to do from main". Every promotion reaches his Mac by itself, with no public release and no click. Main swapped too often; public releases come too slowly for the work that waits on the server.

## What is true today

- `tools/release-main.sh` swaps the Mac from main. It has been held (`mac.hold`) since 26 Dec 2026, when the Mac moved to public releases installed through Sparkle.
- The installed app is signed with the Developer ID. macOS ties permissions to that signature: a build signed with a development certificate would lose Screen Recording and the rest again.
- The job refuses the Developer ID by rule ("for published releases only", 9 Dec 2026), and this Mac holds neither that certificate nor a development one. Lifting the hold alone would fail.
- `swap-life.sh` already waits for open agent turns and the night, keeps the previous app and rolls back on a bad start.
- A helper Mac installs exactly its host's version from that version's public feed. A promoted version (`vX.Y.Z`, Z > 0) has none, so the helper would end at "Needs a click there".

## Change

1. **The mac target follows `origin/production`.** The phone and the relays keep following main. The Mac's due check, diff, released and failed marks, repair brief and log name production's commit. No 10-minute rest: a promotion is already a batch. Main's release checks do not run for it: the promoter proved that commit in full. `now mac` asks for production's tip.
2. **Signed as a release is.** The build uses the Developer ID, from its own keychain created from the vault item, unlocked for the build alone and never made the default. The rule that refuses it narrows: allowed only for a commit `origin/production` contains, refused for anything else. No notarization: the app is built on the Mac that runs it and never distributed.
3. **Same app as the release.** `LIFE_VERSION` is the promoted tag, with the release's update feed and key, Google client, Telegram registration and Catalyst profile. A missing one stops the build. No `LIFE_MAIN_UPDATER`: the menu keeps Sparkle, so a later public release is still offered and installed by his own click.
4. **Never backwards, never over Sparkle.** No swap unless production's commit contains the installed version's commit, and none while an update from the app is under way.
5. **A helper follows public versions only.** The host names a version to its helpers only when it is a minor release (`vX.Y.0`). Captures refused meanwhile wait in the helper's queue, as today.
6. Docs: `docs/releasing.md`, `docs/workflow.md`.

Not doing: a second update feed, a prerelease channel, or a signed build on GitHub for each promotion. Each adds a wait for a hosted Mac to what a local build does.

## Proof

- Fixture tests: a main landing alone never swaps; a promotion does, once; a commit outside production is refused the Developer ID; an older or unrelated commit never replaces the installed one; the held, parked, busy and night waits still hold; a helper is not offered a patch version.
- Before the first swap: the built app satisfies the installed app's designated requirement and the reverse, with equal entitlements.
- Live: after the first promotion, the installed version is the promoted tag, helpers are up, and every permission still reads granted.

## Milestones

- [ ] M1 Plan review clear, owner's yes on signing
- [ ] M2 Built, strict review clear, merged
- [ ] M3 First promotion swapped live, permissions intact, hold lifted
