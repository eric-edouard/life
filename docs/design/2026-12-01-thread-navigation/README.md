# Thread navigation — three directions

[Compare the interactive designs](index.html). Choose a state, then compare all three layouts in dark or light.
Each simulated phone scrolls independently. The count, opening's more pill, rows, earlier turns, return pill,
and focused layout choice work locally. Nothing reads or writes Life; all people, appointments and items are invented.

## Recommendation: A — Pager

| A · Pager (recommended, existing default) | B · Threaded | C · Mix |
|---|---|---|
| One viewing area for the latest turn. Words rise as its title, then become a caption above the scrolling answer. Earlier turns snap one by one. | A single chronological reading sequence, compact tinted words and left-aligned answers. Older context stays visible. | Previous turns flow together; the latest has a full-page minimum, with its question and answer together. |
| Lowest reading load. Starting a new ask makes the next thought unmistakable. | Best for checking how a discussion developed, but more reading around the current answer. | Best for people who often revisit context yet want room for a longer answer. |

These are *the three available layouts*, not a proposal to replace the chosen pager or remove the other two.
The greeting, count, pendant, ask field and semantics of each turn are shared on purpose: no redesign of already
picked decisions. The difference is in how much history shares the viewing area, how the question anchors the
answer, and how earlier turns are reached.

## Coverage

| Sequence | Included states |
|---|---|
| Opening | Quiet, fixes first + three blocking asks, all remaining asks, unfolded item, fresh opening after five minutes, resume before five minutes without reset |
| Count | Full list as an instant local turn; zero (button disappears, answer still reachable in words); Duo important-only list; settled decision stays in its original row, count updates |
| New turn | Words and quiet work line, slow read, failed read with known fact and explicit retry, single-idea answer, long answer top and scrolled end |
| History | Last earlier turn, previous day, long earlier answer, earlier-turn navigation and return, Show earlier in flowing layouts without moving the previous anchor |
| Arrivals | New answer while reading, down pill back to latest, Life-started card with why, notification opens an unfolded item, late outcome links to original |
| Local and connection | Focused thread-layout setting, unreachable notice with coral count, connection turn on count tap, recovered notice |
| Shell | Regular iPhone count left and pendant right; Duo controls grouped right; all layout and state combinations in both themes |

No separate history screen, chat list, tab or drawer. The pager is part of the same conversation. Only
the current turn's suggestions show; they say words, not decision actions. Decisions modify their shared item
state, not the number of user turns. The example timeline is vertically scrollable, with the action and field
reachable at its end. The design doesn't change the approved ask-field, pendant or full settings areas:
those have their own proposals. The pendant button is static here; its page and system overlays are not
included or simulated. Duo demonstrates right placement, not the physical device's unfolding animations.

## Library composition

The existing library supplies `ItemRow`, `ItemsBlock`, `AskCard`, `StepsLine`, `LiveSettingsBlock`, `EdgeView` and marks.
The row/card library's custom mark, line, body and answers inputs are used to keep the card context and initials
legible in light mode, where the shared default still uses dark-theme literals. The same fixture data fills
both themes and all three layouts. The fixture is resolved presentation data rather than a new wire contract:
an item has a ref, state and card; a turn contains question words, time and answer content. The calendar rows
are existing list rows, not a new kind. No styles travel with the answer.

The missing shell components are local compositions in this design-only folder, not new exported library
components or approved wire types. Production counterparts to compose when porting:

| Planned library counterpart | Data |
|---|---|
| `Thread/ThreadView.js` | Layout, chronological turns, current turn, opening, history position |
| `Thread/TurnStage.js` | Question title, landed flag, one-idea flag, answer parts |
| `Thread/EarlierTurnsPager.js` | Ordered turns and current anchor, each at least viewport height |
| `DesignSystem/ThreadTurnQuestion.js` | Words and send/read state |
| `Field/AskField.js` | Words, working/listening state, send/stop affordance |
| `DesignSystem/NoticeBlock.js` | Problem, effect and since; recovery outcome |
| `RootView.swift` chrome | Open count, important count, reachability, pendant status, posture |

These are planned library mirrors of existing Swift concepts, not changes to those files. No schema extension.
For motion, keep continuity: advance to the next turn on words, answer lands whole under its caption,
then scroll within it. Snap only near earlier turn tops; tall answers remain readable. With Reduce Motion,
the same final states appear without motion. Prototype demonstrates positions and local gesture/tap paths;
Swift timing, accessibility and native safe areas still need verification when this is implemented.

## Decisions and grounding

- [Life design brief](../../../.claude/skills/life-design/SKILL.md), [dated decisions](../philosophy.md#the-thread),
  [brand](../../brand.md).
- [Turn by turn v3](../2026-11-28-turn-by-turn-v3/index.html), [Into the chat](../2026-11-29-into-the-chat/index.html).
  The 30 Nov undesigned-area drafts cover settings, profile, connection, backup, pendant and onboarding;
  there is no separate thread-navigation draft in that folder. This proposal advances the thread examples from
  Into the chat and v3 with the same state matrix across all three actual layouts.
- Swift: `Lifelog/Thread/ThreadView.swift`, `Lifelog/Thread/Pager.swift`, `Lifelog/RootView.swift`,
  `Lifelog/Field/AskField.swift`, and connector `Thread/ThreadTurns.swift`.

## Rendered examples

| State | Dark | Light |
|---|---|---|
| Opening | [Dark](previews/dark-opening.webp) | [Light](previews/light-opening.webp) |
| Short answer | [Dark](previews/dark-short.webp) | [Light](previews/light-short.webp) |
| History | [Dark](previews/dark-older.webp) | [Light](previews/light-older.webp) |
| Long answer and action | [Dark](previews/dark-long-bottom.webp) | [Light](previews/light-long-bottom.webp) |
| Arrival while reading | [Dark](previews/dark-arrival.webp) | [Light](previews/light-arrival.webp) |

The [previews](previews/) also hold a compact browser-rendered matrix of every state in both appearances and
the Duo and narrow phone examples. Not screenshots from Life.app or a physical phone.

Design proposal only; no Swift port, live-memory check, device or parity run.
