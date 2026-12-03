# Borrowed features, scored (3 Dec 2026)

Explanation: how well Life implements what it took from Nod (n8n-io/nod, `d651cfb`) and Cindy (makecindy/cindy,
`664534a`), scored out of 10 by seven read-only reviewers at Life `e8d961c98`. The rubric and briefs are the
`score-borrowed` skill (`.claude/skills/score-borrowed/`); rerun it to update this. The fixes are planned in
`docs/plans/2026-12-03-borrowed-to-nine.md`. Findings marked (checked) were confirmed on the live Mac.

Scope (3 Dec, the owner): most of areas 6 and 7 belongs to four later plans of the owner's (Trust & Safety, Execution
Reliability, Procedural Skill Memory with Aggregate Recall and Eval Rigor, Credential Handoff). Those items stay in
the tables below for the record but no longer count; see the skill's `areas.md`.

| Area | From | Mean |
|---|---|---|
| 1. When to tell the owner something | Nod | 6.2 |
| 2. How agents run | Nod | 5.8 on pi, about 2.5 on Claude and Codex |
| 3. How agents behave toward the owner | Nod | 6.9 |
| 4. The attention system | Nod | 6.1 |
| 5. Switching between runtimes | Cindy | 4.2 |
| 6. Never repeating an action; stopping runaway work | Nod, Cindy | 4.0 |
| 7. Security and memory | Nod, Cindy | 1.9 |

## 1. When to tell the owner something

| Item | Score | Why |
|---|---|---|
| Readings in, code decides | 7 | `gate.ts:81-135` is a pure rule and tested; the `importance` reading is never used; a `quiet` instruction is skipped when the call fails (`gate.ts:83`) |
| Hold unless the deadline is near | 7 | Live signals replace fixed quiet hours; night rests on the model reading the time |
| Ask again only on a real change | 8 / 5 | Attention store: a faithful port. Cards: any non-empty `changed` passes, and only within one agent (`card-problems.ts:347`) |
| A failed read is never a change | 5 | A failed bridge read removes the sign-in ask, and an unreadable 200 raises a false one (`fix-checks.ts:95-109`) |
| Spending check per task | 6 | Inside a turn on pi only; between turns elsewhere |
| No background work at a bad moment | 0 | Work runs, and only its card is held |

Also: a burst of over 9 cards can pass ungated after `PENDING_FOR` (`decision-delivery.ts:21-36`, not measured).

## 2. How agents run

| Item | Runtimes | Score | Why |
|---|---|---|---|
| Large results outside the context | pi | 6 | Fixed 20k cap, head-only preview |
| Results wrapped as data | pi | 6 | No notice explains the wrapper; Claude and Codex unwrapped |
| Dangling call repair | pi | 6 | Doesn't skip aborted answers, so a resume can fail every time (`pi-session-repair.ts:37-52`) |
| Compaction from the window | pi | 8 | Sound |
| Rate limit is not an overflow | pi | 5 | Status codes not excluded |
| Provider pause; silent timeout | pause all, timeout pi | 5 | Any failed turn counts; not per model; lost on restart; doubles during a pause |
| Stop after repeated failures | pi | 3 | Never resets on success, counts every non-zero exit: kills ordinary coding turns (`pi-connection.ts:164-172`) |
| Guard on every call | all | 8 | Fails closed; Codex MCP coverage unverified |
| Mid-turn message queued | all | 5 | One turn per ask; no steering |
| Owner context every request | pi; prepended elsewhere | 6 | Sinks in long Claude and Codex turns |

## 3. How agents behave toward the owner

| Item | Score | Why |
|---|---|---|
| Refusal beats grant; later correction narrows | 5 | Time order ignored; `effectOf` and `gate.ts:152` disagree on precedence |
| Helpers lose parent tools | 7 | pi only; Claude helpers likely keep the door (unverified) |
| `finish` refused while unread | 7 | Sound, different mechanism |
| Working-line rules | 7 | Main session in code; agents' `doing` line has no rules; `search` step shows the raw query |
| Suggested asks (`follow`) | 3 | Required, stored, never shown |
| Reactions | 7 | Wired end to end; can't be removed; never read |
| Idempotent wakes | 9 | |
| Stranded turn never replayed | 8 | |
| Approval bound to content | 8 | |
| Owner's words as authority | 6 | Checks the quote exists, not that it allows the act |

## 4. The attention system

| Item | Score | Why |
|---|---|---|
| Screening | 5 | No input cap; the bypass sends nearly everything to Stage 2 |
| Matter identity | 5 | No primary source record |
| State machine | 8 | Faithful |
| Interrupt decision | 6 | No quiet hours, deadline exception or pending delivery |
| No repeat ping | 7 | |
| Closure | 6 | (checked) the 429 migrated matters have no next check and no deadline, so they are never re-checked |
| Feedback learning | 3 | `useful`/`not_useful` never written; `catch` never re-applied; `what-to-ask` still offered and read by nothing |
| Eval | 5 | No committed fixtures; never used as the gate |
| Read loop | 7 | |
| Deletion | 9 | |

Live (checked, 3 Dec): every run sends all 429-431 matters; 3 new items take 72-111 s; a 2,360-item batch went in one
call. Bugs: all-rejected runs never save their seen list (`attention-arrival.ts:355-366`); the sweep can reopen a
closed matter through a colliding key (`attention-sweep.ts:146-161`); an invented id creates a matter
(`attention-observer.ts:291-311`); a rejected sweep stays due forever (`attention-sweep.ts:157`); the event id comes
from the last-listed source (`arrival-route.ts:105`). The old lone-matter path still makes cards with no attention
judgment (`attentionBookOf`).

## 5. Switching between runtimes

| Item | Score | Why |
|---|---|---|
| Native Claude SDK | 7 | New subprocess each turn |
| Native Codex app-server | 6 | Cold start each turn |
| ACP retired | 9 | |
| One MCP bridge | 2 | Two paths; keyless `/session/<ref>` route remains |
| Capabilities object | 2 | Branches on runtime names |
| Parked sessions | 5 | No age or model watermark |
| Delta handoff | 2 | Still a model-written notes turn |
| Non-destructive fallback | 3 | Move to pi is permanent; a failed resume rolls back |
| pi config per session | 5 | Shared `settings.json` races |
| Bash without secrets | 7 | Door key in Claude's Bash env on older CLIs |
| Guard per adapter | 8 | Codex trust hash cached once per process |
| Input coordination | 1 | Absent |

## 6. Never repeating an action; stopping runaway work

| Item | Score | Why |
|---|---|---|
| Turn fencing | 4 | Door calls bind to the open turn, not the run |
| Outside action = uncertain | 3 | Sends and Ask Life only; agent turns re-woken on the same answer |
| Begun-turn time limit | 5 | Unbegun turns only |
| Tool-loop guard | 0 | |
| Stall watchdog | 2 | Ask Life only |
| Spending on every runtime | 5 | `cost_usd` filled by pi only |
| Boot-session lock reclaim | 7 | Wall-clock estimate; pid reuse |
| Pending steps survive restart | 6 | |

## 7. Security and memory

| Item | Score | Harm | Why |
|---|---|---|---|
| Isolated trust check | 2 | High | Text-pattern guard only |
| Login codes and links withheld | 2 | High | (checked) `redact()` passes "Your verification code is 482913" and magic links |
| Owner-started gate | 3 | Med | |
| Injection evals | 1 | High | |
| Aggregate recall | 3 | Med | Waits on #2003's diagnosis |
| Credential handover | 0 | Med | #981 parked on four decisions |
| Learned procedures | 0 | Low | |
| Wake checks without a model | 0 | Low | |

Licence: the Apache notice for logic adapted from Nod, missing since the 26 Nov global audit, is added with this report (`NOTICE`, `licenses/Apache-2.0.txt`, shipped in Life.app).
