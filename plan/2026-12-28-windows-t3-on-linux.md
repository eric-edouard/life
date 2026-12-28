# The Windows T3 is built on Linux, not on a Mac [IN PROGRESS]

Created: 2026-12-28
Branch: t3/windows-t3-linux
Work-Outcome: no release, promotion or cache warm-up waits for a GitHub Mac to prepare Windows' embedded T3.

## Why

- 28 Dec: v1.6.0's `Prepare Windows x64 runtime on macOS` was cancelled because GitHub had no Mac for it, so the whole release stopped. The same wait slows promotions.
- The owner: "Why does Windows need a Mac?" then "Make the move to Linux".
- Nothing in it needs one. The bundle is the same JavaScript, plus Windows x64 programs downloaded by pinned hash. The Mac was only where the T3 build already ran.

## Design

- The embedded T3 build accepts a third host, Linux x64, with its Node and pnpm pinned by hash like the others. `windows-t3.ts` takes its source tree from a Mac or a Linux x64 build, strips that host's own native files and puts in the same pinned Windows ones as before.
- `windows-t3-stage.yml`, `release.yml` `stage`, `release-cache.yml` `warm-windows-t3` and the staging half of `windows-t3-isolation.yml` run on `ubuntu-24.04`. The isolation workflow's live checks that need a Mac keep one.
- The job's name changes in two steps: the live promoter runs production's code and knows only the old name, so `windows-t3-stage.yml` keeps it until a promotion has carried the new one. Until then `SKIPPED_BY_DESIGN` accepts both.
- The cache warm-up builds production's code, which refuses Linux until a promotion carries this: until then it skips.
- Pinned downloads wait and retry on 429 and 5xx: one 429 failed that job on 28 Dec.

Not in scope: Linux as a host for Life, Linux arm64, signing, and what the Windows installer contains.

## Proof

- Tests: the pins, the refused hosts, no Linux or Mac native file left in the bundle, the retry, and the workflows (`windows-t3-staged-on-linux`).
- Hosted, on the branch: `windows-t3-isolation.yml` (staged on Linux, then run on real Windows with both agents) and `portable.yml` `group=windows` (installer, setup and pairing on it).
- The file list and hashes of a Linux-staged bundle against a Mac-staged one of the same pin: any difference explained.

## Milestones

- [x] M1 · Independent plan review: its one finding, the warm-up on production's older code, is in this version
- [ ] M2 · Hosted proof, bundle comparison, independent PR review, landed
- [ ] M3 · Second step after a promotion: the old job name and the warm-up's skip go
