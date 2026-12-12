# Reference for the parallel-project replay

```text
Later seven debt PRs, elapsed seconds
7,026 = 3,598 with a PR open + 3,428 between PRs
3,428 = 1,833 incoming checkout jobs + 709 other jobs only + 886 uncovered
3,598 = 1,216 campaign landing runs + 87 scheduler wait + 2,295 other time
```

13 December 2026 · [Decision](parallel-findings.md) · All clocks UTC. Times are elapsed unless marked otherwise.

## 1. Debt campaign, 12 December

The [plan](../../../plan/2026-12-12-debt-burndown.md) and [checkpoint](https://github.com/eric-edouard/life/issues/3106#issuecomment-7656623886) give the outcomes. Private coordinator events place approval at 13:27:59, shared plan review at 13:30:21–13:31:42 and three delegated builder starts at 13:32:25–52 alongside coordinator work. The owner stopped the campaign at 17:45:40. The [earlier clock](synthesis.md) started at issue creation. Approval through the last checkpoint merge took 4h07m24s. Through pause it took 4h17m41s for 15 net closures, about 17m11s each or 3.49/hour. This includes work in progress. It excludes 11 stale closures before approval. Of 71 remaining after triage, 56 were still open. No completed-project duration can be inferred.

### The dependencies behind the clock

```text
Shared plan review
  ├─ deletion race → verdict repair → two stale passes → #3107
  ├─ notification review → held for landing order → Swift proof → #3108
  ├─ backup reproduction → repair and recheck → #3111
  └─ spending approval → focused proof → shared prompt receipts still pending

Architecture move → engine → server integration
  └─ Capture lands → Cards lands → Base reconciles both → combined check → #3025

Server fixtures → client wire → downstream Messaging stores
Matters contract → reader switch → writer retirement still missing at closure
```

Arrows show ordering observed or required by the cited contracts. The hold on notifications was a scheduling choice. The Messaging stores needed a real wire shape.

### The first five

[3107](https://github.com/eric-edouard/life/pull/3107), [3108](https://github.com/eric-edouard/life/pull/3108), [3112](https://github.com/eric-edouard/life/pull/3112), [3109](https://github.com/eric-edouard/life/pull/3109) and [3111](https://github.com/eric-edouard/life/pull/3111) overlapped. From 13:44:32 to 15:02:30, all ten pairs were open concurrently at some point. Four PRs touched both `docs/health/map.json` and `scripts/gates/biome-baseline.json`. Those were the only shared paths. The 20-path naming overlap reported in the earlier study was with a separate project. Final diffs cannot reveal every conflict already resolved.

- #3108 passed review at 13:53:53 and entered landing at 14:23:37. Of those 1,784s, the landing lane ran for 418s. The longest opening across all recorded heavy lanes except light was 166s. The eventual run needed 201s. An earlier landing using that duration would have displaced work or required concurrent heavy jobs. The coordinator held work during simulator load and resumed serial checks. There is no historical CPU-idle trace to establish how long the hold was necessary.
- #3107’s verdict formatting repair took 102s. Two successful runs totaling 155s became stale. The 91s formatting task for #3112 started 32s after its successful landing job ended and finished 16s before merge. Moving that validation earlier could help #3112, but subtracting both repair times from the critical path would overstate the gain.
- #3111 failed independent review at 14:06:45. Its fixes addressed real backup defects. By 14:19:51 spending work had passed focused tests but was held for a shared change affecting 19 prompt receipts. Approval for that store step did not authorize unrelated changes. A free builder could not remove either dependency.

### The next seven

From 15:38:17 to 17:35:23 the campaign had at most one open PR. At least four incoming builders had already started before the previous PR merged. For example, #3120 began at 16:44:56 during #3119. Work on #3121 was reported at 16:49:13 while #3120 was still being prepared. A strict serial-builder baseline is unobserved.

| Incoming PR                                            | Gap before opening | Incoming jobs | No logged job | PR open | From first landing request to merge |
| ------------------------------------------------------ | -----------------: | ------------: | ------------: | ------: | ----------------------------------: |
| [3114](https://github.com/eric-edouard/life/pull/3114) |            outside |               |               |     512 |                                 286 |
| [3116](https://github.com/eric-edouard/life/pull/3116) |                638 |           353 |            51 |     978 |                                 713 |
| [3117](https://github.com/eric-edouard/life/pull/3117) |                567 |           350 |           169 |     268 |                                  84 |
| [3118](https://github.com/eric-edouard/life/pull/3118) |                568 |           222 |           311 |     237 |                                 101 |
| [3119](https://github.com/eric-edouard/life/pull/3119) |                142 |            55 |            87 |     291 |                                 127 |
| [3120](https://github.com/eric-edouard/life/pull/3120) |              1,180 |           662 |           126 |     763 |                                 226 |
| [3121](https://github.com/eric-edouard/life/pull/3121) |                333 |           191 |           142 |     549 |                                 170 |

Incoming jobs include checks, push wrappers and focused work in that checkout. For #3120 the 662s included a 379s check and 173s push. Its review found another race. #3116’s 713s included retries. #3117’s preparation included a 257s interrupted command. These events stay in the trace. Uncovered time may include coding, services, approvals, unlogged jobs or coordination.

## 2. Replay and sensitivity

Keep merge order, acceptance scope, failures, logged job durations and the previous PR’s observed lifetime. The zero-shift reconstruction is 7,026s. For each row after #3114, subtract the smaller of the previous row’s available window and a hypothesized movable fraction of the incoming gap. Use each window once. This deliberately optimistic calculation lets work move within a gap without dependency penalties. It estimates headroom, not a feasible schedule or causal effect.

| Additional overlap allowed            | Eligible part of each gap        | Gross seconds saved at 25%, 50%, 100% movable |
| ------------------------------------- | -------------------------------- | --------------------------------------------: |
| Only while the preceding change lands | No logged job anywhere           |                               222 / 372 / 659 |
| From the preceding PR’s opening       | No logged job anywhere           |                               222 / 443 / 843 |
| Only while the preceding change lands | Everything outside incoming jobs |                               394 / 577 / 942 |
| From the preceding PR’s opening       | Everything outside incoming jobs |                             399 / 798 / 1,290 |

Zero movable work gives zero savings. At 50%, opening the wider window adds only 71–221s over landing-only overlap. Charging an illustrative minute of extra coordination per handoff and one pair of stale passes like #3107 costs 515s. The wider window then ranges from 72s slower to about 283s faster than observed. If the proposed extra plan reviews add time on the critical path, subtract that too. There is no measured provider-cost or token total. Separate stage and gate events lack that attribution.

Two independent reviewers suggested testing a 15% improvement. That needs 1,054s here. Even moving every uncovered second within the wider window yields 843s. A claim of that size needs evidence for changing the checks themselves or moving work during other jobs. Eliminating all measured campaign landing wait alone could recover at most 87s.

## 3. Architecture rebuild, 10–11 December

The [planned waves, section 4](../../plans/2026-12-10-a-everywhere-rebuild/plan.md) allowed independent clients alongside the move and reserved later server work for the engine. [Relay](https://github.com/eric-edouard/life/pull/3007) landed before [the move](https://github.com/eric-edouard/life/pull/3010). [Apple](https://github.com/eric-edouard/life/pull/3013) landed before [the engine](https://github.com/eric-edouard/life/pull/3014). The twelve sampled PRs were 3007, 3010, 3013, 3012, 3014, 3023–26, 3029, 3041 and 3042. Their seven concurrent pairs all shared paths, but only three shared paths under apps or packages.

Those three were [Capture](https://github.com/eric-edouard/life/pull/3023), [Cards](https://github.com/eric-edouard/life/pull/3024) and [Base](https://github.com/eric-edouard/life/pull/3025). They shared 3, 41 and 48 application or package paths for Capture/Cards, Capture/Base and Cards/Base respectively. Base was planned first. Actual merges came at 17:57:40, 18:18:41 and 18:45:31 in that order of PR numbers.

The coordinator reported both Cards and Base rebasing onto Capture. Base’s later successful 232s run was on the earlier base. The next rebase resolved five conflicts with Cards. The combined imports test reached 801 lines against an 800-line cap. A 61s failed run preceded the final 230s pass. The Swift failures and standalone diagnosis were separate. All Mac landing-lane jobs ending in this 4,150s window occupied 2,294s, including probes. Summed queue waits of 867s overlap running work.

Replay the decision at Capture’s merge. Holding both final checks until Base was ready could delay Cards while Swift failed. Choosing Cards first and refreshing Base before its next full attempt targets the stale 232s run. Zero to 232s of direct compute was avoidable depending on diagnostic value. No proof that the final merge advances by that much. Testing only the combined tree would leave the intermediate publication unproved.

## 4. Two attempts to disprove the recommendation

**Matters, 6 December.** [#2443](https://github.com/eric-edouard/life/issues/2443) required deleting the old adapter. [P0](https://github.com/eric-edouard/life/pull/2453) merged at 16:18:56. [Cleanup](https://github.com/eric-edouard/life/pull/2491) deferred retirement at 19:59:11. After renewed owner direction, [#2494](https://github.com/eric-edouard/life/pull/2494) merged at 21:12:38. Closure followed 35s later. The [live writer](https://github.com/eric-edouard/life/blob/8a2f70e37d59df9b0f0a735dc13762293433dbe4/apps/server/src/memory/matters/matter-store.ts#L57) still called the [adapter](https://github.com/eric-edouard/life/blob/8a2f70e37d59df9b0f0a735dc13762293433dbe4/apps/server/src/memory/matters/matter-carry.ts#L429). Replaying the original acceptance condition rejects closure regardless of builder count. The [postmortem](../../plans/2026-12-09-matters-full-migration/why-it-stopped-short.md) describes the rules at the time. Today’s epic checks came later.

**Messaging holdout, 8 December.** The [25 upstream PRs](../../plans/2026-12-08-chats-tab/wave2-merged.md) span 14:30:10–17:17:19. They share no PR IDs with the sampled rebuild. Only 196 of 10,029 seconds had one of those PRs open, median eight seconds. The private handoff arrived at 17:17:44. The [downstream store work](https://github.com/eric-edouard/life/commit/7d305863f0908cc9bcee5db8d2b28816780be592) explicitly waited for the wire and server fixtures. Treating all 9,833 gap seconds as available for another builder fails this case. The extract is a dependency list, not the whole project. Older lane logs had rotated, so no numerical speedup transfers.

## Reproduction and limits

Use GitHub PR `createdAt`, `mergedAt` and squash commit IDs. Intersect `git diff --name-only --no-renames COMMIT^ COMMIT` sets for pairs whose open intervals intersect. Count moved paths on both sides. Rebased commit timestamps can postdate opening, so they cannot establish work starts. Use observed coordinator and child run events for those. For each [local scheduler](../../../tools/heavy.sh) entry, running starts at end minus run seconds and admission starts another wait interval earlier. Clip to the window and union overlapping intervals. Match checkout, branch and event order. The shared history snapshot began 9 December at 21:05:59 UTC. Private transcripts, paths and raw logs stay off the repository.

The replay cannot identify actual serial build time, a third builder’s marginal effect, a viable combined review duration or the cost of a different merge order. No matched controls justify a p95 or scaling curve. A live experiment would require a separate decision.
