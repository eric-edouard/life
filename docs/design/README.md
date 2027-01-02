# Designs

> **Archived / Historical (1 Dec 2026):** The HTML prototype library (`docs/design/system/`) and its Swift-to-HTML mirror checks are retired and kept here for decision history only. The live components are the phone's own (`apps/ios/Life/DesignSystem/`), shown in the iPhone app's Component Gallery.

Every design of Life's app, by date, each named `YYYY-MM-DD-<name>` by the day it was first made. Open them in the
designs app (`apps/design`): https://designs.ericedouard.com from any device, served by the Mac from its live checkout
(`bun run design`, kept up by launchd), so it always shows what the checkout holds. Its tabs are this file's sections
below, each row an entry; it shows a page whole on any screen and draws the design system from `tokens.css`. Added to a
phone's home screen, it opens on App v4, and each design fills the whole screen as the app would, the list a tap away. These files are the only source: nothing is
published as a copy (no claude.ai artifacts). A new design goes here, dated, and a row below lists it.

The pages share their parts instead of copying them. Life's brand is [`assets/brand/tokens.css`](../../assets/brand/tokens.css).
[`system/`](system/system.css) is Life's HTML design system: `system.css` imports it, holds the rules the app v4 pages share, and App v4's components under `.life-system`; one ES module per component, named as its Swift type, draws its markup from the shown kind's JSON (`system/index.js`). Pages compose and never restyle.
The older turn by turn pages share [`2026-11-27-turns.css`](2026-11-23-chat-first/2026-11-27-turns.css). A rule only one page uses stays in that page.

## Start here

| Design | What it is |
|---|---|
| [Current design brief](../../.claude/skills/life-ui-ux-design/SKILL.md) | The one current rulebook |
| [Sources of truth](sources-of-truth.md) | Ordered lookup links, only as needed |

## Prototype

App v4 is a picked scenario from 26 Nov; later explicit picks govern their scopes, whether or not ported yet.

| Design | What it is |
|---|---|
| [App v4](2026-11-23-chat-first/2026-11-25-app-v4.html) | The interactive phone, every scenario in its side panel, played turn by turn as turn by turn v3 draws it (29 Nov): his words rise to a title, then a caption; the answer lands whole and scrolls; earlier turns in a snapping pager; the judge's fixes and spoon-fed payment cards |
| [Settings, in pictures](2026-12-22-settings/index.html) | The picked Settings (22 Dec): one choice on top, a picture of what it does, details below. Every screen in [`reference/`](2026-12-22-settings/reference), settings map in [parity](2026-12-22-settings/parity.md), words in [wording](2026-12-22-settings/wording.md) |
| [Phone setup: a day with Life](2026-12-23-phone-onboarding/index.html) | Everything on the phone after the computer's setup, and the whole Hey Life setup: each step switches on one moment of a day, the finale plays it back. 125 states, made-up data. | Picked |
| [Settings, one level down](2026-12-23-settings-depth/index.html) | Approved (23 Dec): the pages under Settings' first screen, and what to do when something is off or not set up. Extends Settings, in pictures and wins where they differ. Corrections to the drawing in its [README](2026-12-23-settings-depth/README.md) |
| [Computer load](2026-12-24-computer-load/index.html) | Approved (24 Dec): the computer's processor, memory and disk on Settings > Computer, drawn as the parts themselves. Places, colours, words and limits: its [README](2026-12-24-computer-load/README.md) |
| [Preferences](2026-12-24-preferences/index.html) | Built (24 Dec): editable Life voice and preferences in Settings, with history and reset to default. |
| [Reminders](2026-12-23-reminders/index.html) | Approved (23 Dec): how reminders and notifications feel, in eleven stories to play. New parts, the two choices made and what differs from the plan in its [README](2026-12-23-reminders/README.md) |
| [Home Screen widgets](2026-12-23-widgets/index.html) | Approved (23 Dec): the one thing that needs him, in three sizes and three states. What differs in the build: its [README](2026-12-23-widgets/README.md) |
| [Questions in the chat](2026-12-23-questions-in-chat/index.html) | Built (23 Dec) on the owner's "end to end without me"; he judges it live. Every question shows, one is open, a tap folds it into one line. Decisions in its [README](2026-12-23-questions-in-chat/README.md) |
| [Two Lives, connected](2026-12-25-peer-link/index.html) | Picked baseline (25 Dec): connecting two Lives end to end (95 scenes, dark and light). Owner picks recorded in its [README](2026-12-25-peer-link/README.md). |

## Parity

| Design | What it is |
|---|---|
| [Parity board](2026-11-23-chat-first/2026-11-26-parity-board.html) | History: each prototype state beside the app's screen of it, and whether it was green (the board and its runs were removed on 1 Dec) |
| [Reviewer prompt](2026-11-23-chat-first/2026-11-26-parity-review.md) | What the fresh reviewer is asked of each pair |
| [Library against the iPhone app](2026-11-30-library-vs-app.md) | Read-only comparison of the 15 HTML components with Swift and App v4, by difference and source line |

## Design system

Two pages the designs app draws itself, never copies:

- **Brand:** every value of [`tokens.css`](../../assets/brand/tokens.css) and the mark, with the rules of
  [`docs/brand.md`](../brand.md) and the current brief.
- **Components** shows each library drawing beside its design file, Swift view, inputs and open exceptions.
  It also lists the app views awaiting designs. The page and coverage checks read the same sources.

The app's In code pages list every shown kind (`SHOWN_KINDS`, `scripts/gen/shown-kinds.ts`) with its parameters, a form of
them checked against its real zod schema, its library drawing and its design states; Sync gives each its sync status,
never typed. Each kind's entry is in [`shown-kinds.json`](shown-kinds.json): the component that draws it and its design
states, each with its scene, the part it draws and what it waits on (`planned`). Every side-panel scene is a state's or
in its `leftOut` with why, so the prototype and the list cover the same scenes.

## History

| Design | What it is |
|---|---|
| [Decision history](philosophy.md) | The owner's dated decisions and supersessions |
| [History: App v4 component audit](2026-11-23-chat-first/2026-11-26-original-components.md) | 26 Nov snapshot, not current rules |
| [History: App v4 design-system audit](2026-11-23-chat-first/2026-11-25-app-v4-design-system.md) | 25 Nov snapshot, not current rules |

## Proposals

Picked scenes and proposals. A pick governs its scope immediately; "In App v4" records a port to the prototype, not approval of every detail.

| Design | What it is | Where it stands |
|---|---|---|
| [Dictating to Life from anywhere](2027-01-01-dictation-everywhere/visual.html) | A dictation begun in Life's chat goes on while he uses the rest of the app: three ways to show it from another screen. Picked (1 Jan 2027): "Bottom bar", on iPhone, Mac and Android. | Picked |
| [One pendant page, and a new phone](2027-01-01-pendant-and-new-phone/visual.html) | One Pendant page from every door, moving a pendant to a new phone, and freeing it when the old phone is gone. The owner picked one page and the rest of it, 1 Jan 2027. Only Life freeing a Limitless itself waits, for a test on a real pendant. | Picked |
| [A site's CAPTCHA, on the card](2026-12-30-browser-check/index.html) | A CAPTCHA Life's browser meets is solved by him, from his phone or the Mac app. Picked (31 Dec 2026): on the card. | Picked |
| [Notification sounds](2026-12-30-notification-sounds/visual.html) | Choosing the sound of a person, a chat or a kind of notification, with sounds you can hear. Three structures: one Sounds page, a row in each chat, words only. Build: its [plan](../../plan/2026-12-30-notification-sounds.md). | Open |
| [Your own message while a draft waits](2026-12-30-draft-composer/visual.html) | The composer sends his own message with a draft waiting, and changing the draft is a mode of its own. Three structures. Picked (30 Dec 2026): A, "Edit from the draft", for chat drafts on iPhone, Mac and Android. Build: its [plan](../../plan/2026-12-30-draft-composer.md). | Picked |
| [Saved logins](2026-12-30-browser-onboarding/index.html) | Browser onboarding for saved logins. | Open |
| [Your Vault in Settings](2027-01-02-vault-settings/index.html) | The Vault as a full section: first page by where things are, logins, cards, computer password, signed-in sites, 1Password, guided sync and its recovery key. Every state on iPhone, Duo, Mac and Android. Words and motion in its [spec](../../plan/2027-01-02-vault-settings-redesign.md). | Open |
| [Bringing your logins](2026-12-30-login-import/index.html) | How Life guides him through Apple Passwords’ export: a list, a film, or a floating film. Picked C, the film that floats over Passwords (30 Dec 2026). | Picked |
| [The top pill's own controls](2026-12-30-main-pill-controls/index.html) | Choosing Life's model and thinking effort from the open top pill, a speedometer for the effort, ••• in place of Change, a Plugins heading and a plugin's own icon. Three structures: a menu from what you tap, the pill becomes the choice, the row unfolds. Light and dark, iPhone, Duo open, Mac and Android, with saving, switching, failed, offline and few-choice states. Made-up content. Extends Agents in the top pill. | Picked |
| [Agents in the top pill](2026-12-29-agents-in-top-pill/index.html) | The agents' pill leaves the composer and becomes the top pill's muted second row, as tall as the buttons beside it. Opened, the pill replaces the "Working on" page: three structures (everything centred, one list, tap to switch), with plugins, many agents, just finished, compacting, switching and offline, on iPhone, Duo, Mac and Android. Made-up content. Build: its [plan](../plans/2026-12-29-agents-in-top-pill.md). Picked (29 Dec 2026): B, one list. An agent with no matter opens nothing: its row shows all Life has. Plugins can show a native status block below the chat row. | Picked |
| [Live voice](2026-12-29-live-voice/index.html) | Talking with Life in the Life chat: the voice key in Send's slot and its morph, the bar that shows the words, ending, and the plugin's own block in Settings. Build: its [plan](../../plan/2026-12-29-live-voice.md). Picked (29 Dec 2026): a voice key, never a phone, the bar in the chat, soft ticks. | Picked |
| [Plugin card and voices](2026-12-29-plugin-card-and-voices/index.html) | The card that asks before a plugin is added: its icon, one line, and what it can do; and the list of every voice, language first. Picked (29 Dec 2026): both as drawn, the list opening on "Any language". The refusal reads "Don’t add", since "Not now" would ask again later. | Picked |
| [Recording privacy](2026-12-28-recording-privacy/index.html) | Whose voices the pendant keeps, and audio or words only: Settings, onboarding, waiting voices, and the message when someone says yes | [Picked](2026-12-28-recording-privacy/README.md) |
| [Search, the third tab](2026-12-27-search-tab/index.html) | Search as a tab beside Life and Messaging, everything but his chats, in three structures (names then words, by day, by kind), typed live at the speeds measured on the Mac, with before typing, first time, nothing found, computer away, dark and light, iPhone and Duo sideways. Made-up data. Build: its [plan](../../plan/2026-12-27-search-tab.md). Picked (27 Dec 2026): C, by kind, the kinds in the order they are found so nothing moves. | Picked |
| [Updating the computer from the phone](2026-12-26-host-update-ux/index.html) | The whole update flow, today beside three structures (one status line, in the chat, by itself at night), on both phones and both computers, from the notification to a failed or finished update, then Life telling what is new in its own words. Picked (26 Dec 2026): Variant B (in-chat Update pill + app-wide updating capsule + one unified Updates page), keeping the existing notification wording verbatim. | Picked |
| [Let's make you a power user](2026-12-26-power-user-permissions/index.html) | One early Mac setup page for every macOS permission, in three structures (one list, one at a time, four and a quick row), with live states, Quit & Reopen, refusals, managed and locked Macs, grants already there after a move, macOS 27's pane names, opening later and the whole flow before and after. Decisions, readiness layers and the move handoff in its [README](2026-12-26-power-user-permissions/README.md). | Open |
| [Move Life](2026-12-25-move-life/index.html) | End-to-end Mac and Windows flows for moving Life between computers through its encrypted backup: onboarding fork (two equal cards only when a backup is found), filling L picture + ticking checklist, reusing existing onboarding pages for remaining machine-local steps, and symmetric park-and-restore back-and-forth. | Picked |
| [Requests in the thread](2026-12-25-thread-requests-vs-inline/index.html) | Three structures (verb row, one surface, your side) that make what Life asks for look different from an inline link, beside today's look, with drafts, voices, numbered steps, several requests at once and every edge state. Picked: A (the verb row). | Picked |
| [Remember the screen](2026-12-25-screen-onboarding/index.html) | Two structures for turning on, finding later and controlling what Life remembers of the computer's screen: setup on Mac and Windows (a missing text reading language included), discovery for people already set up, and Settings one level down on iPhone, Android, Mac and Windows. Every state, made-up data. Picked: Variant B. | Picked |
| [Global search](2026-12-25-global-search/index.html) | Context-aware global search across Life and Messaging, reusing the composer and system search field. Superseded by [Search, the third tab](2026-12-27-search-tab/index.html). | Set aside |
| [Voice naming: mixed speakers](2026-12-25-voice-mixed-people/index.html) | Three structural proposals (Set it aside, Name each moment, Take one out) for handling mixed-speaker voice cards without poisoning profiles. Picked: Option 3. | Picked |
| [Voice naming rework](2026-12-25-voice-naming/index.html) | Three structural proposals (straight deck + sheet, actionable quick-clear list, bottom-bar namer) with swipeable clips, no progress bar or speed clutter, and all edge states. | [Picked](philosophy.md#25-dec-2026) |
| [Everyday actions in Life](2026-12-24-conversation-core.html) | Interactive study of everyday actions in Life's conversation: payments, drafts, choices, links, places, file proofs and agent-drawn comparisons. | Open |
| [One draft, three levels of detail](2026-12-24-one-draft.html) | Interactive study showing one outgoing draft across catch-up, thread, request and chat views with shared inline editing. | Open |
| [Requests in conversation](2026-12-24-request-interactions.html) | Interactive study of every request kind and presentation state in conversation, with timeline and progressive disclosure. | Open |
| [Naming voices](2026-12-18-voice-naming/index.html) | The voices to name as one list (Life's guess and why on each row, nothing ticked), a row opening that one voice, and "One by one" walking all of them: listen first, then one big answer, Me first when Life has no guess. | [Picked](philosophy.md#18-dec-2026) |
| [Life Vault](2026-12-17-vault/index.html) | Try a task with or without a login, choose a source, describe recurring access or authorize a Mac operation once. All values and outcomes are simulated. | Open |
| [Setup: your web address](2026-12-09-web-address/index.html) | Setup's last step on the Mac: the random hostedbyme.app address already there (Continue, nothing to type), or "Pick my own", where the name itself becomes the field, checked as he types (free, taken with suggestions, retired, not allowed, malformed, relay unreachable), the public and pick-once lines, then the certificate and "Your Life is online". One design, every state. | Open |
| [Full-screen Matter & Ask](2026-12-04-matter-and-ask/index.html) | Full-screen Ask linking directly into its full-screen Matter, with who moves next ("I'm handling it" / "Hand back"), inline draft hand-edit, wait and next look, coding progress on pi worktrees, durable conversation, steps and cited evidence. | [Picked](philosophy.md#4-dec-2026) |
| [Selected phone scenes](2026-12-01-picked-scenes/README.md) | The thirteen approved layouts, with their behavior, examples and original board sources. | Picked |
| [Thread items · Next move](2026-12-01-thread-items/index.html) | A print workshop across live rows, voices, notices and decisions. Design only. | Picked |
| [Shared components · In line](2026-12-01-shared-components/index.html) | Controls, row feedback, checks, fields, clips and links. Design only. | Picked |
| [Pendant](2026-11-30-undesigned-areas/pendant.html) | Two ways to arrange status, the immediate recording switch, recovery, pairing and replacement on its existing page | Set aside |
| [Phone onboarding](2026-11-30-undesigned-areas/onboarding.html) | Two row layouts for the picked permission list, its in-place Why?, messaging apps and the setup question | Set aside |
| [Settings rows](2026-11-30-undesigned-areas/settings-rows.html) | Compact groups or groups with context; every real setting acts in place in one turn | Set aside |
| [Connection](2026-11-30-undesigned-areas/connection.html) | Next action first or check results first, for Life and the pendant server | Set aside |
| [Profile](2026-11-30-undesigned-areas/profile.html) | Open asks and matters first, then situation; details or ways to reach the person next | Set aside |
| [Backup and restore](2026-11-30-undesigned-areas/backup.html) | One action group or separate create and restore sections, including the restored-library confirmation | Set aside |
| [Tell Life about this, v2](2026-11-30-tell-life-about-this-v2.html) | Proposal, revises v1 on the owner's verdict: only on an opened item, never on a list row. A worded "Tell Life" pill arms a bar above the ask field (two joins with the rounded field to choose from), the placeholder names the item, sending is his own turn "About <title>: …", processing shows only on the pill, then the thread scrolls to his turn and Life's answer | [Picked](philosophy.md#30-nov-2026) |
| [Tell Life about this](2026-11-30-tell-life-about-this.html) | Set aside in favour of [v2](2026-11-30-tell-life-about-this-v2.html). Proposal, three variations: tell Life one thing about one item, the way a messaging app replies to a message. An action on rows and cards, a bar pinned on the field naming the item, the placeholder, "Telling Life…" until Life has it, Life's answer as a normal turn, cancel. A quiet mark and joined bar; a press menu and floating chip; the item itself rising into the bar | Set aside |
| [Onboarding: the host](2026-11-28-onboarding/index.html) | Round 2. The setup window on a Mac (bundle M; How far back is H), the same as a local page in the browser on Windows (W), then the menu bar or tray with one dot per integration and a red dot when one breaks; every screen reads one list, [the integrations](2026-11-28-onboarding/integrations.js), a screen whose answer is known is skipped (try Reinstall), and every step can fail (try Things go wrong) | Open |
| [Setup: permissions](2026-11-29-setup-permissions/index.html) | Final, with your picks 1B 2A 3A 4A: one list Life starts in the thread, a row per permission (notifications, pendant, location always, microphone, Health) with its Allow, a Why? that opens its use cases, example and choice, and each row's status after (allowed, limited with how to upgrade, off with Settings); Why? unfolds under its row (4A); what the app port changes | Picked |
| [Onboarding: the phone](2026-11-28-onboarding/phone.html) | Round 1. After the QR, in Life's own thread: hi by the name the computer gave, each permission asked with why then the system's prompt, the pendant paired and its first sentence shown back, messaging apps ticked then signed in (I); getting to know you and the first small task (I2); a step left becomes a counted ask | Open |
| [Turn by turn v3](2026-11-28-turn-by-turn-v3/index.html) | Replaces v2 (its variation A; v2 stays in git history). With your review of 28 Nov: what’s on today answered at once as one day format (events listed, then your decisions), Jade’s answer with her chat and the ready draft, Tell Ben straight to the draft, a card that says why it arrived, drafts with their chat, and earlier turns as a snapping full-screen pager; variations per topic (a day’s events, the pager’s feel) switch with no reload; a design judge’s fixes as Before / After, each also on its own | [In App v4](philosophy.md#29-nov-2026) |
| [Mini projects](2026-11-28-mini-projects/index.html) | A one-off project from the ask to done, composed only of general components any project fills (status line, self-ticking checklist, question with examples, preview link with versions, plan with its cap and Build it, batch list or many drafts with Send all, result); every scene switches between a photo library cleanup and a child's party invites, scene 0 shows each component with its data shape; made-up data, new parts marked "new component" | Open |
| [The chat, one component](2026-11-28-chat-component/index.html) | The one chat Life shows wherever a chat shows, three ways (as the app, as Life's thread, as a transcript), in every app and draft it takes; the two not chosen are deleted | Open |
| [Card shapes](2026-11-28-card-shapes/index.html) | What goes in a card, every card kind of App v4 three ways: one shared shape, a shape per kind, or spoken (Life says the card as a sentence, the thing itself under it); each folded in the turn by turn's sideways row, unfolding on a tap; pick a kind and a variation | Open |
| [Into the chat](2026-11-29-into-the-chat/index.html) | Every screen, sheet, menu and line the iPhone app shows outside the thread (pairing, profile, connection, diagnostics, backup, settings, sign-in, notices, the count, the hint), each as one turn in the conversation; what stays outside and why; his picks of 30 Nov in, and the order to port it to the app | [Picked](philosophy.md#30-nov-2026) |
| [Turn by turn: the real flow](2026-11-28-turn-by-turn-v3/2026-11-28-real-flow.md) | What really happens when you ask Life, with measured timings and your decisions of 28 Nov | [Picked](philosophy.md#28-nov-2026) |
| [Hey Life, turn by turn](2026-11-23-chat-first/2026-11-27-hey-life-turns.html) | “Hey Life” from your words to the answer: heard, the tap, Life working, the answer; not heard, offline, slow, couldn’t do it, heard late | [Picked](philosophy.md#27-nov-2026) |
| [v5 turn by turn](2026-11-23-chat-first/2026-11-27-v5-turns.html) | Turn by turn instead of a thread, chosen as the next direction on 27 Nov 2026; [the verdict](2026-11-23-chat-first/2026-11-27-v5-turns-proposal.md), [where it stands](https://github.com/eric-edouard/life/blob/ea855cf85add842c68dd7b85737e858619877d18/docs/handoff/2026-11-27-turn-by-turn.md) | [In App v4](philosophy.md#29-nov-2026) |
| [First screen](2026-11-23-chat-first/2026-11-26-first-screen.html) | What the phone opens on | [In App v4](philosophy.md#26-nov-2026) |
| [Design lab](2026-11-23-chat-first/2026-11-26-design-lab/index.html) | Every card and page in variants A, B, C, drawn in the prototype | [In App v4](philosophy.md#26-nov-2026) |
| [Settings board](2026-11-23-chat-first/2026-11-25-settings-board.html) | Nine settings proposals, not decided | Open |

The 21 Nov canvas (about 490 frames from before chat-first) stays on claude.ai only: its frames need the Design tool's
runtime to draw. Earlier files (reviews, audits, their screenshots, the 23 Nov canvas) are in git history.
