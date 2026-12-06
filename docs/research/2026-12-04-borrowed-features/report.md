# Borrowed features, rescored (4 Dec 2026)

Explanation: the rerun of the `score-borrowed` skill after the "borrowed to 9" plan
(`docs/plans/2026-12-03-borrowed-to-nine.md`, PRs #2017 to #2029) and the matters rebuild
(`docs/plans/2026-12-03-matters-rebuilt.md`). Seven read-only reviewers, Life `7d9dfc40f`, Nod `d651cfb`, Cindy
`664534a` (pins unchanged). Life's own agents were stopped for the owner's T3 trial, so scores rest on code and tests,
not live runs. Means are recomputed from the item scores; n/a items are excluded.

| Area | From | 3 Dec | 4 Dec |
|---|---|---|---|
| 1. When to tell the owner something | Nod | 6.2 | 7.7 |
| 2. How agents run | Nod | 5.8 on pi, about 2.5 elsewhere | 7.9 on all three runtimes |
| 3. How agents behave toward the owner | Nod | 6.9 | 7.1 |
| 4. The attention system | Nod | 6.1 | 7.4 |
| 5. Switching between runtimes | Cindy | 4.2 | 8.5 |
| 6. Stopping runaway work (spending only, the rest is a later plan) | Nod, Cindy | 5 | 8 |
| 7. Wake checks with no model (the rest is a later plan) | Nod | 0 | 7 |

No area reached 9. The plan landed what it promised except A2 (feedback and "catch"), and the reviews found new edges.

## Main gaps, by harm to the owner

1. **Agents still work at a bad moment.** Only an agent's own scheduled wake waits out a meeting, Focus or call;
   wakes from arriving events run (`desk/desk-clock.ts:612-650`). Night has no floor without a fresh phone check-in.
2. **The delivery gate is pinned to OpenRouter** (`desk/wakes/gate.ts:253`), against the one-provider rule (checked: the only `begin` that pins an engine). Without an
   OpenRouter key every gate call fails open and every card is delivered with a push.
3. **Old matters are never re-checked.** About 58 come due a night; the sweep takes the 25 newest due
   (`memory/matters/matter-sweep.ts:25,66-72`, `nightly.ts:273`), so the oldest starve.
4. **Helpers keep the door on Claude SDK and Codex.** A Task or `spawn_agent` helper can call `finish`,
   `request_decision` or `set_wait` as its parent (`claude-sdk-runtime.ts:306`, `door-mcp.ts:214`). Unverified live.
5. **Feedback is not learned.** "Useful" and "not useful" have no writer; a "catch" rule never re-reads past items
   (`memory/rule-matches.ts:80`). A2 never landed.
6. **An unpriced model is free and never stopped** (`desk/runtimes/spending-in-turn.ts:97`, `core/prices.ts:41`); the
   main session has no stop at all (`desk/wakes/spending-stop.ts:214`).
7. **The gate and push ignore person and project instructions** (`desk/wakes/gate.ts:387`, `host/decision-push.ts:159` use
   `cardInstructionsOf`, which drops `subjectOfMatter`), while the card door counts them.
8. **Switching a coding agent off pi leaves its worktree** (`desk/t3/coding-worktree.ts:14,47` branch on `"pi"`): the
   new runtime edits his live checkout.
9. **Page watching exists only in the desk's `set_wait`**, not in `events/poll` (his T3 sessions) or matter waits.
   It accepts `http://localhost` and LAN addresses and any file path.

## 1. When to tell the owner something (7.7)

| Item | Score | Why |
|---|---|---|
| Readings in, code decides | 8 | Pure and tested; `importance` now used; pinned to OpenRouter (gap 2) |
| Hold unless the deadline comes first | 7 | Holds stop 3 h before a deadline; night rests on a fresh Focus or the model's clock |
| Ask again only on a real change | 9 | Across agents and source versions; a dismissed or answered card never blocks a repeat |
| A failed read is never a change | 8 | Fixed; `sources/matrix.ts:337` turns a 200 with no `logins` into "never linked" |
| Spending check per task | 8 | Mid-turn on all three runtimes; the stop says "billed" for plan usage (`spending-stop.ts:197`) |
| No background work at a bad moment | 6 | Was 0; only scheduled wakes wait (gap 1) |

## 2. How agents run (7.9)

| Item | Score | Why |
|---|---|---|
| Large results outside the context | 8 | pi and Claude; Claude ignores the window; Codex can't |
| Results wrapped as data | 8 | pi and Claude; Codex gets the notice only |
| Dangling call repair | 9 | Skips aborted answers now |
| Compaction from the window | 8 | No small-window settings |
| Rate limit is not an overflow | 4 | pi 1.6.0 unpatched: a 429 without "rate limit" reads as overflow |
| Provider pause; silent timeout | 8 | Per model, on disk, asks bypass; Codex has no idle timeout of its own |
| Stop after repeated invalid calls | 7 | Fixed on pi; none on Claude and Codex |
| Guard on every call | 9 | Codex hook firing unproven live |
| Mid-turn message queued | 9 | Steer on all three runtimes |
| Owner context every request | 9 | Claude and Codex every 20 calls |
| Last few images kept | 8 | pi only |

## 3. How agents behave toward the owner (7.1)

| Item | Score | Why |
|---|---|---|
| Refusal beats grant; later correction narrows | 7 | One precedence; mixed scopes decided by narrowness alone; gap 7 |
| Helpers lose parent tools | 5 | Down from 7: pi only (gap 4) |
| `finish` refused while unread | 8 | Shared door, every runtime |
| Working-line rules | 8 | `doing` line rules in code; no acknowledgement dedup |
| Reactions both ways, read back | 6 | Never reach the next turn; can't be removed |
| Already Life's (wakes, replay, approval, his words) | 9 | All hold |
| Action log | 7 | Misses settings, directory, agents, corrections, deletions, appointments |

## 4. The attention system (7.4)

| Item | Score | Why |
|---|---|---|
| Screening, bounded, re-screen on rule change | 8 | 40 items per chunk, live since 4 Dec 03:00Z |
| Matter identity | 8 | Pre-3 Dec matters match any primary (`attention-observer.ts:315`) |
| State machine and closures | 9 | Waits, take, defer added on purpose |
| Interrupt decision | 7 | Quiet hours live at the card gate only |
| No repeat ping | 9 | Exact port |
| Closure on re-read; every matter re-checked | 6 | Closure may rest on cited sources (#2055); gap 3 |
| Learning from feedback | 4 | Gap 5 |
| Open-matters index | 7 | The 60 cap binds on 26 of 33 live chunks |
| Population eval | 7 | Fixtures in `bun test`; model eval is a script |
| Deletion | 9 | |

Live (4 Dec): at most 40 items and 60 matters per run, median 34 s, longest 163 s; one run from 03:55Z has no end line.

## 5. Switching between runtimes (8.5)

| Item | Score | Why |
|---|---|---|
| Native Claude SDK | 9 | Warm 5 min, reopened on model change |
| Codex app-server, one daemon | 9 | |
| One MCP bridge, no keyless route | 9 | |
| Capabilities object | 8 | `coding-worktree.ts` still branches on `"pi"` (gap 8) |
| Parked sessions reused | 9 | |
| Delta handoff | 8 | Fixed 8,000 characters, no file or command list |
| Fallback never overwrites | 8 | The trip back from pi carries no delta |
| One config folder per pi session | 9 | |
| Bash without secrets | 8 | Older Claude CLIs leak the door key |
| Guard re-checked at start | 9 | |
| Steer or queue mid-turn | 7 | Main session only; workers queue |

## 6 and 7. Spending; wake checks with no model

| Item | Score | Why |
|---|---|---|
| Spending visible and stopped on every runtime | 8 | Gap 6; Codex interrupts at the 5th call instead of refusing |
| Wake checks with no model | 7 | Page watch built (#2024); gap 9; a PDF with no length never changes digest (`core/web-fetch.ts:41`) |

Trace answers (later plans own them): one yes can't drive two card acts, but a woken agent's blind retry is
unguarded; an agent can loop for hours on an unpriced model, since no turn has a time limit.
