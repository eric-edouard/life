# A satellite always matches its host, promoted versions included [IMPLEMENTING]

Created: 2026-12-29
Branch: t3/satellite-promoted-versions
Exposure: Strict (which signed build a Mac installs by itself).

## Outcome

The owner, 29 Dec 2026: "as soon as the host updates, it should aggressively try to update the satellites", and yes to
"always match": the satellite gets the host's promoted versions too, over his private network, installing only versions
Life signed. This replaces decision 4 of `2026-12-29-mac-follows-production.md` ("helpers follow public versions only").

## Today

- `mac-feed.ts` offers each promoted version to the host alone: one rolling `/mac/appcast.xml` on his tailnet, read
  through the host app's `SUFeedURL` user default.
- A promoted build carries `LIFE_PUBLIC_MAC_VERSION`, and the host names that one to its helpers. So a helper stays on
  the last public release while its host moves on.
- `HelperUpdates` only knows the public feed: the target version's own `appcast.xml` on GitHub.

## Decisions

1. **The host names the version it runs, always.** `LIFE_PUBLIC_MAC_VERSION` and its plumbing go (`release.yml`,
   `release-platforms.ts`, `helper.ts`, `satellite-routes.ts`, their tests).
2. **Each Mac chooses its own feed, on that Mac.** The helper reads `SUFeedURL` from the app's user defaults first, then
   Info.plist, as Sparkle does on the host. The host never sends an address, so a compromised host still only picks a
   newer version Life signed, from a feed set on the helper itself.
3. **One feed file per version, as the public feed has.** The rolling file may already offer a version the host has not
   taken. `publish` also writes `/mac/appcast-<x.y.z>.xml`, a public entry included, and the helper maps `/mac/appcast.xml` to
   it for its target. Only `https`, a host and exactly that path count; any other address gives no feed and `needsClick`.
4. **The host's version stays fetchable.** Pruning after 7 days keeps the archive and entry of the version installed on
   the host, so a MacBook closed for two weeks still catches up.
5. **Unchanged:** Sparkle checks the EdDSA signature, team and version order; the exact target is read again before each
   step; host checks off means no update; an unreachable tailnet is a failed try, again after 15 minutes. Away
   from it the phone can read "Needs a click there"; the next try back on it clears that.
6. **Set once per maintainer Mac**, documented beside the host's line: `defaults write app.life.mac SUFeedURL …` on each
   helper. A host on the private feed with a helper on the public one reads "Needs a click there" after three tries.

7. **One install by hand.** Life 1.6.0 on the MacBook reads Info.plist alone, so it can never fetch a promoted version.
   The first build with this change is installed there once by the agent, checked as 1.6.0 was, then the default is set.
   The version after it is the unattended proof. The install page's server is refreshed first (`install-phone-ota.ts`).

## Proof

- Server: a promoted host names its own version. Feed: `publish` writes both entries, for a promoted and a public
  version; pruning keeps the installed version's files; the server serves `appcast-1.6.1.xml` and refuses other names.
- Swift: the per-version address for the public feed, the private one, a default over Info.plist, and refused addresses.
- Live, on the version after the one installed by hand: the MacBook reaches it without a click, its collector runs and
  its pairing holds.

## Left over

`release.yml` still passes on `public_mac`, now always empty and read by nothing: two lines to delete with a GitHub login
that may change workflow files.

## Milestones

- [x] P1 Plan review: its one blocker (1.6.0 cannot follow) resolved by decision 7
- [x] P2 Built, reviewed and landed (#6435), released in 1.7.0
- [x] P3 The MacBook runs a build with it and has the private feed set
- [x] P4 30 Dec: 1.7.6, never public, reached the MacBook by itself. The host opened it at 04:57:09, the helper began at
  04:58:28 and ran it at 05:00:44. Collector running, pairing kept, 2019 photos, captures arriving
- [ ] P5 The helper's own menu check never passes its host. On 30 Dec, with no version due yet, it offered the newest one:
  the MacBook went to 1.8.0 while its host ran 1.7.9
