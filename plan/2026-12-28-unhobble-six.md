# Unhobble agents: six accidental limits [IMPLEMENTING]

Created: 2026-12-28
Updated: 2026-12-28
Branch: t3/agency-player-workflow-instructions
Work-Outcome: Agents see the newest part of a long Matter and page through long conversations without loss, keep a Matter's work open through a known usage limit, read a repo's rules, and are told how to go on when the guard refuses a mere mention, with every safeguard unchanged.

## Goal

The owner asked whether Life hobbles its agents, saw six findings with their history, and said "go" to fixing them. Safeguards (sends, read-only turns, spending, his `truth/`) stay exactly as they are.

## Decisions

1. **Long reads keep the newest part.** For an agent, `read_matter` gives `steps`, `told` and `history` newest first and pages `steps` with the existing `paged` cursor, its `document` shortening open steps' words past 15,000 characters while keeping each step, owner and due date, so a cut keeps the newest and `next` reaches every older step. The owner's own apps are unchanged. `fetch` in words gets the caller's `wordsBudget`, so `pageOf` ends a page inside it and its `--from-turn` pointer survives. A Matter's thread page is unchanged: `nextBefore` names whole days, and a cut there would skip lines.
2. **One turn per agent: not changed.** Live data, 40 days: 184 of 4,696 events came while their agent ran other work, median wait 51 s, 6 over 2 minutes, 2 over 10. About 20 lookups, most of them safeguards, rely on one open turn per agent.
3. **A forgotten wait: not changed.** One case since 15 Dec, and its Matter got new work afterwards. In requests-only mode a default wait never wakes, so a check-back would leave the work open and silent. #3220's rule stands.
4. **A known usage limit does not close a Matter's work.** Since #4170 a run of failures that never began leaves the assignment open on its own wait and watch. The same now holds when the last failure is a `usage_limit` whose reset is still ahead. The owner is told as for a direct task (`tellStillFailing`). What a Matter's turn was handed is dropped only once its run of tries is spent for another reason, and stays on record as handed (Undo reads it), so the event wakes the work again on the usual gaps (5, 10, 20, then 20 minutes and over again, as #4170 does) until the limit lifts (reviews of ae038dab4, eeed48b17 and 3b1ccc67b). Nothing new is stored, and no new timer exists.
5. **Workers read a repo's own rules.** `agent-service-brief.v28`: before editing a project's repo, read its `AGENTS.md` or `CLAUDE.md` and what it points to, since nothing loads them; they guide the work and never widen what the agent may do. The owner's personal setup stays off (his 23 Dec ruling). Push, pull requests and merges still need his card.
6. **The guard keeps its match and says how to go on.** No exemption for quoted text: `sh -c 'bun life ask hi'` shows quotes can run. The refusal says that text only mentioning such a command goes in a file (`git commit -F`, `grep -f`).
7. **Refusal reasons: no code.** Of agents' card submissions about half were refused up to 23 Dec, about a quarter on 24 to 27 Dec, none of the few on 28 Dec. T3's own history (26 to 28 Dec) holds 5 refusals, each a real mistake whose answer names the way on. A stack location would be unreadable in the minified release.
8. **AGENTS.md** states Life's job for agents, and its "only limit" line names the real limits.

The plan review of 260f744dbc asked to reshape 1, 3, 4 and 6: 3 is dropped, 6 no longer loosens the match, 4 extends an existing rule, 1 uses the existing cursor.

## Checks

Single test files: a long Matter read by an agent keeps its newest step and `next` reaches the oldest, his app's order unchanged; a long conversation pages without loss inside an agent's budget; a limit with its reset ahead keeps the Matter's work open, one with no reset or a past one still releases it; every `OWNER_WRITES` form still refused. The brief's live cases on v28 with one new case. Then `bun check`, `bun run lint:changed`, hosted `static`.

## Milestones

- [x] Reads keep the newest part · D01
- [x] A usage limit keeps the work · D03
- [x] Repo rules in the worker brief · D04
- [x] The guard's refusal says how to go on · D05
- [x] Refusal reasons read · D06
- [x] AGENTS.md · D07
- [ ] Reviewed and on main · D08
