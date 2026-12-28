# Agent tools say what they are, and reach what agents need

28 Dec 2026. The owner asked for an audit of the tools and environment prompts Life gives its agents, read the findings
and said "go" to the fixes, naming two that need a yes: agents get a calendar read and exact chat search, and the affected
prompts get new versions.

Evidence: every role's rendered tool list, and the embedded T3 history of 26 to 28 Dec (143 `fetch` calls, 51 of them
help pages; 5 of 22 card calls refused; 9 of 9 calls to T3's own tools refused).

## Changes

1. **Calendar.** `docs/sources.md` says "the agent reads it", and no tool or prompt says how. New `read_calendar` (reads
   server only, never the connector): events of the calendar Life is given (`appointmentsCalendar`) between two of the
   owner's days (default today and the next 7, at most 92 apart), through the existing `readCalendarEvents`. Offered only while that setting is set.
   Each event: title, start, end, all-day, place, notes (clipped), people with their answers, and whether the owner declined. Data-tagged and
   held to the reads budget like every read. A failed read is an error, never "no events".
2. **Exact chat search.** `search_chat_messages` joins the reads server. Its deletion and hidden filters are already
   inside it. A paired agent on the connector is still refused (`isHisOnly`). Agents already read whole chats
   (`read_chat_history`), so nothing new is reachable. An agent never gets `includeHidden`.
3. **Its own conversation.** A fresh main session is told `read_life_conversation` has the rest, and does not hold it. It
   gets it on its reads server; no other role does. Its page is sized to the reads budget before transport, so `earlier`
   always pages from the oldest entry shown; proved through MCP, page after page.
4. **Narrow roles** (reminders, peers, host update) get none of the three (`NARROW_ROLE_EXCLUDED_READS`).
5. **Help that gets read.** A help page of 300 characters or less is shown in the description, saving the lookup. The
   card's help page carries the `options` and `draft` pages it always led to; `fetch` no longer points to
   `ask/owner_request`, which repeats it. `options` names its marks and values in the schema's description.
6. **Wrong help.** `change_registered_agent` says `options`, not `effort`. "Unknown argument" names the argument and the ones there are.
7. **T3 tools never allowed on any thread** come off Claude sessions through the existing `claudeDisallowedToolsOnThreads`, on
   every thread (prefix `""`), and `delegate_task` alone off the main session's (`task_status` and `task_cancel` stay). The guard stays the guarantee. Tools allowed for a linked peer stay listed.
   A test asks the guard about each hidden name, with and without a linked peer's environment, so the list can never hide one it allows. Codex has no such setting.
8. **The owner by name.** Descriptions, argument help and pages say `{{owner}}`, filled where a tool is registered,
   never he, him or his. `RECIPIENT_RULE` is filled before it enters a brief, and an owner renamed
   while Life runs is named anew (pages and cached schemas too). A test reads every role's rendered list and pages. Refusal messages are out of scope.
9. **Worker brief v2**: outward acts follow the one gate in the standing contract, instead of "first as a card", which
   contradicts the exceptions the owner approved. Live cases rerun.

## Not doing

Rewriting long pages nobody opened, display titles, merging the small packet reads into `fetch`, and trimming the main
prompt (separate, measured line by line).

## Proof

Tests: calendar bounds, declined, all-day and failure; each new read's roles, allowed and refused; hidden and deleted messages out of an
agent's search, `includeHidden: true` refused; the guard check in 7; the wording check in 8. Rendered lists before and after. After landing: the live tool list.
