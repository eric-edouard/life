# A merge from another computer no longer freezes landings

Created: 2026-12-29
Status: plan review pending

## Goal

Two computers land on main through the same door, each with its own lock and record. When they land within seconds of each
other, the second record stays "uncertain", and its computer stops landing and promoting until a person reconciles it. That
happened twice on 29 Dec (#6563, #6577) and held a release both times. Neither outcome was uncertain. Settle these two
known outcomes in the door; everything else stays frozen exactly as today.

## Decisions

- **Refused, nothing landed (#6577).** The merge request answers HTTP 405 or 409 (GitHub: the base moved, or not mergeable),
  and the PR then reads `merged: false`. GitHub answered this one request with a refusal, so none is in flight. The door says
  main moved, exits non-zero, and clears its own record. A timeout, a 5xx, no HTTP status, or an unreadable PR stays frozen.
- **Landed on a newer main (#6563).** Main only. The squash has one parent P, not the admitted base B. Accept it when all
  hold: B is an ancestor of P, and P is in `origin/main`; no path changed in B..P is also changed by this PR (B to the
  tested tree, renames off); and the squash's tree is exactly the PR's change applied to P, rebuilt locally with
  `git merge-tree`. The subject, the trailer and reachability are checked as today. The door prints that it landed on a newer main.
  One shared path, a different tree or a failed rebuild stays frozen.
- **What this gives up.** The checks that read the merged tree saw B, not P. Main may go red and is tested all day, so a
  meaning clash between two PRs that share no file is repaired like any other. Production keeps today's exact rule.
- **Not chosen.** One lock across computers: every landing would then need the other computer reachable. Retrying the merge
  by itself: the door never retries a write; the caller runs it again, with fresh checks.

## Where

`scripts/doors/merge-pr.ts` (`mergeAndVerifyPullRequest`, `checkSquashParent`, the tree check) and a distinct exit code for a
clean refusal that `scripts/doors/publication.py` `publish` turns into removing its own record, under the lock it still holds.
`docs/builders.md`: the uncertain-write line names the two settled outcomes.

## Proof

Tests that fail today: a 405 and a 409 with the PR unmerged clear the record and exit non-zero; a timeout, a 502 and an
unreadable PR leave it; a squash on a newer parent with no shared path passes; the same with one shared path, with an edited
tree, with a parent not descending from B, with two parents, and on production all stay frozen. Replay the real commits of
#6563 read-only against the new check.

## Milestones

- [ ] R0 plan review
- [ ] Door and tests, strict review, landed
- [ ] First real race settles by itself (`life-publication` records)
