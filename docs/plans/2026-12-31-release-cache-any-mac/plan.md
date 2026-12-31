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
2. `release-cache.yml`: the Mac entry is saved as `release-mac-build-<hash of production's packaging inputs>`, as both
   Windows entries are, instead of the commit. `plan-mac`, on Linux, looks that key up and starts no Mac when it exists.
   Inputs: `bundled-tools.ts`, `networks.ts`, `pinned.ts`, `browser-cft.ts`, the embedded T3 pin, script and patches, and
   `release-cache.yml` itself, which pins Xcode and Go.
   `plan-mac` checks out `production` (no credentials kept, none of its code run) to hash those files. Today it has no
   checkout and a test says so: that test changes to "production alone, and no `bun`". `warm-mac` still hashes its own
   checkout before it saves.
3. `release.yml` (`release`, `rehearse-recovery`) and `mac-recovery.yml` ask for the same hashed key first, then the
   `release-mac-build-` prefix as now. The report says "hit for these inputs". `nightly-e2e.yml` and `portable.yml` only
   use the prefix and stay. `prune` still keeps the newest entry.
4. `docs/releasing.md`: the new key, and that an entry now lives until its inputs change instead of one promotion, so a
   wrong entry written on `main` would too. The way to rule it out (delete the `release-*` keys) stays.

## What stays

- Every restored entry is still looked up by its content key and every pinned download hashed again. An input missing from
  the list costs time only: `app.ts` builds that part in the release.
- Only production's code fills the cache, unsigned and with no secret, from a cold start. No check is removed.

## Checks

- A throwaway workflow prints the compiler and SDK on both images: `Target:` differs, the version line and SDK build match.
- `bundled-tools.test.ts`: the same compiler on two macOS versions gives one key; another clang or SDK gives another.
- `script-helpers.test.ts`: the warmer's key, `plan-mac`'s lookup and the readers' prefix.
- After promotion: the next warm-up with unchanged inputs starts no Mac, and the next retry on `macos-15` restores the
  bridges in seconds.

## Recovery

Revert the commit. The old keys come back and the next warm-up saves under them.
