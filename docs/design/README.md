# Designs

Every design of Life's app, by date, each named `YYYY-MM-DD-<name>` by the day it was first made. Open them in the
designs app (`apps/design`): https://designs.ericedouard.com from any device, served by the Mac from its live checkout
(`bun run design`, kept up by launchd), so it always shows what the checkout holds. Its tabs are this file's sections
below, each row an entry; it shows a page whole on any screen and draws the design system from `tokens.css`. Added to a
phone's home screen, it opens on App v4, and each design fills the whole screen as the app would, the list a tap away. These files are the only source: nothing is
published as a copy (no claude.ai artifacts). A new design goes here, dated, and a row below lists it.

The pages share their parts instead of copying them. Life's brand is [`assets/brand/tokens.css`](../../assets/brand/tokens.css).
[`system/`](system/system.css) is Life's HTML design system: `system.css` imports it, holds the rules the app v4 pages share, and App v4's components under `.life-system`; one ES module per component, named as its Swift type, draws its markup from the shown kind's JSON (`system/index.js`). Pages compose and never restyle (`scripts/design-html.test.ts` caps each page's own colours, sizes and styles); `scripts/design-props.test.ts` checks the inputs and named states against Swift, with existing gaps in [prop-differences.json](prop-differences.json) (only shrinks).
The older turn by turn pages share [`2026-11-27-turns.css`](2026-11-23-chat-first/2026-11-27-turns.css). A rule only one page uses stays in that page.

## Start here

| Design | What it is |
|---|---|
| [Current design brief](../../.claude/skills/life-design/SKILL.md) | The one current rulebook |
| [Sources of truth](sources-of-truth.md) | Ordered lookup links, only as needed |

## Prototype

App v4 is a picked scenario from 26 Nov; later explicit picks govern their scopes, whether or not ported yet.

| Design | What it is |
|---|---|
| [App v4](2026-11-23-chat-first/2026-11-25-app-v4.html) | The interactive phone, every scenario in its side panel, played turn by turn as turn by turn v3 draws it (29 Nov): his words rise to a title, then a caption; the answer lands whole and scrolls; earlier turns in a snapping pager; the judge's fixes and spoon-fed payment cards |

## Parity

| Design | What it is |
|---|---|
| [Parity board](2026-11-23-chat-first/2026-11-26-parity-board.html) | Each prototype state beside the app's screen of it, and whether it is green. Manual comparison only: `bun run parity` writes it to `parity/` (never committed); the owner's verdicts are [`parity-verdicts.json`](parity-verdicts.json), told in chat |
| [Reviewer prompt](2026-11-23-chat-first/2026-11-26-parity-review.md) | What the fresh reviewer is asked of each pair |
| [Library against the iPhone app](2026-11-30-library-vs-app.md) | Read-only comparison of the 15 HTML components with Swift and App v4, by difference and source line |

## Design system

Three pages the designs app draws itself, never copies:

- **Brand:** every value of [`tokens.css`](../../assets/brand/tokens.css) and the mark, with the rules of
  [`docs/brand.md`](../brand.md) and the current brief.
- **Glow:** the optional edge, off by default in the app, live in each of its design states.
- **Components:** the HTML library, [`system/`](system/index.js): each component by its Swift name, what it takes and
  the shown kinds it draws, drawn by the library itself.

The app's In code pages list every shown kind (`SHOWN_KINDS`, `scripts/shown-kinds.ts`) with its parameters, a form of
them checked against its real zod schema, its library drawing and its design states; Sync gives each its sync status,
never typed. Each kind's entry is in [`shown-kinds.json`](shown-kinds.json): the component that draws it and its design
states, each with its scene, the part it draws, its parity row and what it waits on (`planned`). Every side-panel scene
is a state's or in its `leftOut` with why, so the board and the list cover the same scenes
(`design-components.test.ts` checks).

## History

| Design | What it is |
|---|---|
| [Decision history](philosophy.md) | The owner's dated decisions and supersessions |
| [History: App v4 component audit](2026-11-23-chat-first/2026-11-26-original-components.md) | 26 Nov snapshot, not current rules |
| [History: App v4 design-system audit](2026-11-23-chat-first/2026-11-25-app-v4-design-system.md) | 25 Nov snapshot, not current rules |

## Proposals

Catalog of proposals and picks. A pick governs its scope immediately; "In App v4" records a port to the prototype, not approval of every detail.

| Design | What it is | Where it stands |
|---|---|---|
| [Thread items — three directions](2026-12-01-thread-items/index.html) | A print workshop across live rows, voices, notices and decisions in both themes. Next move recommended. | Open |
| [Halo controls — three directions](2026-12-01-aura-controls/index.html) | Every edge state, colour, tuning control, save outcome and spoken change, in three layouts and both themes; Just enough recommended | Open |
| [Ask cards — three directions](2026-12-01-ask-cards/index.html) | Every card kind, list, arrival, draft and decision lifecycle in both themes; Decision first recommended | Open |
| [Shared components — three directions](2026-12-01-shared-components/index.html) | Shared controls, row feedback, checks, fields, clips, links and small states in both themes; In line recommended | Open |
| [Ask Life field — three directions](2026-12-01-ask-field/index.html) | Every composer, dictation, recovery, working and Tell Life state in both themes; Compact recommended | Open |
| [Pendant — three directions](2026-12-01-pendant/index.html) | Every pendant page, recovery, pairing, replacement and audio decision in three finished layouts and both themes; A recommended | Open |
| [Pendant](2026-11-30-undesigned-areas/pendant.html) | Two ways to arrange status, the immediate recording switch, recovery, pairing and replacement on its existing page | Open |
| [Phone onboarding — three variants](2026-12-01-onboarding/index.html) | First pairing, permissions, pendant, messaging and interview in both themes; one quiet list recommended | Open |
| [Phone onboarding](2026-11-30-undesigned-areas/onboarding.html) | Two row layouts for the picked permission list, its in-place Why?, messaging apps and the setup question | Open |
| [Settings rows · three layouts](2026-12-01-settings-rows/index.html) | Three complete in-thread layouts, all settings and permission states, focused switch and offer; dark and light. Grouped controls recommended | Open |
| [Settings rows](2026-11-30-undesigned-areas/settings-rows.html) | Compact groups or groups with context; every real setting acts in place in one turn | Open |
| [Connection — three directions](2026-12-01-connection/index.html) | Both connections, every check, pending work, pairing and reachability in three layouts and both themes; A recommended | Open |
| [Connection](2026-11-30-undesigned-areas/connection.html) | Next action first or check results first, for Life and the pendant server | Open |
| [Profile — three directions](2026-12-01-profile/index.html) | People and organizations as in-thread answers, every profile and unfolded matter read state, three layouts and both themes; A recommended | Open |
| [Profile](2026-11-30-undesigned-areas/profile.html) | Open asks and matters first, then situation; details or ways to reach the person next | Open |
| [Backup — three directions](2026-12-01-backup/index.html) | Create, share, restore, confirmation, switch and failures in three complete in-thread layouts and both themes; A recommended | Open |
| [Backup and restore](2026-11-30-undesigned-areas/backup.html) | One action group or separate create and restore sections, including the restored-library confirmation | Open |
| [Tell Life about this, v2](2026-11-30-tell-life-about-this-v2.html) | Proposal, revises v1 on the owner's verdict: only on an opened item, never on a list row. A worded "Tell Life" pill arms a bar above the ask field (two joins with the rounded field to choose from), the placeholder names the item, sending is his own turn "About <title>: …", processing shows only on the pill, then the thread scrolls to his turn and Life's answer | [Picked](philosophy.md#30-nov-2026) |
| [Tell Life about this](2026-11-30-tell-life-about-this.html) | Set aside in favour of [v2](2026-11-30-tell-life-about-this-v2.html). Proposal, three variations: tell Life one thing about one item, the way a messaging app replies to a message. An action on rows and cards, a bar pinned on the field naming the item, the placeholder, "Telling Life…" until Life has it, Life's answer as a normal turn, cancel. A quiet mark and joined bar; a press menu and floating chip; the item itself rising into the bar | Set aside |
| [Onboarding: the host](2026-11-28-onboarding/index.html) | Round 2. The setup window on a Mac (bundle M; How far back is H), the same as a local page in the browser on Windows (W), then the menu bar or tray with one dot per integration and a red dot when one breaks; every screen reads one list, [the integrations](2026-11-28-onboarding/integrations.js), a screen whose answer is known is skipped (try Reinstall), and every step can fail (try Things go wrong) | Open |
| [Setup: permissions](2026-11-29-setup-permissions/index.html) | Final, with your picks 1B 2A 3A 4A: one list Life starts in the thread, a row per permission (notifications, pendant, location always, microphone, Health) with its Allow, a Why? that opens its use cases, example and choice, and each row's status after (allowed, limited with how to upgrade, off with Settings); Why? unfolds under its row (4A); what the app port changes | Picked |
| [Onboarding: the phone](2026-11-28-onboarding/phone.html) | Round 1. After the QR, in Life's own thread: hi by the name the computer gave, each permission asked with why then the system's prompt, the pendant paired and its first sentence shown back, messaging apps ticked then signed in (I); getting to know you and the first small task (I2); a step left becomes a counted ask | Open |
| [Turn by turn v3](2026-11-28-turn-by-turn-v3/index.html) | Replaces v2 (its variation A; v2 stays in git history). With your review of 28 Nov: what’s on today answered at once as one day format (events listed, then your decisions), Jade’s answer with her chat and the ready draft, Tell Ben straight to the draft, a card that says why it arrived, drafts with their chat, and earlier turns as a snapping full-screen pager; variations per topic (a day’s events, the pager’s feel) switch with no reload; a design judge’s fixes as Before / After, each also on its own | [In App v4](philosophy.md#29-nov-2026) |
| [Mini projects](2026-11-28-mini-projects/index.html) | A one-off project from the ask to done, composed only of general components any project fills (status line, self-ticking checklist, question with examples, preview link with versions, plan with its cap and Build it, batch list or many drafts with Send all, result); every scene switches between a photo library cleanup and a child's party invites, scene 0 shows each component with its data shape; made-up data, new parts marked "new component" | Open |
| [The chat, one component](2026-11-28-chat-component/index.html) | The one chat Life shows wherever a chat shows, three ways (as the app, as Life's thread, as a transcript), in every app and draft it takes; the two not chosen are deleted | Open |
| [Card shapes](2026-11-28-card-shapes/index.html) | What goes in a card, every card kind of App v4 three ways: one shared shape, a shape per kind, or spoken (Life says the card as a sentence, the thing itself under it); each folded in the turn by turn's sideways row, unfolding on a tap; pick a kind and a variation | Open |
| [Into the chat](2026-11-29-into-the-chat/index.html) | Every screen, sheet, menu and line the iPhone app shows outside the thread (pairing, profile, connection, diagnostics, backup, settings, sign-in, notices, the count, the hint), each as one turn in the three thread layouts; what stays outside and why; his picks of 30 Nov in, and the order to port it to the app | [Picked](philosophy.md#30-nov-2026) |
| [Turn by turn: the real flow](2026-11-28-turn-by-turn-v3/2026-11-28-real-flow.md) | What really happens when you ask Life, with measured timings and your decisions of 28 Nov | [Picked](philosophy.md#28-nov-2026) |
| [Hey Life, turn by turn](2026-11-23-chat-first/2026-11-27-hey-life-turns.html) | “Hey Life” from your words to the answer: heard, the tap, Life working, the answer; not heard, offline, slow, couldn’t do it, heard late | [Picked](philosophy.md#27-nov-2026) |
| [v5 turn by turn](2026-11-23-chat-first/2026-11-27-v5-turns.html) | Turn by turn instead of a thread, chosen as the next direction on 27 Nov 2026; [the verdict](2026-11-23-chat-first/2026-11-27-v5-turns-proposal.md), [where it stands](../handoff/2026-11-27-turn-by-turn.md) | [In App v4](philosophy.md#29-nov-2026) |
| [First screen](2026-11-23-chat-first/2026-11-26-first-screen.html) | What the phone opens on | [In App v4](philosophy.md#26-nov-2026) |
| [Design lab](2026-11-23-chat-first/2026-11-26-design-lab/index.html) | Every card and page in variants A, B, C, drawn in the prototype | [In App v4](philosophy.md#26-nov-2026) |
| [Settings board](2026-11-23-chat-first/2026-11-25-settings-board.html) | Nine settings proposals, not decided | Open |

The 21 Nov canvas (about 490 frames from before chat-first) stays on claude.ai only: its frames need the Design tool's
runtime to draw. Earlier files (reviews, audits, their screenshots, the 23 Nov canvas) are in git history.
