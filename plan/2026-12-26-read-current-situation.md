# Unify owner current situation behind `read_current_situation` [REVIEWING]

Created: 2026-12-26
Updated: 2026-12-26
Branch: t3/read-current-situation
Thread: 6b190a4a-e232-4b07-b9bf-73c4e6d7f65b
Work-Outcome: External MCP agents read the owner's current situation through one dedicated `read_current_situation` tool backed by the same helper as `/owner-situation`.

## Goal

Unify how Life's internal Ask Life (`/owner-situation`) and external MCP agents (ChatGPT, Claude, T3) read the owner's current situation:

1. One shared `readCurrentSituation()` helper in `apps/server/src/memory/pages/situation-reads.ts` composing `readOwnerSituationNow()` and `readRecentSleep()` into `{ built, text }`.
2. `GET /owner-situation` in `apps/server/src/host/http/status-reads.ts` calls `readCurrentSituation()` instead of assembling situation + sleep inline.
3. New read-only MCP connector tool `read_current_situation` in `apps/server/src/host/http/tools/memory-read-tools.ts` (`surfaces: ["connector", "reads"]`, `input: z.object({})`, single concise `says` string to stay well inside the 16,000-char description budget). Formats as:
   - `if (!text) return "No current situation yet.";` (checked first so a non-empty `built` with empty `text` never emits a bare `"Updated <built>\n\n"`)
   - `return built ? \`Updated ${built}\n\n${text}\` : text;`
   Returning a string ensures `withinBudgetOf` truncates gracefully for 30k-capped paired agents instead of returning an un-narrowable JSON-object refusal, while OAuth/owner apps receive the full text uncapped.
4. Clean up `read_people_and_organizations` description and tool page to point to `read_current_situation` for his own current situation instead of telling callers to pass `name: "me"` (keeping `name: "me"` functional for the phone/profile UI).
5. Update pinned lists and gates:
   - `apps/server/src/agent-service/main-session/main-session-lines.ts`
   - `apps/server/src/host/http/tools/connector-tools.test.ts`
   - `apps/server/src/test-data/connector/connector-tool-signatures.ts`
   - `scripts/gates/tool-files.test.ts`
   - `scripts/gates/approved-drift.json` (updated `tool:read_people_and_organizations` digest + owner ruling)
   - `apps/server/src/host/http/mcp-descriptions.test.ts` (description budgets, `read_current_situation` listed, `read_people_and_organizations` points to it, plus behavioral MCP tests covering `<life-data>` wrapping on `wire[0]` for paired agents, uncapped plain text for owner/OAuth callers, matching `/owner-situation` with recent sleep, and the empty-text / non-empty-`built` edge case).

## Plan review resolutions (2026-12-26)

Reviewed against `origin/main` (`df2f543a5668c645f703a96d37ec3b6a6f1f47fe`) by `antigravity/gemini-4-neon`. All three blockers folded above:
1. Added `scripts/gates/approved-drift.json` and `scripts/gates/behaviour-baseline.test.ts`.
2. Added `apps/server/src/test-data/connector/connector-tool-signatures.ts` and `mcp.test.ts`.
3. Checked `!text` before `built` in `read_current_situation` formatting and added a test for it.

## Verification plan

- Focused tests:
  - `apps/server/src/host/http/mcp-descriptions.test.ts`
  - `apps/server/src/host/http/tools/connector-tools.test.ts`
  - `apps/server/src/host/http/tools/reads-cannot-write.test.ts`
  - `apps/server/src/host/http/status-reads.test.ts`
  - `apps/server/src/host/http/mcp.test.ts`
  - `apps/server/src/host/http/mcp-compat-gate.test.ts`
  - `apps/server/src/agent-service/registered-agent-tools/agent-tool-server-roles.test.ts`
  - `scripts/gates/tool-files.test.ts`
  - `scripts/gates/behaviour-baseline.test.ts`
- Independent PR review required (strict paths `apps/server/src/host/http/**` and `apps/server/src/agent-service/**`).
- Independent `intent-verifier` after landing on `main`.

## Milestones

- [x] Review plan · P01
- [x] Implement shared helper, MCP tool, and tests · I01
- [ ] Review PR and merge to main · R01
- [ ] Verify live on main · V01
