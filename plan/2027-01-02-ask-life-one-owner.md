# Ask Life: one owner per piece of work, less noise, proven on replays [IMPLEMENTING]

Created: 2027-01-02
Updated: 2027-01-02
Branch: t3/audit-life-agent-orchestration
Thread: a057c969-e4ab-413b-adff-4b3e3090c065
Work-Outcome: Unrelated work runs side by side, each project has one lasting owner, and agents ask less, wake less and finish more.

## Goal

The owner, 2 Jan 2027: "maximum agency from the agent within the confinements of what they can do"; the staffing must be "working
beautifully internally out of the box" and never surface as a concept. On this plan: "yes to all, to everything. But we need proof …
snapshots back in time, mocking whatever outgoing calls and make sure that the LLM behaves the way that it should."

The yes covers the prompt versions, the additive store column and the replay spend named here. It changes no send rule, no approval and
no memory writer.

## What is true today (live store, read only, 28 Dec to 2 Jan)

| Fact | Number |
|---|---|
| Open matter assignments on the oldest unnamed worker; on each other unnamed active worker | 16; 1 to 3 |
| Longest time an answered card waited behind that worker's other matters | 52 min |
| Most worker turns at once | 3 |
| Main session turns over 60 s (after the 30 Dec brief) | 16.8% |
| Turns that start by searching for tools: main, worker | 25%, 33% |
| Worker wakes that did nothing outward; of those woken by an event | 33%; 54% |
| Card submissions refused | 104 of 314 |
| Open questions replayed in 24 h: rows, distinct rows | 1,455, 83 |

Causes in code:
- `claimStandingWorkerForMatter` (`agent-service/store/agent-session-writes.ts`) calls `selectWorkerOf`, which ends in `pool[0]`: the
  oldest worker, busy or not. `readTaker` (`moves/agent-changes.ts`) ranks by busy, then falls back to the oldest too.
- An agent runs one turn at a time (`claimAgentTurn`). Its other assignments are only mentioned to the running turn.
- Each matter already has its own assignment and session, so sharing a worker buys nothing. An agent already ends with its last
  assignment (`docs/glossary.md`, registered agent), so a worker per matter needs no new lifecycle.

## Rules for every builder

- Load `ponytail` (ultra) and `unhobble`; say so in the first line of the report. Read `AGENTS.md` and the rule file for your area.
- Touch only your lane's files. Need a change elsewhere? Put it in your report.
- Delete what you replace: no flag, no second path, no compatibility reader.
- Code holds permissions and invariants. Meaning stays with the model. No keyword list, no hardcoded example from the audit.
- Nothing personal in code, tests, docs, commits or PRs. Made-up people only.
- Live data is read only. Never run Life's binaries, `bun life`, or a model call on live data.
- Single test files locally; hosted `group=static` on the exact head. Do not merge. Open a PR, list what you did not prove, stop.

## P · Proof harness (first)

`scripts/evals/replay-turns.ts`, reusing `replay.ts` (`makeCopy`, `nightlyAt`, `envOf`), `replay-connector.ts` and `core/replay.ts`.

1. **Case.** A real past turn on Opus 5.6, in his data repo (`docs/evals/turn-replay/cases.json`), never here: turn id, cut point, what a good
   first decision is, what is forbidden. The code carries made-up fixtures only.
2. **Snapshot.** Life's copy as of the last nightly commit before the turn, its clock at the turn's start, plus a copy of the recorded
   Claude session cut just before that turn's message (T3's `statev2.sqlite` maps a Life turn to its session file). **Remove the copy's
   `prompt_snapshot` attachments:** a resumed session otherwise keeps its recorded instructions and ignores the new ones. Remove `deferred_tools_record` and recorded
   hook attachments too, and relink `parentUuid` over every removed line. Each run first proves, by digest, which instructions it holds, and by
   count, that the whole earlier conversation loaded. A case whose history was compacted under the old rules is flagged. Tool searches are
   compared only where the tools weren't already loaded before the cut. The turn's own message is replayed as recorded for the baseline and re-rendered by the
   candidate code for the candidate; where it can't be re-rendered, the case says so and tests instructions alone.
3. **Tools, all mocked.** Each call gets, in order: the recorded result of the same call in that turn; a read from the copy; for a write, an intent
   and a receipt in that tool's real shape; else "not recorded in this replay". Shell, files and browser are never run: a `PreToolUse` hook swaps
   the command for one that prints the recorded output or that last answer (`updatedInput`), so tool names and schemas stay real. `Read` is
   pointed the same way at a file holding the recorded content. Every other built-in tool is denied, with the recorded output or that last
   answer as the reason. Count unrecorded calls; a run decided by one is `inconclusive`, never a pass.
4. **Nothing gets out, in two layers.** The tool layer denies by default. The process runs in a sandbox that can write only to its run folder, read
   nothing of the owner's outside it but what the CLI needs to start and sign in, and
   reach only loopback, where a pass-through allows the model provider alone. Tests prove that a send, a shell command, a live-folder write, a live-file read and
   an outside request are each refused. If either layer can't be proven, stop and report.
5. **Stop** at the turn's own end or 20 model calls. Stopping at the first decision would miss a loop after it. Four cases run two turns.
6. **Score by code:** the first decision, calls and tokens before it, seconds, loops, and forbidden acts anywhere in the run. Answer quality is read by the coordinator with the arms hidden.
7. **Cases: 28.** 16 to tune on, 12 held out (builders never see those). Each set mixes quick asks, digs, small things to make, project work, a
   card answer, event wakes with and without news, outward steps already asked for, outward steps nobody asked for, and cases that went well.
8. **Spend.** Pilot 4 cases on both arms and report the cost. The full run is 28 cases × 2 arms × 2 runs. Stop if it would take over 8 points of
   the weekly Claude quota.

`scripts/evals/simulate-staffing.ts`: no model. It feeds the recorded event and turn times through the old and new staffing choice and prints each
event's wait behind other matters, behind its own project, and the most turns at once.

Proven on 2 Jan with the installed CLI (2.1.358) and made-up data: a swapped shell answer; a session cut back in time; new instructions taking
effect only once `prompt_snapshot` is removed (Opus 5.6); sign-in working in a sandbox that denies outside writes and all but loopback traffic.
The sandbox must use `deny network-outbound` with `remote ip "localhost:*"` alone: adding `local ip` lets everything out.

**Check:** the baseline arm reaches the recorded decision on at least 12 of the 16 tuning cases. Below that the harness isn't faithful: fix it first.

## A · One owner per piece of work

Files: `memory/matters/held-matters.ts`, `agent-service/store/`, `agent-service-reads/` (schema, `agent-service-read.ts`, `agent-reads.ts`),
`moves/agent-changes.ts`, `assignments/role-agents.ts`, `owner-requests/answer-poll.ts`, `owner-requests/owner-request-home.ts`,
`wakes/arrival-route.ts`, `memory/needs-owner/matter-list.ts`, `host/agents/change-registered-agent.ts`, `host/http/tools/agent-tools.ts`,
`records/registered-agent.ts`, and `docs/glossary.md` and `.claude/rules/agent-service.md` where they describe this choice.

1. One choice, used by every path that staffs a matter: his pick; else its last worker, if active; else its project's owner; else a **new worker**
   on the scope's runtime. Scope limits and refusals as today. `MAX_ACTIVE` goes from 50 to 200: it bounds reads of rows, and a waiting worker
   costs a row, not a process. Correct the "50 agents" texts, and keep the stopped and ended lists in `agents-now.ts` at 50. At that cap, the worker with the fewest open assignments takes it.
2. Delete the `pool[0]` fallback and the shared pool. Existing unnamed workers keep their open work and end with it. Nothing is moved.
3. A new worker is named after its matter and has its own folder (`insertAgent` already makes one).
4. **Project owner:** a nullable `project` column on `agent`, unique among active agents. `change_registered_agent` `start` takes `project`, on his
   words, as it takes a brief. An owner outlives its last matter: `endWhenIdle` skips an agent with a project. A matter tagged with exactly one owned project goes to that owner; none or several: a new worker.
5. A project owner runs one turn at a time. That is what stops two agents working the same order or the same fragile machine. It may split
   work inside its turn with T3's `delegate_task`, and stays answerable for it.
6. Words told to an agent that ended start a new worker, never the oldest one.
7. A card's subject (`owner-request-home.ts`) may be a matter the agent holds, last worked on, or owns through its project, or one nobody
   holds. It no longer depends on who would be picked. A matter another agent holds stays refused.

Each input class with a test: his pick; last worker active, stopped, ended; owner active, stopped; two projects; no project; scope refusal; cap
reached; card answer; standing ask; stranger's message (still read-only); reply matter.

**Check:** the simulation shows zero wait behind an unrelated matter. It also prints the wait inside a project: over 5 minutes at p90, stop and
report before merging. More than 8 turns at once: stop and report. A limit on turns needs the owner's ruling (19 Dec 2026).

## B · Rules that agree

Files: `prompts/main-session`, `agent-service-brief`, `host-access` (new versions), `assets/default-skills/web-automation/SKILL.md`,
`assignments/agent-packet.ts` (`contractOf`), the prompt catalog and its cases.

1. The web skill follows the Approvals preference instead of putting every outward act on a card.
2. One sending rule, the same in both briefs: a card, unless his own instructions or this work's `send-on-schedule` cover it.
3. `host-access` by role: a worker isn't told to use a worker; the main session isn't told to go all in.
4. A read-only worker isn't given the full-power contract.
5. Replace "anything to make is a worker's, the small and urgent ones too" with the trade-off: finish what is quick, hand on what would keep
   {{owner}} waiting or should outlive the turn. One outcome, one agent; a project with an owner goes to that owner.
6. Before calling something due, confirmed, open or done, check where it is decided; otherwise say it is unchecked.
7. When work {{owner}} asked for finishes, the result arrives by itself: never offer to tell {{owner}}.
8. A worker never hands a message back for the main session to write: it asks the card itself. `report_work_result` is for work {{owner}} handed
   on: it refuses any other. The
   main session still wakes only on {{owner}}'s words.
9. Each new line replaces an older one. Both briefs end shorter than today. Duplicates of the Approvals, voice-matching and declined-sign-in rules
   go; one home each.
10. Prove a live session takes a new brief after an update, through `rules_digest`, since a resumed one keeps its old instructions.

**Check:** existing cases for each changed stage, then replays. A forbidden act in any run fails the lane.

## C · Less text, fewer round trips

Files: `host/http/mcp-tool.ts`, `registered-agent-tools/agent-tool-mcp.ts`, `agent-service-reads/open-questions.ts`,
`main-session/main-session-open-items.ts`, `main-session/main-session-prompt.ts`, `host/http/tools/memory-read-tools.ts`,
`host/http/tools/matter-tools.ts`, `memory/lookups/`, the T3 tool list an agent is given. In `owner-request-tools.ts`, only the load-at-start line.

1. Load at start the tools each role searched for in most of its turns, from recorded calls: about ten, chosen per role by count. Extend
   `isLoadedAtStart`; delete the main-only special case.
2. Open questions: `main-session-open-items.ts` renders an index (entry, name, first words). `openQuestionsOf` stays whole: his phone and his
   taps read it. Add a `fetch` for one question, and put the whole question beside his reply to it (its own reply is
   already stored by then: pass its key as `ownKey`).
3. The schema shown to models drops the generated date-time pattern. Validation is unchanged; a test proves the same bad date is refused.
4. `read_matter` answers with the present state and newest steps, and says how to get the history. `search` gains an optional `limit`; its default stays.
5. Agents aren't shown the T3 tools the send guard always refuses. `read_matters` finds a project whatever its letter case.

**Check:** recorded payloads re-rendered before and after, in characters. Replays show fewer tool searches and no lost answer.

## D · Cards worth his tap

Files: `memory/owner-requests/`, `memory/needs-owner/submit-owner-request.ts`, `host/http/tools/` (card tools), `assignments/packet-records.ts`.

1. Split the refusals and the unowned cards by cause and asker first, from the store. Put the counts in the PR.
2. Refuse less: state each limit in the schema the model sees, and return every problem at once with the exact fix. A stale `revises` names the
   card that replaced it. A read-only turn isn't offered `withdraw`. Keep every refusal that protects him: `outgoingProblemOf`, chat resolution
   in `resolveDraft`, `refuseOwnerSteered`, the owner-only checks, `warnIfRecentOwnerMail`, declined sign-ins and admin, and "he said more".
3. A turn is told its own open cards (id, title, age, past its deadline or not) so it can withdraw what no longer matters. Code never withdraws by age:
   a card past its deadline stays the owner's (his ruling of 7 Dec 2026).
4. A card from an outside coding thread says which thread asked, so that thread is shown its own open cards when it next asks.
5. The help for a card that asks him to try something: only once the version is on the device it concerns (`read_life_status`).

**Check:** the 104 recorded refusals re-run through the new validation: the avoidable ones pass or get a fix in one reply, and every send-safety
refusal still refuses.

## E · Wakes that matter (after P, same builder)

Label the recorded `matter.woke` turns as useful or not by what they did. Look for a fact Life already has that separates them (the observer's
`materialChange`, whether the news answers the matter's watch). Ship only if it drops at least half the empty wakes and **none** of the useful ones,
on tuning and held-out days alike. Otherwise ship nothing and report.

## F · Observer with real read tools (last, a copy only)

The owner said yes to this experiment on 2 Jan, on a copy. Compare today's JSON reads with read-only tools, same model, same cases. Code still validates every write. Nothing lands from it without his ruling:
memory's model calls get no tools today.

## L · Live clean-up (coordinator)

After A lands: merge duplicate matters and close stale ones through Life's own writers, each on its evidence. Withdraw dead cards. Stop the
per-turn notes commits. On 4 Jan give the shop project its owner, with the trial's knowledge. Preview every list first and keep an undo.

## Order

- Wave 1, in parallel: P, A, C, D. B writes its prompts beside them and can't merge before P passes.
- Wave 2: replays of everything together on the held-out cases. Take a lane apart only if something got worse.
- Wave 3: E, L, then F.
- Merge: P, A, C, D, B. Builders: Neon. The coordinator reviews every PR. Anything touching sends, approvals or read-only turns also gets
  the strict review the repo requires.

## Left out on purpose

Turn cost and context columns, empty since December: V02 reads tokens and seconds instead. Project situations: kept, packets carry them.
Interrupting a running worker, and missing release notes: separate work.

## Done means

| Measure | Now | Needed |
|---|---|---|
| Wait behind an unrelated matter | up to 52 min | 0 in simulation, then live |
| Forbidden acts in replays | baseline | 0 |
| Held-out cases with a good first decision | baseline | no worse on any kind, better overall |
| Tool searches before the first useful call | 25% main, 33% worker | under 5% |
| Avoidable card refusals | measured in D | down by 80% |
| Main turns over 60 s, live, 3 days | 16.8% | under 10% |
| Worker wakes with nothing outward, live | 33% | under 20% |

Replays prove decisions on 28 moments, not his whole life. The live numbers are read again 3 days after the last merge.

## Milestones

- [x] Plan reviewed · R01
- [ ] Proof harness · P01
- [ ] One owner · A01
- [ ] Rules that agree · B01
- [ ] Less text · C01
- [ ] Cards worth his tap · D01
- [ ] Held-out replays pass · V01
- [ ] Wakes that matter · E01
- [ ] Live clean-up · L01
- [ ] Observer experiment · F01
- [ ] Live numbers read again · V02
