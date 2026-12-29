# Agents in the top pill [REVIEWING]

Created: 2026-12-29
Updated: 2026-12-29
Branch: t3/agents-in-pill
PRs: #6494 (design, landed)

## Goal

The owner finds the agents' pill over the composer distracting. It moves into the top pill (model, effort). He picked **B, "One list"**
(29 Dec 2026) in [the design](../design/2026-12-29-agents-in-top-pill/index.html). Success, on iPhone, iPhone Duo, Mac and Android:

- Closed with no agent running, the pill is as today. With one or more, it grows a second, smaller, muted row and is exactly as tall as the
  round buttons beside it. Nothing about agents stands over the composer any more.
- Open, it is one list: Life first (mark, model, effort; warmth and share of context full on one line; **Change**), then each running
  agent, "Just finished", then each plugin's row. It replaces the "Working on" page, which goes.

## Decisions

1. **One surface.** `AgentWorkPill`, `AgentWorkPage`, their slot in `RootView`, `OutsideThread.agentWork`, `EdgeBlur.isBehindWorkPill` and their
   ids are deleted, with Android's twins. The row (`WorkRow`) and the ring (`WorkRing`) stay and move to the pill. No server or wire change.
2. **The link stays.** `life://open?screen=agent-work` (Home Screen widget, Android's notification, links in Life's words) goes to the
   thread's root and opens the pill. Closed links and widgets already installed keep working.
3. **Closed row two:** up to three 11 pt rings with no provider mark, quiet, then the one agent's step (else its title) or "N agents working",
   cut at its end. Model row 13.5 semibold, row two 11.5 muted; 44 pt with it, 36 pt without, always centred on the buttons' centre, growing on
   `Motion.toast`. Compacting, offline and an unknown model keep row one as it is today.
4. **Life's row:** `Warm, 42m left` and `24% full` on one line. VoiceOver says the exact tokens. No limit known: the tokens used. A pending or failed
   switch is one muted line under it. Tapping the row closes the pill; **Change** opens the same settings page as today's "Change model".
5. **An agent's row** opens its matter when it has one (closing the pill first). One with none is not a button: Life sends only its title (80
   characters at most), step and what runs it, so the row shows all of it in full and there is nothing further to unfold. This differs from the
   mock-up, which drew made-up extra detail.
6. **Many agents:** the list scrolls inside the pill once it would pass the room above the composer; Life's row stays put on top.
7. **States:** out of reach: "Offline" on Life's row, one muted line in place of the agents. First read failed: that line says so and keeps the
   `activity` UI failure report. Nothing running and nothing just finished: no agent section at all.
8. **Plugins:** the one existing plugin entry (`PluginChatSession`, a name) becomes a row in the list. A plugin that draws its own block has no
   API or user today: not built, recorded as such in the design catalog.
9. **Refresh:** opening the pill reads agents' work at once; the existing 10 s poll goes on. Agent ticks must not redraw `RootView`
   or the thread: only the pill reads `ReadStore<AgentWorkNow>`.
10. Pages pushed on the Life tab show no agents: the top pill lives on the thread alone, as today.
11. **Android** keeps its place in the top bar and its panel under it; the same two rows and the same list, from the same rules.

## Checks

- `AW1AgentWorkTests`, rewritten: with work, the closed pill's height equals the gear's and their centres match; its label holds "4 agents working";
  nothing stands over the composer; a tap shows Life's row, a step, "Just finished"; an agent's row opens its matter and Back returns to the
  thread with the pill closed; the screen link opens the pill, from a pushed page too. `PH1`, `SB1`, `C24` still pass.
- Kit: the second row's words for none, one (step, title) and many; the context share, with and without a limit.
- Android unit tests for the same words; `LinkActionTest` for the link; pictures of the closed and open pill.
- Pictures, light and dark, of iPhone, Duo folded, open and sideways, and Mac: none, one, three and seven agents, just finished, compacting, switching, offline,
  largest text. An independent visual reviewer sees them beside the design.
- `grep` proves `AgentWorkPill`, `AgentWorkPage` and "Working on" (the page) are gone from code, tests, docs and the docs site.

## Milestones

- [ ] Plan reviewed · P1
- [ ] iPhone and Mac · P2
- [ ] Android · P3
- [ ] Docs: product, glossary, status-reads, surfaces, scroll acceptance, design catalog, docs site · P4
- [ ] Visual review and proof · P5
- [ ] Landed · P6
