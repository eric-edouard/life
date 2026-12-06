# Borrowed features, rescored after round 5 (4 Dec 2026)

Explanation: the rerun of the `score-borrowed` skill after round 5 (`docs/plans/2026-12-04-borrowed-to-nine-rounds.md`,
PRs #2201, #2202), at Life `4f96cbdc8`. Three read-only reviewers covered the areas round 5 touched: 3, 4 and 5.
Areas 1, 2 and 6 have not changed since round 4. The scores rest on code, tests and logs. Life's own agents are stopped
for the owner's T3 trial, and the app was swapped several times today.

| Area | From | After round 4 | After round 5 |
|---|---|---|---|
| 1. When to tell the owner something | Nod | 9.2 | 9.2 (unchanged) |
| 2. How agents run | Nod | 9.5 | 9.5 (unchanged) |
| 3. How agents behave toward the owner | Nod | 9.1 | 9.1 |
| 4. The attention system | Nod | 8.9 | 8.9 |
| 5. Switching between runtimes | Cindy | 9.0 | 9.1 |
| 6. Spending on every runtime | Nod, Cindy | 8 | 8 (out by ruling) |
| 7. Security and memory | Nod, Cindy | n/a | n/a |

All three round 5 gaps are closed in code, each with its regression case:
- A fallback round trip keeps his model and effort (#2202; area 5 item 7 is now 10).
- His words steered in while `finish` runs are never finished away (#2202), matching Nod's revision counter.
- A deletion that hides a matter he closed no longer lets the next one push (#2201).

Area 4's last tenth is still the sweep: there is no live proof that it ran, and it logs nothing on success, so a quiet night
and a missing one look the same.

## Main gaps, by harm to the owner

1. **The read-time `private` mark gets stored** (#2201's own bug). The sweep's re-check (`attention-sweep.ts:122-128`)
   and his card controls (`attention-controls.ts:23`, `applyControl`) copy the matter as read, mark included, so the
   new revision writes `delivery: "private"` to disk. The matter stays silent after the mark would have lapsed.
2. **The hidden closure's match is broad.** It matches the same app and exactly the same people for 30 days. A
   deletion of a closed one-person matter mutes every new matter with that person on that app, including a
   strong, high-impact one with a deadline, which Nod pushes even in quiet hours. A closure the model made, not him,
   also counts.
3. **The sweep is silent on success** (`host/nightly.ts:231` logs only errors), so area 4 item 6 can't be proven live.
4. **Two parallel `finish` calls in one step:** the first is refused and applies the steered words; the second passes
   without the model having read them. Nod's single atomic check refuses both.
5. **Smaller:**
   - After a second fallback, the pi turn reads "you are back on it from pi" (`desk/door/agent-moves.ts:666-685`). The delta is right; the sentence is wrong.
   - The T3 trial's watcher logs every steered ask as answered (`tools/t3-life-poc/asks.ts:334`). That file belongs to the steer thread.

## 3. How agents behave toward the owner (9.1)

| Item | Score | Why |
|---|---|---|
| Refusal beats grant; later correction narrows | 9 | |
| Helpers lose parent tools | 9 | |
| `finish` refused while unread | 9 | Steered words refuse once and are never consumed unread (#2202); gap 4 |
| Working-line rules | 9 | |
| Reactions both ways, read back | 10 | |
| Already Life's | 9 | |
| Action log | 9 | |

## 4. The attention system (8.9)

| Item | Score | Why |
|---|---|---|
| Screening, re-screen | 9 | |
| Matter identity | 9 | |
| State machine and closures | 9 | |
| Interrupt decision | 9 | The gate reads the `private` mark |
| No repeat ping | 9 | |
| Closure on re-read; every matter re-checked | 8 | No live proof of a sweep; no success log (gap 3) |
| Learning from feedback | 9 | |
| Open-matters index | 9 | |
| Population eval | 9 | |
| Deletion | 9 | The hidden closure (#2201); gaps 1 and 2 |

Live, 4 Dec: 82 observer runs, median 38 s, longest 232 s, 3 with no end line. The night ran 22:03 to 22:53Z and ended
ok, with no sweep line either way. No catch-up run.

## 5. Switching between runtimes (9.1)

| Item | Score | Why |
|---|---|---|
| Native Claude SDK | 9 | |
| Codex app-server, one daemon | 9 | |
| One MCP bridge, no keyless route | 9 | |
| Capabilities object | 9 | |
| Parked sessions reused | 9 | No fresh start before a smaller window |
| Delta handoff | 9 | Wording after a second fallback (gap 5) |
| Fallback never overwrites | 10 | Model and effort kept and restored (#2202) |
| One config folder per pi session | 9 | |
| Bash without secrets | 9 | |
| Guard re-checked at start | 9 | |
| Steer or queue mid-turn | 9 | |

## Unchanged

Areas 1, 2 and 6: see `docs/research/2026-12-04-borrowed-features-round-4/report.md`. Area 7: n/a.
