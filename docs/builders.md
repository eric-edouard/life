# Maintainer reference

See [Contributing](../CONTRIBUTING.md) for setup, evidence and publication.

## The Mac

The check manages its own scheduler slot. Suites run on [hosted CI](../CONTRIBUTING.md#what-you-can-run). Use `tools/heavy.sh <command>` for app builds on the shared Mac and its sim lane for simulators. See [operations](operations.md#the-check) for diagnostics.

## Review and merge

Use `tools/sweep.sh --review NUMBER` for a read-only snapshot. Review text reports historical claims. Confirm current revisions and any required approvals separately.

- Main and production each have their own lock and record (`life-publication.json`, `life-publication-production.json`), so an uncertain production write never stops main landings. The promoter settles its own interrupted promotion or fold once (`publication.py reconcile <target>`) when its writer is gone and the remote shows either side; anything else stays frozen for a person.
- After an uncertain write, stop. Never delete the lock file or retry a merge blindly. Under an exclusive Python `fcntl.flock` on `life-publication.lock` in the Git common directory, reread `life-publication.json`. Match the attempt, worktree, PID and start time. Confirm the writer and descendants have stopped. Fetch main. Verify the direct commit descends from the recorded base and is reachable, or verify the PR squash, parent, tree, trace and reachability. For a failed attempt prove the write did not happen and no request remains in flight. Archive the matching record while holding the lock only after reconciliation. Leave ambiguous or mismatched evidence frozen. Interrupted preparation clears on the next turn.
