# Borrowed features, rescored after round 3 (4 Dec 2026)

Explanation: the rerun of the `score-borrowed` skill after round 3 (`docs/plans/2026-12-04-borrowed-to-nine-rounds.md`,
PRs #2170 to #2174). Six read-only reviewers (areas 6 and 7 shared one) at Life `71075d359`, with Nod and Cindy pinned
as before. Life's own agents were stopped for the owner's T3 trial, and the running app predates round 3, so the scores
rest on code, tests and logs from before it. Means are recomputed from the item scores, with n/a items excluded.

| Area | From | After round 2 | After round 3 |
|---|---|---|---|
| 1. When to tell the owner something | Nod | 8.4 | 9.2 |
| 2. How agents run | Nod | 8.9 | 9.5 |
| 3. How agents behave toward the owner | Nod | 8.4 | 9.0 |
| 4. The attention system | Nod | 8.3 | 8.6 |
| 5. Switching between runtimes | Cindy | 9.0 | 8.9 |
| 6. Spending on every runtime (the rest is a later plan) | Nod, Cindy | 8 | 8 |
| 7. Security and memory | Nod, Cindy | n/a | n/a |

Areas 1 to 3 now score 9 or more. All five round 3 bugs are closed in code. Area 5 dropped a tenth: Codex has changed
how it runs commands (gap 2). Five findings were checked by hand: gaps 1, 2, 3, 4 and the guard inside Codex code mode.
A helper's `finish` nested in code mode was refused live by Life's send guard (a session on 4 Dec), so the guard holds
there.

## Main gaps, by harm to the owner

1. **A deletion can freeze a matter against his controls.** A deletion hides attention revisions by key, `id:rev`
   (`memory/matters/matter-store.ts:91`, `d.hidden.has`, with no time check). The read falls back to the earlier revision,
   and the next write computes the same `rev` again (`attention-controls.ts:80`, `current.rev + 1`), which the stored
   key then hides. His Done, and every later write, stays hidden. Checked by reading; not run.
2. **Codex's work disappears from the handoff.** Codex 0.173 runs in code mode by default: the last three days on this
   Mac show 95 `exec` calls and no bare `exec_command`, including Life's own desk threads. Commands, edits and
   outcomes sit inside `exec`'s JavaScript (`tools.exec_command(...)`, `tools.apply_patch(...)`), which
   `core/session-exchanges.ts` doesn't unwrap. A worker moved off Codex hands over words only, so the next runtime
   redoes the work.
3. **On pi, subagent and search spend skips the in-turn stop.** `turnBilledOf` (`desk/runtimes/pi-extension.ts:340`)
   sums only the parent's own answers. Spend from `subagent` and `web_search` is counted only after the turn ends.
   Checked by hand.
4. **A reaction can be finished away.** `refuseWhileHisWordsUnread` (`desk/door/agent-wait.ts:200-206`) checks only
   `ask.spoken`, not `reply.reacted`. His reaction that arrives during a turn is left on a closed assignment. Checked by
   hand. Separately, the agent's prompt never explains `reply.reacted`.
5. **The gate's speed is unproven live.** The new `instant` tier with its 5 s limit has no log line yet. If a Claude
   Haiku start takes about 5 s, cards arrive silent without their readings.
6. **Outside words can still reach an agent unwrapped:** a downloaded file read back, a grep over kept results, and
   every Codex result, which gets only the notice. Codex can't rewrite a result without marking the call failed (the
   live proof in #2174).
7. **Catch-up drops its stale writes for good** (`memory/matters/matter-catch.ts:112`). The attention eval gate also crashes
   on a provider refusal and doesn't gate unwanted interrupts or duplicate nudges.
8. **Smaller:** shell writes by redirection (`echo x >> file`) are not in the action log; Codex logs an act before it
   runs; the fallback line can now name an old move as a fallback (`host/move-read.ts:213`, the day bound is gone).

## 1. When to tell the owner something (9.2)

| Item | Score | Why |
|---|---|---|
| Readings in, code decides | 9 | `instant` tier, 5 s limit; an ungated card delivers silent (#2173); not seen live (gap 5) |
| Hold unless the deadline comes first | 9 | Ended holds re-read against the moment; urgency passes only with a deadline inside it. High urgency without high importance still passes |
| Ask again only on a real change | 9 | Matches Nod |
| A failed read is never a change | 10 | The last good sign-in is stored and survives a restart (#2173) |
| Spending check per task | 9 | Options by fixed id (#2170); thin tests |
| No background model work at a bad moment | n/a | The card hold is the only hold |

## 2. How agents run (9.5)

Codex's limits (no host spill or wrap, no trimming of history) are scored on the runtimes that allow them.

| Item | Score | Why |
|---|---|---|
| Large results outside the context | 9 | Claude now from its real window (#2174); Codex cuts its own output |
| Results wrapped as data | 9 | A kept result read back is wrapped; downloads and grep are not (gap 6) |
| Dangling call repair | 10 | Follows pi's active branch (#2174) |
| Compaction from the window | 10 | Small-window answer cap (#2174) |
| Rate limit is not an overflow | 10 | A test checks the patched bundle |
| Provider pause; silent timeout | 9 | A new key doesn't clear the pause; Claude's timer covers the first byte only |
| Stop after repeated invalid calls | 9 | No counter for repeated tool failures |
| Guard on every call | 10 | Also inside Codex code mode, seen live |
| Mid-turn message queued | 9 | A taken steer belongs to its turn (#2170); Claude's 1 s wait is a guess |
| Owner context every request | 9 | Claude and Codex every 20 calls, not right after compaction |
| Last few images kept | 10 | pi only; the others allow none |

## 3. How agents behave toward the owner (9.0)

| Item | Score | Why |
|---|---|---|
| Refusal beats grant; later correction narrows | 9 | The Later timing reads `cardInstructionsOf` (#2173) |
| Helpers lose parent tools | 9 | |
| `finish` refused while unread | 9 | Tick closes wait (#2171); a mid-turn reaction slips (gap 4) |
| Working-line rules | 9 | |
| Reactions both ways, read back | 9 | A reaction wakes the worker on its late reply (#2171) |
| Already Life's | 9 | Hold |
| Action log | 9 | Agents' acts on all three runtimes (#2174); redirections missed; not yet live |

## 4. The attention system (8.6)

| Item | Score | Why |
|---|---|---|
| Screening, bounded, re-screen | 9 | |
| Matter identity | 9 | |
| State machine and closures | 9 | |
| Interrupt decision | 9 | |
| No repeat ping | 9 | |
| Closure on re-read; every matter re-checked | 8 | Closures need a fresh read and stale writes drop (#2172); only messages and voice can be re-read; no sweep night yet |
| Learning from feedback | 8 | Prompt v5 reads his marks; catch's drops are lost (gap 7) |
| Open-matters index | 9 | Marked matters stay in reach |
| Population eval | 8 | A scoped gate now; crashes on a refusal (gap 7) |
| Deletion | 8 | Gap 1 |

The stale-write check covers every writer except his own controls (checked by grep). Only the sweep has a stale-write
test. Live, 4 Dec, before #2172 landed: 67 observer runs, median 37 s, longest 163 s, 3 with no end line (app
restarts). There was no sweep night, no catch run and no stale-write line yet.

## 5. Switching between runtimes (8.9)

| Item | Score | Why |
|---|---|---|
| Native Claude SDK | 9 | |
| Codex app-server, one daemon | 9 | |
| One MCP bridge, no keyless route | 9 | |
| Capabilities object | 9 | |
| Parked sessions reused | 9 | |
| Delta handoff | 8 | Outcomes and failing tests on Claude, pi and bare Codex tools (#2170); code mode lost (gap 2); no "check the workspace first" line |
| Fallback never overwrites | 9 | The delta survives a long wait; an old move can read as a fallback |
| One config folder per pi session | 9 | |
| Bash without secrets | 9 | |
| Guard re-checked at start | 9 | |
| Steer or queue mid-turn | 9 | |

## 6. Spending on every runtime (8)

| Item | Score | Why |
|---|---|---|
| Spending visible and stopped on every runtime | 8 | Scored on code (the owner's ruling). pi misses subagent and search spend mid-turn (gap 3); a Codex helper's spend doesn't count toward its parent; Codex's interrupt has no fallback |

Trace: with an amount set, an agent's own model calls can't loop for hours on any runtime. They are stopped between
turns and after the fifth refused call inside one. Three ways stay open: his own asks (exempt by design), pi subagents,
and a desk that can't answer (fail-open, deliberate).

## 7. Security and memory (n/a)

Every item is owned by a later plan or not taken; the reviewer found each ruling still right.
