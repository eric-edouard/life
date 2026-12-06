# Borrowed features, rescored after round 2 (4 Dec 2026)

Explanation: the rerun of the `score-borrowed` skill after round 2 (`docs/plans/2026-12-04-borrowed-to-nine-rounds.md`,
PRs #2122, #2125, #2129, #2130, #2133, #2139, #2140, #2152). Six read-only reviewers (areas 6 and 7 shared one), Life
`1f746eb75`, Nod `d651cfb`, Cindy `664534a` (pins unchanged). Life's own agents were stopped for the owner's T3 trial,
so scores rest on code, tests and a few hours of live logs. Means are recomputed from the item scores; n/a items are
excluded. New "Not taken" rulings of 4 Dec: the card hold is the only hold (area 1 item 6), no default night, and
wake checks with no model (area 7 item 8).

| Area | From | 4 Dec, before | 4 Dec, after round 2 |
|---|---|---|---|
| 1. When to tell the owner something | Nod | 7.7 | 8.4 |
| 2. How agents run | Nod | 7.9 | 8.9 |
| 3. How agents behave toward the owner | Nod | 7.1 | 8.4 |
| 4. The attention system | Nod | 7.4 | 8.3 |
| 5. Switching between runtimes | Cindy | 8.5 | 9.0 |
| 6. Spending on every runtime (the rest is a later plan) | Nod, Cindy | 8 | 8 |
| 7. Security and memory | Nod, Cindy | 7 | n/a (nothing left to score) |

One area reached 9; area 2 is a tenth short. Every round 2 PR landed what it promised, except three items the runtimes
forbid (old images on Claude and Codex, rewriting a Codex result). Checked by hand: the two bugs ranked 1 and 4 below.
One reviewer's claim that an unpriced model still counts as free is wrong: #2129 prices it at its runtime's dearest row
(`core/prices.ts:187`).

## Main gaps, by harm to the owner

1. **A model write can undo his controls.** Attention writes append a revision with no check that the stored one is
   still the one the model read (`memory/matters/matter-store.ts:25`). A sweep or arrival run of 30–290 s that read a
   matter before his Dismiss, Done, mark or Reopen writes it back open. Nod locks the row (`proactivity.ts:1585`).
2. **A tick's close can drop his words to an agent.** The 2-hour no-card close and the matter-over close
   (`desk/wakes/hand-out-tick.ts:141`, `matter-net.ts:484`) close a turn holding his unread `ask.spoken` as `finished`; his
   words are marked consumed and never acted on.
3. **Live, the gate mostly times out.** 3 of 4 gate verdicts on 3–4 Dec hit the 10 s limit on the `"deep"` tier
   (`desk/wakes/gate.ts:37,268`), so importance and evidence rarely apply; cards arrive unread, now without a push. The logs
   still name the pre-#2130 rule, so the running app may predate it.
4. **A card the gate never read still pushes.** Past `PENDING_FOR` an ungated card becomes `delivered` with no
   `silent` (`memory/decisions/decision-delivery.ts:36-38`), against #2130's rule that a failed gate never pushes.
5. **The spending stop never fires live.** His settings carry no monthly amount and no budget line, and Life has no
   default (Nod falls back to $5), so `spendingStopNow` returns null on every runtime. A default amount is his call.
6. **A spilled result read back is unwrapped.** `Read`/`read` are neither wrapped nor spilled
   (`desk/runtimes/tool-results.ts:48,94-100`): a large web page spilled to a file comes back as plain text, around
   the data wrapper.
7. **A non-bad-moment hold ends without looking at the moment** ("not now", `quiet`, `batch`, reply time:
   `decision-delivery.ts:51-54`), and a high urgency reading beats a meeting or Focus (`gate.ts:144`), where Nod
   needs strong, high-impact evidence and a deadline inside the quiet span.
8. **Feedback barely changes what Life does.** A not-useful mark stops pushes for that matter only; the observer's
   prompt never reads `feedback`, and marked closed matters leave the index (Nod keeps them in its 30).
9. **The spending card's "keep going" option is found by English words** (`desk/wakes/spending-stop.ts:33`): French labels
   can loop a stop card.

## 1. When to tell the owner something (8.4)

| Item | Score | Why |
|---|---|---|
| Readings in, code decides | 8 | His provider now (#2130); live calls mostly time out (gap 3) |
| Hold unless the deadline comes first | 8 | One bad-moment rule; non-bad-moment holds end unchecked, urgency beats a meeting (gap 7) |
| Ask again only on a real change | 9 | Matches Nod |
| A failed read is never a change | 9 | `readLogins` throws (#2130); the last good sign-in lives only in memory |
| Spending check per task | 8 | Mid-turn on all three; "keep going" matched by English words (gap 9) |
| No background model work at a bad moment | n/a | The card hold is the only hold (4 Dec) |

## 2. How agents run (8.9)

| Item | Score | Why |
|---|---|---|
| Large results outside the context | 8 | pi from the model's window; Claude from a fixed 200k row; none on Codex (see below) |
| Results wrapped as data | 8 | pi and Claude; a spilled file read back is unwrapped (gap 6); Codex notice only |
| Dangling call repair | 9 | Reads file order, not pi's active branch |
| Compaction from the window | 9 | Small windows now (#2140); no small-window output cap |
| Rate limit is not an overflow | 9 | Nod's four patterns patched into pi 1.6.0's bundle; redo on a pi bump (#2142) |
| Provider pause; silent timeout | 9 | Codex 2-minute timer (#2139); Claude's covers the first byte only |
| Stop after repeated invalid calls | 9 | One counter on all three runtimes; Codex can't see unknown function names |
| Guard on every call | 10 | Proved live on Codex (`codex-live.test.ts`) |
| Mid-turn message queued | 9 | Workers steered (#2140); a steer accepted as the turn ends is handed again |
| Owner context every request | 9 | Every 20 calls on Claude and Codex (no per-request hook) |
| Last few images kept | 9 | pi only; Claude and Codex let no host trim history |

Codex: `updatedMCPToolOutput` is refused, but a `PostToolUse` block with a reason replaces the result (Codex hooks
docs). Spill and wrap are possible there at the cost of a "failed" status; #2139 judged that worse.

## 3. How agents behave toward the owner (8.4)

| Item | Score | Why |
|---|---|---|
| Refusal beats grant; later correction narrows | 8 | One reader at gate, push and card door (#2130); the Later timing reads the matter's lines only (`answer-check.ts:317`) |
| Helpers lose parent tools | 9 | Proved live on Claude SDK and Codex (#2129) |
| `finish` refused while unread | 8 | Tick closes skip the check (gap 2) |
| Working-line rules | 9 | Repeat dedup (#2125) |
| Reactions both ways, read back | 8 | Replaceable, removable, read back (#2152); a reaction starts no turn |
| Already Life's (wakes, replay, approval, his words) | 9 | All hold |
| Action log | 8 | Settings, directory, agents, corrections, deletions, appointments (#2125); agents' shell, file and web acts absent |

## 4. The attention system (8.3)

| Item | Score | Why |
|---|---|---|
| Screening, bounded, re-screen on rule change | 9 | Bound counts index and rules; re-screen without re-reading appointments (#2152) |
| Matter identity | 9 | `primaryOfMatter`, no migration (#2133) |
| State machine and closures | 9 | |
| Interrupt decision | 9 | Quiet hours n/a (the gate holds every push) |
| No repeat ping | 9 | |
| Closure on re-read; every matter re-checked | 7 | Oldest-due first, each within 7 nights (#2133), not yet run a night; closure may rest on cited sources (#2055); gap 1 |
| Learning from feedback | 7 | Marks, Reopen, catch (#2152); gap 8; catch drops voice and cuts silently at 25 chunks |
| Open-matters index | 8 | Relevance-ranked, cap never hit since; marked closed matters leave it |
| Population eval | 7 | Fixtures in `bun test`; the model eval blocks nothing |
| Deletion | 9 | |

Live (4 Dec, after #2133 at 06:20Z): 0 to 38 matters a run, the cap never hit; median 37 s, longest 163 s. Runs with
no end line were cut by app restarts, which `run-log` reads as unfinished. No sweep night and no catch rule yet.

## 5. Switching between runtimes (9.0)

| Item | Score | Why |
|---|---|---|
| Native Claude SDK | 9 | |
| Codex app-server, one daemon | 9 | |
| One MCP bridge, no keyless route | 9 | argv path gone (#2129) |
| Capabilities object | 9 | `"pi"` branch deleted; `readSessionFolder` |
| Parked sessions reused | 9 | |
| Delta handoff | 9 | Files and commands, 1/16 of the window (#2122); no command outcomes; Codex `local_shell_call` dropped |
| Fallback never overwrites | 9 | The trip back carries pi's delta; lost if the next turn is over a day later (`move-read.ts:230`) |
| One config folder per pi session | 9 | |
| Bash without secrets | 9 | Old Claude CLIs refused (#2129) |
| Guard re-checked at start | 9 | |
| Steer or queue mid-turn | 9 | Workers steered on all three (#2140) |

## 6. Spending on every runtime (8)

| Item | Score | Why |
|---|---|---|
| Spending visible and stopped on every runtime | 8 | Logic matches Nod on all three (#2129); live it never fires with no amount set (gap 5) |

Trace: one agent looping for hours on an unpriced model is stopped once an amount exists; live, with none set, nothing
stops it but the invalid-call stop and Codex's silence timer.

## 7. Security and memory (n/a)

Every item is owned by a later plan or not taken (`areas.md`); the reviewer found each ruling still right.
