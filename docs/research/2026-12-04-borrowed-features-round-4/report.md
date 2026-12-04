# Borrowed features, rescored after round 4 (4 Dec 2026)

Explanation: the rerun of the `score-borrowed` skill after round 4 (`docs/plans/2026-12-04-borrowed-to-nine-round-4.md`,
PRs #2189, #2190, #2191). Four read-only reviewers covered the areas round 4 or main's #2193 (every agent in 300k of
context) touched: 2, 3, 4 and 5. Areas 1 and 6 had no change and keep their round 3 scores. Life `095ddeb0f`. Life's
own agents are stopped for the owner's T3 trial, and the running app may predate round 4, so these scores rest on code,
tests and logs.

| Area | From | After round 3 | After round 4 |
|---|---|---|---|
| 1. When to tell the owner something | Nod | 9.2 | 9.2 (unchanged) |
| 2. How agents run | Nod | 9.5 | 9.5 |
| 3. How agents behave toward the owner | Nod | 9.0 | 9.1 |
| 4. The attention system | Nod | 8.6 | 8.9 |
| 5. Switching between runtimes | Cindy | 8.9 | 9.0 |
| 6. Spending on every runtime | Nod, Cindy | 8 | 8 (unchanged) |
| 7. Security and memory | Nod, Cindy | n/a | n/a |

Both bugs that lost his words or acts are closed in code, each with its tests and regression case: a deletion froze a
matter (#2191), and a reaction was finished away (#2190). Codex code mode is read for handoffs: Life's own parser over
331 real sessions unwrapped 11,997 `exec` calls, leaving only 16 whole. The send guard sees calls nested in code mode,
checked live twice. Area 4's last tenth is a live proof: a sweep night has never run. Area 6 stays at 8 by the
orchestrator's ruling: pi's mid-turn count is moot while the spending stop is off.

## Main gaps, by harm to the owner

1. **A fallback round trip loses his model choice.** Falling back to pi sets the agent's model and effort to null
   (`desk/runtime-fallback.ts:47-51`, `setRuntime` with no session), and `runtime_fallback` keeps only `from_runtime`.
   Back home, the agent runs on the runtime's default model unless a parked session still holds his. Checked by hand.
2. **A deletion that hides every revision of a matter also loses his Done.** If its first source is deleted, the whole
   matter goes, and the next arrival on that thread starts a fresh one with no notified versions: he can be pinged
   again about something he closed.
3. **A steer just as `finish` runs.** His reaction or question steered into a running turn is marked handed, so a
   `finish` already in flight is not refused (`run-agent-turn.ts:451-469`, `agent-wait.ts:129`). On Claude the steer
   then reaches a closed assignment. The window is narrow. Nod refuses by a revision counter.
4. **Claude and Codex compact at a flat 300k** (#2193), not capped to the model's window (Life's table says 200k for
   Claude and 272k for Codex, the latter marked a guess). If a runtime doesn't lower it itself, compaction comes past
   the window. Not checked live; #2193 is another thread's.
5. **Not proven live:** the sweep night, catch-up's re-screen, the eval gate's run and the gate's 5 s speed. All wait on
   an app build with rounds 3 and 4.
6. **Smaller:**
   - Code-mode scripts that print only `.output` give no exit code, and a command built from an array drops out.
   - The eval gate counts any thrown error as a refusal (5 fixtures, 1 may be skipped).
   - Claude and Codex go up to 19 calls without his context after a compaction.
   - `>|` redirects are missed.
   - The guard's `|| exit 2` on Codex's `PostToolUse` would read as a block if the script vanished mid-session.

## 1. When to tell the owner something (9.2)

Unchanged since round 3; see `docs/research/2026-12-04-borrowed-features-round-3/report.md`.

## 2. How agents run (9.5)

| Item | Score | Why |
|---|---|---|
| Large results outside the context | 10 | One window for pi and Claude (#2193); Codex is a platform limit |
| Results wrapped as data | 9 | Codex gets the notice on `PostToolUse` (#2190); grep and downloads unwrapped |
| Dangling call repair | 10 | |
| Compaction from the window | 9 | pi close to Nod; Claude and Codex at a flat 300k (gap 4) |
| Rate limit is not an overflow | 10 | |
| Provider pause; silent timeout | 9 | |
| Stop after repeated invalid calls | 9 | |
| Guard on every call | 10 | `PostToolUse` exits before the checks, so it never refuses a call that ran |
| Mid-turn message queued | 9 | |
| Owner context every request | 9 | Compaction comes sooner now, so the gap after it is more frequent |
| Last few images kept | 10 | |

## 3. How agents behave toward the owner (9.1)

| Item | Score | Why |
|---|---|---|
| Refusal beats grant; later correction narrows | 9 | |
| Helpers lose parent tools | 9 | |
| `finish` refused while unread | 9 | Every kind of his words (#2190); the steer race (gap 3) |
| Working-line rules | 9 | |
| Reactions both ways, read back | 10 | The contract explains `reply.reacted`; it wakes and steers |
| Already Life's | 9 | |
| Action log | 9 | Redirect writes; Codex logs after the call ran (#2190); 3 live lines so far |

## 4. The attention system (8.9)

| Item | Score | Why |
|---|---|---|
| Screening, re-screen | 9 | |
| Matter identity | 9 | Numbers skip after a deletion; notified versions follow sources, so nothing breaks |
| State machine and closures | 9 | |
| Interrupt decision | 9 | |
| No repeat ping | 9 | |
| Closure on re-read; every matter re-checked | 8 | No sweep night has run live |
| Learning from feedback | 9 | Catch-up re-screens what a stale write dropped (#2191) |
| Open-matters index | 9 | |
| Population eval | 9 | Gates interrupts, nudges, false closes, misses; skips refusals (#2191) |
| Deletion | 9 | Bug 1 closed (#2191); gap 2 |

Live, 4 Dec up to 09:24Z (before #2191 can have run): 76 observer runs, median 36 s, longest 232 s, at most 40 items
and 60 matters a run since 02:53Z. No sweep, catch-up or stale-write line yet.

## 5. Switching between runtimes (9.0)

| Item | Score | Why |
|---|---|---|
| Native Claude SDK | 9 | |
| Codex app-server, one daemon | 9 | |
| One MCP bridge, no keyless route | 9 | |
| Capabilities object | 9 | |
| Parked sessions reused | 9 | No fresh start before a smaller-window model (Cindy's `model-window-switch`) |
| Delta handoff | 9 | Code mode read and the workspace line (#2189); outcomes thin where a script prints no exit |
| Fallback never overwrites | 9 | Only the trip home reads as a fallback (#2189); his model lost on it (gap 1) |
| One config folder per pi session | 9 | |
| Bash without secrets | 9 | |
| Guard re-checked at start | 9 | |
| Steer or queue mid-turn | 9 | |

## 6. Spending on every runtime (8)

Unchanged. pi's subagent and search spend counted only at the turn's end is out of scope while the spending stop is off
(the orchestrator, 4 Dec).

## 7. Security and memory (n/a)

Every item is owned by a later plan or not taken.
