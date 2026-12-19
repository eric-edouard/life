# Simplify Life CI and delivery [REVIEWING]

Created: 2026-12-16
Updated: 2026-12-16
Branch: t3/c6c20373
Work-Outcome: simplify-delivery | improvement | developer_tooling

An agent can take an ordinary change from a focused test through a verified release without
negotiating a turn on the Mac. It chooses the debugging strategy, additional tests and optional
reviews. The tools enforce permission, required evidence and recovery. No new coordinator.

## Scope amendment, 16 December

The owner selected the script cleanup only. The broader rollout below stays paused.
No ruleset, agent configuration, deployment or new merge service. Retain the scheduling
guard, privacy checks, approvals, lock, recorded attempt and remote verification.

## Milestones

- [x] Verify the integrated tree · S01
- [x] Reuse the scoped application checks · S02
- [ ] Exercise the three regressions and publish · S03

S01 replaces both filename comparisons with Git's actual merge. For a behind branch,
require confirmed mergeability and check the exact combined tree against the admitted base
in a disposable detached checkout before locking. Require matching evidence on that tree
and base, recheck branch identity under lock and verify the squash against the same tree.
Remove the redundant flag. Exercise clean same-file changes, disjoint changes, conflicts,
stale evidence and interrupted publication.

S02 credits the extra static tests only for successful scoped application jobs on the
matching PR head and base. Restrict changes to shared selectors from certifying themselves.
Leave private checks local and keep the fallback for missing evidence. Cover a mixed
fixture and server change, partial jobs, filtered runs and base drift.

S03 uses focused fixture tests and the normal PR flow. Revert via a PR on incorrect
admission or reuse. Reconcile any uncertain write before another attempt.

Review correction. Keep outgoing proof on direct publication. For PRs inspect the original
history for privacy and check the candidate in the merge command against its actual parent.
Use the same NUL-delimited diff with rename detection off for hosted and local selection.

## Outcome

The same-file fixture writes proof for the proposed squash and preserves the topic branch.
The merge harness rejects old proof and verifies the new tree and trailer. A mixed fixture
and code change credits static tests only to the scoped application job. The current PR
changes verification itself, so local verification must still run. The two focused test
runs passed 77 cases. TypeScript and the repository the old linter check passed. Hosted CI and
remote squash verification are pending at submission.

## Earlier proposal, deferred except where superseded above

## Starting point

At `c5bfa834a`, [Life CI](../.github/workflows/portable.yml) selects jobs for the PR head.
Main restricts updates, deletion and force pushes. No status check is required. The
[local check](../scripts/gates/check.ts) can run preflight and acquire a Mac slot before it
looks up hosted results. A job omitted after a cache hit has no successful job record for
[the local reader](../scripts/gates/hosted-proof.ts) to reuse.

Build on [hosted delivery](2026-12-15-hosted-delivery.md) and [CI scoping](2026-12-16-ci-speed.md).
The application suite now runs on Linux. Inventory Darwin-only skips before claiming parity.
Use existing job times, scheduler history and release logs to compare similar changes before
and after. Track time to merge, duplicate Mac work, agent turns and tokens where recorded,
failed releases and escaped regressions. Keep private measurements local.

## D01. Show one CI result

Start with an advisory `Life CI` result named `Required checks`. It reports synthetic coverage
only. Private checks and publication permissions still apply. Reuse the [planner](../scripts/gates/hosted-plan.ts).
Show what was required, what ran, what reused a verified result, what was out of scope and
what remains missing. Link the failing job and expose the relevant error. Let the agent decide
whether to investigate, fix, add coverage, rerun a job or wait for a completion notification.

Run the final job even after upstream failure or skipping. Require a valid plan and account for
every required group. Fail closed on cancellation, missing or unexpected skips, invalid inputs
and partial or filtered results. A cache lookup alone cannot certify a pass. Until trusted reuse
is proven for identical inputs, tools and scope, run that group. A targeted dispatch must never
produce the required PR result. Keep the workflow read-only, synthetic and separate from signing.

Review correction. Establish independent verification here, before D02 can reuse any more
results. The hosted and local selectors both import [check-scope.ts](../scripts/gates/check-scope.ts),
which the current exclusion list misses. Running the same edited selector twice cannot detect
an omitted test. Use trusted base code to identify changes to the verifier, its dependencies,
workflow, test selection and cache inputs. For changes or uncertain coverage, disable reuse
and independently run the required coverage with a trusted verifier in isolation. If that
cannot be established, block publication. Never give candidate code access to owner data.

Replay these cases before D02. Keep the advisory result out of publication decisions during the trial.

| Case                                                                                      | Expected decision                                                                                                           |
| ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| [#3244](https://github.com/eric-edouard/life/pull/3244), voice change                     | Accept applicable successful jobs. No Swift build solely to complete the matrix.                                            |
| [#3245](https://github.com/eric-edouard/life/pull/3245), CI edits and cancelled Swift job | Withhold approval. Require independent trusted verification of gate changes and all missing coverage.                       |
| Candidate edits a shared scope dependency to omit a required failing test                 | Both candidate selectors report success. The trusted check must still run the failing test and block reuse and publication. |
| Planner fails, empty output, stale digest, unrelated filtered run                         | No green result from missing evidence. A valid plan may explicitly omit irrelevant groups.                                  |
| Follow-up edit with unchanged group inputs                                                | Reuse only independently validated coverage. A changed input invalidates affected results.                                  |

## D02. Avoid duplicate local checks

Proceed only after D01 demonstrates the omitted-test case. Resolve trusted hosted evidence
before preflight and Mac scheduling. Recheck identity after
waiting. Never accept a Linux pass for a Darwin-only assertion. Keep the outgoing history
scrub before any push, private cases, applicable live evaluations, baselines and uncovered
platform checks. Keep owner data and private results on the Mac.

For pending jobs, report the run and resume on completion. A failed job stays visible.
If evidence is unavailable, state exactly what is missing and allow targeted recovery under
current policy. A local pass cannot override a required GitHub result. Before removing any
fallback, prove an ordinary hosted pass executes each covered check zero times locally,
a private fixture still blocks, and interrupted work resumes without a duplicate run.

## D03. Enforce safe publication

First test a protected, disposable ref under the actual publishing identity, with approval for
remote changes. Save current rules and bypass actors. Demonstrate rejection of a missing,
cancelled or spoofed check, including a same-named result from a modified workflow. Test
the owner path explicitly. Enforce D01's independent verification on every publication route.
Never run untrusted PR code with write credentials or private data.

A PR head can pass while the combined tree fails. Exercise a base change in a different
file that breaks the PR, two concurrent writers, and a head update after approval.
Require evidence for the actual integration candidate, pin the accepted head and reject
stale publication. Test the final parent and tree. On a lost response reconcile the remote
before retrying. Keep the shared lock and recovery record until that behavior is proven.

The publisher (`publication.py`) also handles direct pushes. Prefer one PR path
if the owner agrees to retire direct publication. Otherwise demonstrate equivalent enforcement
for allowed direct pushes before tightening main. Do not grant broad bypass to keep them working.
Keep the existing route if either path lacks coverage.

Only then enable the required result on main. Preserve same-repository admission, draft and hold
checks, approvals, unresolved blockers, issue closure and retirement checks, baseline rules and
private evidence at the last responsible moment. Verify that native merge, auto-merge and raw
push cannot silently skip required protections before endorsing those paths. If private state
or changing holds still need a local decision, keep one small local publisher. No private upload.

## D04. Retire redundant coordination

Remove the landing queue
once real local work uses the normal resource guard. Keep memory and swap limits, build
concurrency limits, simulator exclusion and release protection. Test two competing builds,
a release, a stale lock and nested commands. A hosted wait must hold no Mac slot.

Delete merge logic in `merge-pr.ts`, wrappers, publication records and trace
handling only where D03 proves equivalent protection and recovery. Drain in-flight writes first.
Check hooks, sweep tools, tests, scope maps, policies and docs for remaining consumers.
Preserve regression cases by moving them to the surviving boundary. Update shared work-on-code
guidance separately after checking other repositories. Remove manual handoffs for hosted CI.
Keep one short instruction to own delivery, choose useful evidence and report gaps.

## D05. Verify each release target

Extend [release status](../tools/release-main.sh) independently of the merge change. Distinguish
the last examined revision from the last successful deployment. An untouched target can advance
its cursor. That proves no installation. Show the candidate, actual version where known, last
probe, failure and recovery for Mac, phone feed and both relays. Keep unknowns explicit.
Use existing records first. Obtain approval before converting stored state.

Rehearse with synthetic fixtures. A docs-only change deploys nothing. A broken Mac or relay
probe triggers rollback and a recovery probe. A restored download says nothing about the
phone's installed version. A restart after a partial release reconciles each target independently.
Preserve release checks, signing isolation, audit, tag approvals and the existing quiet period.
Verify the next authorized deployment using target evidence. No test publication.

## Stop and recovery

On an unexplained disagreement, retain existing enforcement and fix the smallest missing check.
If a cutover fails, stop new publication, reconcile in-flight writes, restore the previous
publisher and verify it before reverting only the new rule with authorization. Never weaken
unrelated protections. Revert scheduling and status changes independently. Keep recovery records.
