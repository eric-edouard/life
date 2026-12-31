# The release build cache works on both Mac images, and is rebuilt only when its inputs change [REVIEWING]

Created: 2026-12-31
Branch: t3/release-cache-any-mac

## Goal

A promoted version reaches the owner's Mac sooner. On 30 and 31 Dec 2026 the signing run (`release.yml`, `mac_only`) took
44 to 110 minutes per version, the slowest stage after main.

## What was measured (7 signing runs, 7 warm-ups)

- "app build" took 270 to 319 s in the four runs on `macos-26` and 1,612 to 2,146 s in the three on `macos-15`, the image a
  retry uses after GitHub gave no Mac for 15 minutes. v1.8.2 restored the cache saved for that exact commit and still built
  git, gog, every bridge and Synapse again (about 27 min).
- Cause: `bundled-tools.ts` keys those builds on all of `cc --version`, whose `Target:` line names the runner's own
  Darwin version. Both images use Xcode 26.3 (17C529, Swift 6.2.4). The builds target Life's minimum macOS either way.
- `warm-mac` builds cold on a hosted Mac for about 30 min after every promotion, at the moment the signing run asks for one
  of the account's five Macs. In 9 of the last 12 versions no input of those builds had changed.

## Change

1. `bundled-tools.ts`: git, gog, the bridges and Synapse key on `macCompiler(env)`: the compiler's own version line and the
   macOS SDK's build number, instead of the whole `cc --version` text. A different clang or SDK still builds again. The
   SDK's build number is new in the key. The Windows target keeps its own key.
2. `release-cache.yml`: the Mac entry is saved as `release-mac-build-<hash of production's packaging inputs>-<UTC date>`
   instead of the commit. `plan-mac`, on Linux, looks that key up and starts no Mac when it exists: so one cold build when
   an input changed, and one a day. The day is the refresh: a new runner image that changes clang or the SDK leaves releases
   cold until the next day's warm-up at most, never for good, and no entry outlives a day of promotions.
   Inputs: `app.ts`, `bundled-tools.ts`, `catalyst.ts` (the macOS target), `browser-cft.ts`, `networks.ts`, `pinned.ts`, the
   embedded T3 pin, script and patches, and `release-cache.yml` itself, which pins Xcode and Go.
   `plan-mac` checks out `production` (no credentials kept, none of its code run) to hash those files. Today it has no
   checkout and a test says so: that test changes to "production alone". The lookup never decides alone: `decide` keeps its
   rule for release tags and still warms when GitHub cannot answer, and a failed lookup counts as a miss.
3. `release.yml`, `mac-recovery.yml`, `nightly-e2e.yml` and `portable.yml` already fall back to the newest
   `release-mac-build-` entry, and `prune` keeps only that one. They stay as they are, but for the words "hit for this
   commit" in `release.yml`, which no key can say any more.
4. `docs/releasing.md`: the new key, its daily refresh, and that a wrong entry could serve a day's promotions instead of
   one, so ruling one out always means deleting the `release-*` keys, not only reverting.

## What stays

- Every restored entry is still looked up by its content key and every pinned download hashed again. An input missing from
  the list costs time only: `app.ts` builds that part in the release.
- Only production's code fills the cache, unsigned and with no secret, from a cold start. No check is removed.

## Checks

- Compiler: the signing logs show Xcode 26.3 (17C529) and clang-1700.6.4.2 on both images. The probe (run 52928259005)
  shows SDK 25C58 on `macos-26`; its `macos-15` half waits for a machine and must agree before this lands.
- Libraries: git's makefile reads Darwin's version and may pick Homebrew's libiconv from Darwin 24 on, so both kinds of
  build were read with `otool -L` as shipped: 1.8.3 (built cold on `macos-15`, run 52832538379) and 1.8.4
  (its cache built on `macos-26`, run 52850587057). git, gog, the six bridges and Synapse link only `/usr/lib` and `/System`. Every build already has to run on
  each user's Mac, macOS 14 and later, whichever image made it: this change adds no new place where one must run.
- `bundled-tools.test.ts`: the same compiler on two macOS versions gives one key; another clang or SDK gives another.
- `script-helpers.test.ts`: the warmer's key and its date, exact hit, miss, failed lookup, a run by
  hand, an active release, and `plan-mac` checking out production alone.
- After promotion: the next warm-up with unchanged inputs starts no Mac, and the next retry on `macos-15` restores the
  bridges in seconds.

## Recovery

Revert the commit: the commit's own keys come back and the next warm-up saves under them. If an entry itself is suspect,
also delete the `release-mac-build-` keys, since the prefix would still find it.
