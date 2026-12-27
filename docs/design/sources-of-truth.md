# Sources of truth

Start with the [current brief](../../.claude/skills/life-ui-ux-design/SKILL.md). Everything else is a lookup, not a reading list.

1. [Product](../product.md), [privacy](../../SECURITY.md), [acts and sends](../../.claude/rules/acts-and-sends.md) — constraints on every design.
2. [Picked scenes](README.md) — picked scenes by scope; newest explicit pick wins, even before implementation.
3. [Shared library](system/index.js), [shown kinds](shown-kinds.json), [legacy view backlog](not-designed-yet.json) — actual component anatomy, data and coverage.
4. [Brand tokens](../../assets/brand/tokens.css), [brand semantics](../brand.md), [glossary](../glossary.md) — values and names.
5. [Answer schema](../../apps/server/src/wire/answer-blocks.ts), [decisions](../../apps/server/src/memory/owner-requests/request-submission.ts), [needs](../../apps/server/src/memory/asks/needs.ts), [drafts](../../apps/server/src/memory/asks/draft.ts) — real content contracts.
6. [Swift views](../../apps/ios/Life), [real flow](2026-11-28-turn-by-turn-v3/2026-11-28-real-flow.md) — implementation and measured timing, not fresh design authority.
7. [Surface checks and delivery](../../.claude/rules/surfaces.md), [parity board (history)](2026-11-23-chat-first/2026-11-26-parity-board.html) — evidence and method, not current design rules.
8. [Decision history](philosophy.md) — dated rationale and supersessions, not a second brief.

App v4 is a [picked scenario](2026-11-23-chat-first/2026-11-25-app-v4.html), superseded within scopes of later picks.
Its [component audit](2026-11-23-chat-first/2026-11-26-original-components.md) and [design-system audit](2026-11-23-chat-first/2026-11-25-app-v4-design-system.md) are history.
Host updates follow the [26 Dec 2026 Variant B pick](2026-12-26-host-update-ux/README.md) (one unified Updates page on iPhone and Android, in-chat 1-tap Update row, app-wide updating capsule, and existing notification wording kept verbatim), superseding the 23 Dec iPhone Updates sheet.
Open proposals are not approved; a picked scene not yet in code is a gap, not a new design decision.
