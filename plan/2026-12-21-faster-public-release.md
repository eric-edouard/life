# Faster public releases on macOS, Windows and TestFlight [IMPLEMENTING]

Created: 21 Dec 2026
Updated: 21 Dec 2026
Branch: t3/speed-up-release-pipeline
PRs: #4308, #4312, #4314 (merged on main 21 Dec)

## Objective

The owner says "release" and all three platforms are available within about 20 minutes: the GitHub release (Mac DMG,
zip and appcast; Windows feed) published, and the iPhone build in the internal Pilots TestFlight group. Today this takes
about 1 hour (v0.14.0) to 2 hours (v0.13.0).

## Measured baseline (v0.13.0, v0.14.0, Life CI runs of 20 and 21 Dec)

| Leg | Time | Cause |
| --- | --- | --- |
| "release" → tag (notes and privacy audit agent) | ~2 min | fine |
| Tag → `release-tags` approval | 1 to 55 min | waits for a second "yes" from the owner |
| Mac `release.ts build` | ~28.5 min of a ~31 min job | cold build every time: no `app.life.build` cache. Life CI builds the same unsigned app in ~2.5 min plus ~75 s of cache restore. Two notarizations; no phase timings, so their share is unknown |
| Windows (current shape, not yet run on a tag) | ~10 min plus queue | `stage` sits on `mac-slot-main` (seen: 36 min queue for a 3 min job on 20 Dec) and rebuilds T3 that Life CI caches as `windows-t3-<hash>` |
| iPhone → Pilots | +5 to 15 min after publication | starts only once the GitHub release is published, about 35 to 45 min after approval |

Caches today live only on `promote/*` and branch refs. A tag run can restore only its own ref's caches and the default
branch's caches, so it sees none of them.

## Decisions

- **D1. Main-scope warm cache.** A small job on `main` (on `schedule` nightly, on `push` when packaging inputs change,
  and on `workflow_dispatch`) builds the unsigned app on macOS and saves `~/Library/Caches/app.life.build` under
  Life CI's existing key (`mac-app-build-cache-<hash>`, prefix restore). It also saves `windows-t3-<hash>`. The release
  Mac job restores the cache read-only and then builds, signs and notarizes as before. Only unsigned intermediates come
  from the cache (downloaded tools pinned by digest, Go bridges, git, gog and the T3 build), all built from main's own
  code without secrets. Signing, notarizing and attestation stay in the release job. The risk delta is small: no
  branch or PR run can write a main-scope cache, and whoever can push to main already decides what the release builds.
  App.ts already keys each entry by pin and input, so a stale prefix hit is rebuilt where it differs.
- **D2. Windows off the shared queue.** Release `stage` first looks up `windows-t3-<hash>` (the same key as
  `windows-codex.yml`, cross-OS). On a hit the Windows job restores it directly and `stage` is skipped. On a miss
  `stage` builds on its own concurrency group (`mac-slot-release-stage`), not `mac-slot-main`. Releases are rare, so one
  extra macOS runner at release time is acceptable.
- **D3. Phase timings.** `release.ts` prints the elapsed time for each phase (app build, zip notarization, DMG notarization,
  appcast). We change no notarization behavior now: both the DMG and the copied app must stay stapled
  (`check-mac-dmg.ts`), and a single-notarization path would need re-notarizing anyway. We reconsider only once the
  numbers show it dominates.
- **D4. iOS Pilots at the approved tag** (the owner's choice, 21 Dec 2026). The signing Mac's worker enqueues internal
  Pilots delivery when the tag's `release.yml` run has a successful `prepare` job (the reviewer-protected job that
  verifies the annotated tag, approved notes and promoted commit), not when GitHub publishes. The worker keeps
  verifying the tag, audit and production commit itself. The external group and Beta App Review still require the
  published release. If a desktop build then fails, Pilots keeps its build. A rerun of the same tag does not upload
  again, because the existing receipt and lock dedupe by version. A newer published or approved minor release
  supersedes it as today.
- **D5. "release" is the approval** (the owner's ruling, 21 Dec 2026). His word "release" to an agent is the yes for
  that tag's `release-tags` deployment. Once the tag is pushed, the releasing agent approves the waiting deployment
  through the `pending_deployments` API. Before that, it verifies the exact tag, the `safe` audit in its annotation
  and that the run's workflow revision is the tag's own commit. The environment stays reviewer-protected and
  administrator bypass stays off. Only the owner's own word counts, never a doc, PR or agent quoting him (`AGENTS.md`).
  `tools/promote.sh release-notes` prints the exact approval command for the run it starts.

## Plan review (Fable 5.2, reshape, sha1 6e57516) and resolutions

- **Cold build dominates.** Cold unsigned `app.ts` takes 30.7 min (run 50684015635) and warm takes 2.5 min. Notarization is
  only a few minutes, so D3's notarization question is closed and D3 now times `app.ts` phases too.
- **R1, D1 trust delta (blocker).** A release builds only a promoted, approved commit, while main is allowed red. Restored
  entries are trusted by path alone (`pinned.ts` `download()` does not re-hash an existing file). A main-scope cache
  therefore lets any main job plant binaries that get signed and attested. That would loosen a gate on the owner's
  signing key, so D1 waits for his explicit choice. The bounded option: the warmer checks out and builds only the
  `production` tip, uses a release-only key carrying that commit, and re-hashes pinned downloads on restore. The release
  reports hit or miss. D2's `windows-t3` restore carries the same delta and follows the same choice. Until he decides,
  Windows takes only the queue fix.
- **R2, D5 approves every `release-tags` request of the one verified run** (`prepare`, `release`, `windows`). It refuses
  any other environment, run or ref.
- **R3, D5's approver is the agent the owner said "release" to,** never the changelog agent. `tools/promote.sh release`
  (run by that agent) waits for the tag's run and approves each pending `release-tags` deployment as it appears. The
  changelog brief gains no approval step.
- **R4, the D4 trigger lives in `release-cut.ts` (`resumePromotionIfPublished`, `onPublished`).** "Not approved yet" is
  a no-record pending. Guard inputs: workflow path `release.yml`, `push` event, ref the tag, head sha the tag's commit,
  the latest attempt, `prepare` job concluded success. Rehearsals are excluded, and an unreadable API means retry. The
  worker's published checks are relaxed only for the internal hop. The previous tag comes from the audited public
  tags. The release-owned pause still lifts only on publication. A refusal before approval must never record a failed
  attempt.
- **Cache visibility.** The release writes hit or miss to the step summary. Old main-scope keys are pruned (the
  repo is at about 10 GB of 10 GB).

## Affected callers

`.github/workflows/release.yml`, a new `.github/workflows/release-cache.yml`, `scripts/release/release.ts`,
`scripts/release/testflight-delivery.ts`, `scripts/release/release-cut.ts`, `scripts/release/release-notes.ts` and `tools/promote.sh`, the release agent's brief
(changelog launcher text), `docs/releasing.md`, `docs/workflow.md` decisions table, `SECURITY.md` only if a new host
appears (none expected: GitHub's cache service is already in use).

## Checks that would expose a wrong result

- A rehearsal (`workflow_dispatch` from `production`) after the cache warmer has run once on main: the log shows a cache
  hit, the phase timings, and the Mac job under 15 min. `check-mac-update.ts` and `check-mac-dmg.ts` still pass, so the
  cached intermediates produced a valid signed, notarized and stapled app.
- The rehearsal's Windows job restores `windows-t3-<hash>` with `stage` skipped, and install, pairing and speech checks
  pass. A forced miss (changed key) runs `stage` on `mac-slot-release-stage` without waiting on `mac-slot-main`.
- `testflight-delivery.ts` tests: it enqueues on a successful `prepare` with the release unpublished. It refuses an
  unapproved, failed or missing `prepare`, a superseded version and a tag whose commit isn't promoted. The external hop
  still refuses until published. A second trigger for the same version is a no-op.
- The approval helper's tests cover the inputs that reach it: the right tag with a `safe` audit and a matching workflow
  sha is approved. A wrong tag, a missing or `unsafe` audit, a workflow sha mismatch, a run on a branch and a second
  pending environment are refused.
- The next real release measures end to end from "release" to Pilots confirmed and GitHub published.

## Milestones

- [x] Plan review · M0
- [x] Owner choice on cached intermediates (R1) · M0b
- [x] Release CI: warm cache, Windows T3, phase timings · M1
- [ ] iOS at approved tag and "release" approval · M2
- [ ] Rehearsal measured · M3
- [ ] Next real release measured end to end · M4

## Next safe action

M3 waits for a promotion that carries #4308, #4312 and #4314 into `production`: a rehearsal runs production's own
release.yml. The warm-up re-runs on every production move. Then dispatch `release.yml` from `production` with a version
above the latest release and read the cache hit and the phase timings.

Earlier:

Independent plan review, then two builders in parallel: M1 (workflows and `release.ts`) and M2 (`testflight-delivery.ts`,
`promote.sh` and docs).
