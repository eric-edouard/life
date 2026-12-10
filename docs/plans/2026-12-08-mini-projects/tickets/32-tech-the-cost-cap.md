---
type: research
blocked_by: [10]
---

# Technical: the cost cap

## Question

How a project's cap is set and held.

## Answer

Paths are under `apps/server/src/` unless they start elsewhere; found by a code inventory of 28 Nov 2026.
- The cap is a `budget` instruction scoped `project:<id>`, recorded by the main session's `record_instruction` on his
  words (the preview's "Build it" records it once that exists).
- The spending stop (`spendingStopNow`, `desk/desk-clock.ts`) reads the matter's budget, else the agent's project's
  latest, against the assignment's billed turns (a one-off project is one agent with one assignment).
- At the cap the agent asks one card: keep going (one more step) or stop here (it `finish`es). A budget recorded later
  is its own number. Simplified by the owner on 29 Nov 2026: no room against the monthly amount. pi's in-turn stop
  (`/spending`) reads the same.

Built: https://github.com/eric-edouard/life/pull/1657
