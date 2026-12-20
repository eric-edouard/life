# Promotion batch cf0ac1ee follow-ups [DONE]

Created: 2026-12-20
Updated: 2026-12-20
Branch: t3/promotion-followups (plan); one branch per PR below
PRs: #3920 (1cdae2446c), #3923 (09cbb3e3ba); D1 already on main via #3908; #3889 closed

## Objective

Clear what blocks or slows the next promotion after batch cf0ac1ee, smallest changes only (`ponytail` ultra). Observable success:
main's behaviour-baseline and prompt-versions gates pass, and an edit to `agent-packet.ts` that leaves the rendered
main-session and answer-first systems unchanged no longer stales their live receipts.

## Decisions

1. **Already done on main by #3908** (found by plan review): the three drifts below are approved there; the behaviour
   gate passes on main. Nothing to build. Was: **Approve main's three behaviour drifts** (owner's yes, 20 Dec 2026, in the coordinator thread): `const:PASSED`
   (#3876, voice children also get the Windows environment: SystemRoot, WINDIR, TEMP, TMP, USERPROFILE, LOCALAPPDATA,
   APPDATA, COMSPEC, PATHEXT) and `const:PAUSE_FIRST_MS` / `const:PROVIDER_WORDS` removed (#3877, dead provider-pause
   deleted). Entries in `scripts/gates/approved-drift.json` with rulings quoting his yes. Not a strict path.
2. **Prompt receipts: drop `apps/server/src/agent-service/assignments/agent-packet.ts` from the `main-session` and
   `answer-first` code digests** in `STAGE_RECEIPT_CODE` (`scripts/evals/prompt-versions.ts`). Those stages take only
   their system text from it (`readMainBrief`/`rulesOf`), which `renderedSystemProblemsOf` already checks whole against
   each receipt's recorded systems: the reasoning the owner approved on 19 Dec 2026 for `owner-request-pages.ts`.
   `agent-service-brief` keeps the file (its input packet, `readAgentTurnContext`, is built there and is not checked
   whole). Owner asked "what is best": chosen over splitting `agent-packet.ts` (more churn, same protection).
   Consequence: the digest change itself stales both receipts once; refresh them live in the same PR the documented
   way (isolated /private/tmp copy, fabricated data; about 16 live calls on the stage's configured provider, cap 20;
   the PR names the model used). Plan review (Fable, 9cb002fd6d) verified: both stages take only `readMainBrief()`
   from the file; the rendered check's early return fires only for frozen historical versions, where the digest is
   skipped too. Committed regression cases in `prompt-versions.test.ts`: `staleStagesFor` of an `agent-packet.ts`
   edit is `["agent-service-brief"]` only, and a changed render stales main-session and answer-first. Update the
   comment at `prompt-versions.ts:145` and `docs/operations.md` to name `agent-packet.ts`.
3. **Replace the dead #3871 carve-out** in `scripts/packaging/check-windows-update.ps1`: since #3887 the `Access is
   denied` exemption can never pass (the pre-apply check rejects it), but the old line also rejected other wait
   failures after "Getting ready to apply package". Keep that: one line rejecting any `Failed to wait for (?:parent
   )?process` anywhere in the apply section, replacing the carve-out, its comment, the duplicated wait check and the
   now-subsumed pre-apply failure line. Strict path (scripts/packaging/**).
4. **Close #3889 without code** (`ponytail`; reasons corrected by plan review): both hosts pin restic 0.19.1
   (`core/pinned.ts`), so restic < 0.17.3 never reaches `archiveColdPacks`. On 0.19.1 a no-op tag can leave the cold
   pack snapshot untagged `complete`, which is harmless: nothing reads that tag on cold-pack snapshots (forget only
   touches `daily`) and the check's real job, the packs being in a listed snapshot, still holds.
5. **No change for "review before landing"**: the promoter brief already requires it; this round followed it. Nothing to
   build.

## Affected callers

- `scripts/gates/behaviour-baseline.test.ts` reads approved-drift.json.
- `scripts/evals/prompt-versions.test.ts` and the promoter's static/application groups read receipts and digests;
  `prompts/rechecks/{main-session,answer-first}.{json,calls.json}` get refreshed.
- `scripts/packaging/check-windows-update.ps1` runs only in the hosted Windows "Update installed Windows Life from N to
  N+1" job.

## Checks that would expose a wrong result

- D1: `bun test scripts/gates/behaviour-baseline.test.ts` passes on main with the PR; fails if any entry's `after` is off.
- D2: `bun test scripts/evals/prompt-versions.test.ts` passes after the refresh. Negative proof: on a scratch copy, edit
  only a comment in `agent-packet.ts` → main-session and answer-first stay fresh, agent-service-brief goes stale; edit
  the text `readMainBrief` renders → main-session goes stale (rendered-system check). Both shown in the PR.
- D3: hosted Windows job on the PR branch passes (windows-codex.yml dispatch), and the remaining script still fails on a
  log carrying `Failed to wait for process` (shown by reading the regex, the job already proved it in #3887).

## Delivery

Three PRs, landed through `tools/merge-pr.sh` on focused proof; hosted runs listed pending except D3's Windows job.
D2 and D3 are strict (prompt records; scripts/packaging): one fresh independent reviewer covers both. D1 lands on its
own Focused review. Builders through model-router.

## Milestones

- [x] Plan review passes · M0 (Fable on 9cb002fd6d: reshape, folded; no second round needed)
- [x] Drift approvals landed · M1 (already on main, #3908)
- [x] Prompt digest + receipts landed · M2 (#3923, receipts on claude/sonnet after two DeepSeek runs failed different main-session cases)
- [x] Windows ps1 cleanup landed · M3 (#3920, hosted Windows job green)
- [x] #3889 closed with reason · M4

## Next safe action

None. Open finding for the owner: deepseek-v4.1-flash (the configured provider) failed a different main-session case on each of two runs of an unchanged prompt.
