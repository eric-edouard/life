# Agents in the top pill [DONE]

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
8. **Plugins:** the one existing plugin entry (`PluginChatSession`, a name) becomes a row in the list. The follow-up below adds
   declarative status blocks under it.
9. **Refresh:** opening the pill reads agents' work at once. iPhone and Mac keep their 10 s poll; Android's only poll lived in the page that goes, so
   the thread in front takes it (10 s while one runs, else 30 s). Agent ticks must not redraw `RootView`, the pill's host or the thread:
   only the pill reads `ReadStore<AgentWorkNow>`.
10. Pages pushed on the Life tab show no agents: the top pill lives on the thread alone, as today.
11. **Android** keeps its place in the top bar, and the pill itself opens there, over the bar; the same two rows and the same list, from the same rules.

### After the plan review (b582131ee7, reshape; all blockers taken)

12. **Centring:** the host places a fixed 44 pt slot on the buttons' centre and the closed pill, 36 or 44 pt, is centred in it, so the host never needs
    to know about agents. Mac and the rail move their slot up by 4 pt, so the one-row pill stays where it is. Heights are least heights: larger text
    grows the pill down instead of clipping.
13. **Link:** iPhone and Mac clear the Life tab, then open the pill where it can show (the Mac hides it out of reach, with its own notice: the link
    then only shows the thread, and nothing opens later by itself). Android holds the open state in `App`, and an open pill or running agent shows the pill
    even before the model is known.
14. **Leaving it:** opening the pill puts the keyboard away. A tap outside, Life's row, Escape (Mac) and Back (Android) close it.
15. **First read failed:** the muted line and **Try again**, with the page's `shown` and `retry` reports.
16. **Rings:** `WorkRing` gains a small size with a thinner line and no mark. `label` replaces the 20-character `pillLabel`, cut at its end by the system.
17. **Android** gets a wider pill (up to 188 dp, 44 dp tall with two rows), a scrim, and the context share computed from the same limit as the iPhone.
18. Gates that name what goes: `design-decisions.test.ts`, `ios-folder-references.json`, `GoldenFlowsE2ETest`.

## Checks

- `AW1AgentWorkTests`, rewritten: with work, the closed pill's height equals the gear's and their centres match; its label holds "4 agents working";
  nothing stands over the composer; a tap shows Life's row, a step, "Just finished"; an agent's row opens its matter and Back returns to the
  thread with the pill closed; the screen link opens the pill on a cold launch, from a pushed page and from another tab. `PH1`, `SB1`, `C24` still pass.
- Kit: the second row's words for none, one (step, title) and many; the context share, with and without a limit.
- Android unit tests for the same words; `App` opening `ScreenLink.AgentWork` from another tab with a page pushed; pictures of the closed and open pill.
- Pictures, light and dark, of iPhone, Duo folded, open and sideways, and Mac: none, one, three and seven agents, just finished, compacting, switching, offline,
  largest text. An independent visual reviewer sees them beside the design.
- `grep` proves `AgentWorkPill`, `AgentWorkPage` and "Working on" (the page) are gone from code, tests, docs and the docs site.

## Milestones

- [x] Plan reviewed · P1
- [x] iPhone and Mac · P2
- [x] Android · P3
- [x] Docs: product, glossary, status-reads, surfaces, scroll acceptance, design catalog, docs site · P4
- [x] Visual review and proof · P5
- [x] Landed with #6504 · P6

### Plugin blocks, 29 Dec 2026

1. Let an approved command publish one strictly validated, process-local block. Read up to three in the owner’s existing work snapshot without awaiting a plugin.
2. Draw the block below the chat row on all three apps. Only a tap on a matching chat can navigate.
3. Check malformed data, unavailable plugins, revocation, decoding and chat identity. Open a PR for review.
