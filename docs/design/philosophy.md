# Design decision history

This is the dated ledger of the owner’s design decisions and their rationale, not a current rulebook or reading requirement.
Use the [life-ui-ux-design brief](../../.claude/skills/life-ui-ux-design/SKILL.md) for current rules. The older entries below stay as
recorded; supersession notes point to the later decision and qualify only the affected scope. Record new picks here
and update the brief in the same change. Product and brand semantics live in [product.md][product] and [brand.md][brand].

## The goal

- Life lowers the owner's cognitive load and does things for him. He switches between people, apps and AIs all day,
  so every screen is handed to him ready: "Life takes care of shit for you in the background… anything that really,
  really we cannot do and actually needs you, then we spoon-feed it to you" (owner, 22 Nov 2026).
- Do everything that can be done without him; show only what needs him or what he asked for: "Never show anything
  useless to the user" (owner, 23 Nov 2026). Make the technology disappear (owner, 22 Nov 2026).
- The bar is a 70-year-old who doesn't know how to use an iPhone (owner, 22 Nov 2026).
- The yardstick: what a good human assistant could do with him in an iMessage or WhatsApp thread, Life does in its own
  thread, better, since it owns the screen (owner, 23 Nov 2026).
- At a glance, with no context, anything he sees answers two questions: what is this about, and what is asked of me
  (owner, 26 Nov 2026).

## The strategy

- **Judgment instead of navigation.** Apps show menus because they can't tell what matters now; Life reads his life,
  so it can bring up only what needs him. The rules of [`product.md`][product] make that safe.
- **Chat-first, one thread.** No tab bar, no drawer, no screens: one endless conversation, a field, the edge, and two
  round buttons. Anything not shown is one question away (owner, 23 Nov 2026).
  **Superseded in scope:** edge always-on portion superseded by [28 Nov, edge glow off by default](#28-nov-2026).
  **Superseded in scope:** "No tab bar", for the root only, superseded by [9 Dec, the Messaging tab](#9-dec-2026); judgment instead of navigation stays the Life thread's rule.
- **Turn by turn, next.** On 27 Nov 2026 the owner chose turn by turn as the app's direction: at most two turns on
  screen, his and Life's, Life working in the centre under a mesh, its answer filling the screen. It is designed, not
  approved; the arrivals rule comes first, then the build in slices ([proposal][v5], [hand-over][turns]).
  **Superseded in scope:** turn shape and pending approval superseded by [29 Nov, App v4 rebuilt from v3](#29-nov-2026).
- **The edge shows Life is there.** A ring round every screen says Life is present and working, without a word
  (owner, 23 Nov 2026).
  **Superseded in scope:** always-on edge superseded by [28 Nov, edge glow off by default](#28-nov-2026).
- **Minimalism is the brand.** A mark or a number instead of a word wherever one can say it; ease comes from fewer
  things on screen, never from labelled buttons (owner, 23 Nov 2026).
  **Superseded in scope:** absolute wording restriction superseded by [30 Nov, words on controls](#30-nov-2026).
- **The cognitive-load rule.** Judge every idea, his own included, from his seat: does it help him get something done
  with less to think about? If it serves the builder (completeness, inspection, "just in case"), say so before building
  it (owner, 23 Nov 2026).
- **Build only the approved design.** App v4 ([prototype][v4]) is the one approved design; the app is built to it.
  Variants, the lab and turn by turn are proposals until he picks a drawn design (owner, 26 Nov 2026).
  **Superseded in scope:** v4-only scope superseded by [30 Nov, Into the chat and Tell Life](#30-nov-2026).
- **Parity.** The app matches the prototype element by element; where the prototype draws something, it wins, with no
  variants. Done means ran live on his real Life, then a screenshot compared with the prototype (owner, 26 Nov 2026).
  **Superseded in scope:** prototype exclusivity superseded by [30 Nov, Into the chat and Tell Life](#30-nov-2026); live proof remains.
- **Try it on real life.** Get the main loop right first in a clickable prototype on the phone; try every proposal on
  a real matter of his; real data stays out of the repo (owner, 23 Nov 2026).

## Historical guidelines

Recorded decisions grouped by topic, including superseded decisions; see the dated log below.

### What decides

- Hiding something that mattered costs more than showing something useless; silence must mean "all handled"
  ([product, rules 1–2][product-rules]) (owner, 22 Nov 2026).
- Acting without asking is a ladder; anything sent in his name, spending money or irreversible is asked first, with the
  exact thing ([product, rule 3][product-rules]) (owner, 22 Nov 2026).
- Hidden is never unreachable: the conversation is the way to anything ([product, rule 4][product-rules]) (owner, 22 Nov 2026).
- Life's insides never show: no agents, roles, steps, models or prompts; "Life is working on it"
  ([product, rule 8][product-rules]) (owner, 22 Nov 2026).
- An empty screen is a valid screen; never fill it, never say all is well ([product, rule 9][product-rules]) (owner, 22 Nov 2026).
- Every ask gets a reply: heard at once, then an answer, a card or a line saying what Life couldn't do
  ([product, rule 10][product-rules]) (owner, 27 Nov 2026).
- Show something only if he needs it to answer what is asked now, if it changes what he does next, or if he would
  otherwise have to ask for it (owner, 23 Nov 2026).
- Where the approved prototype already draws something, it wins: no variants of it (owner, 26 Nov 2026).
  **Superseded in scope:** v4 exclusivity superseded by [30 Nov, Into the chat and Tell Life](#30-nov-2026).

### The screen

- Always there: the edge, the field at the bottom, the count (left) and the pendant (right); no tab bar, drawer or
  other screen (owner, 23 Nov 2026).
  **Superseded in scope:** always-on edge and fixed positions superseded by [28 Nov, glow and Duo controls](#28-nov-2026).
  **Superseded in scope:** "no tab bar" and "always there", scoped to the Life tab, superseded by [9 Dec, the Messaging tab](#9-dec-2026).
- The opening screen, at launch or back after 5 minutes: "Hi" and his first name, what is broken (never capped), at
  most 3 blocking asks and a pill for the rest ([product, rule 7][product-rules]) (owner, 26 Nov 2026).
  **Superseded:** no opening screen and no list of asks since [23 Dec, no Inbox](#23-dec-2026).
- Top controls: on the iPhone Duo all of them on the right, in every posture; on a regular iPhone the count top left,
  the pendant top right (owner, 28 Nov 2026).
- What is broken and needs him comes first: the thread opens on Life's line and the one button that fixes it
  (owner, 23 Nov 2026).
- Nothing opens another screen but a profile (over the thread, one level deep), a picture or a phrase to show, and the
  system's own viewer for a real document (owner, 23 Nov 2026).
  **Superseded in scope:** overlay list superseded by [30 Nov, Into the chat](#30-nov-2026).
- Dark only, for now; light mode on the phone is not built (owner, 26 Nov 2026).
  **Superseded in scope:** dark only superseded by [30 Nov, light mode](#30-nov-2026).

### The edge and the pendant

- The edge is the one exception to the no-borders, motion and colour rules ([brand, the edge][brand-values]) (owner, 23 Nov 2026).
  **Superseded:** the halo is gone ([9 Dec, the halo is gone](#9-dec-2026)).
- Idle and You speak: two soft grey lights turning over a faint ring that never goes dark, a crisp ring with a fixed,
  even, faint halo under them so they never cross bare black; every halo thin and close to the edge (owner, 23 Nov 2026).
- Speaking doubles their speed and pools the light by the field, flickering with the voice (owner, 23 Nov 2026).
- Life is working: the blue swell in Life's `ai` colour, stronger and faster, so working never reads as idle
  (owner, 23 Nov 2026).
- State changes glide over about a second; nothing jumps or restarts (owner, 23 Nov 2026).
- An answer landing gives one bright breath of the ring, then rest (owner, 23 Nov 2026).
- The edge goes still while Life can't be reached (owner, 23 Nov 2026).
- The pendant: the lit cream dot, breathing, while it records; a hollow ring when paused; coral only when it needs him,
  never while it simply records (owner, 23 Nov 2026).
- Pausing the pendant is its page's Pause switch, never a turn of the main session (owner, 23 Nov 2026; the page, his
  ruling of 27 Nov 2026).
- The pendant's own screen is a page (owner, 26 Nov 2026, lab pick D).
- The count is a round button showing the number; it becomes a coral mark when Life is out of reach (owner, 26 Nov
  2026, lab pick Settings 2 B; the mark superseded on 9 Dec 2026: the thread's notice alone).
- The count's tap plays his question "What's waiting on me?" and code's answer, at once, never a model turn
  (owner, 23 Nov 2026).
- What reaches him is ranked by the main session from his situation; code keeps the full list so nothing is lost, and
  the ranking runs in the background so the count's tap stays instant (owner, 23 Nov 2026).

### The field

- Typing, or holding to talk; a voice button is always the microphone ([brand, voice][brand-values]) (owner, 23 Nov 2026).
- Dictated words arrive a word at a time, their letters inking in from blurred to sharp; no cursor, no timer, no
  "Writing…" state (owner, 23 Nov 2026).
- The voice levels fill the width between Cancel and the microphone; voice bars show only while someone speaks
  (owner, 23 Nov 2026).
- The live microphone is filled in `fg`, never in the `ai` blue: blue means Life, not him (owner, 23 Nov 2026).
- Suggested asks, always on: the empty field shows Life's three likeliest next asks, one at a time, every 3 seconds,
  inked in like dictation (owner, 23 Nov 2026).
  **Superseded in scope:** superseded by [30 Nov, suggested questions](#30-nov-2026).
- A suggestion ends with a quiet send, an outlined circle that inks in last; tapping the field types as usual
  (owner, 23 Nov 2026).
  **Superseded in scope:** suggestion control superseded by [30 Nov, suggested questions](#30-nov-2026).
- The suggestions follow his latest action: an item he just unfolded, one he just answered, else what his last action
  brought to the bottom (owner, 23 Nov 2026).
  **Superseded in scope:** superseded by [30 Nov, suggested questions](#30-nov-2026).

### The thread

- One endless conversation, opening at its bottom, with "Pull down for earlier turns" and day separators; it grows only with what he
  and Life say (owner, 23 Nov 2026).
- The thread is continuous: nothing draws over it but the Pendant sheet (with its Pair and Replace sheets), "Are you
  sure?", the edge glow, a network's own sign-in page, and what only iOS draws (share sheet, Files picker, camera); Life
  out of reach and back online are turns in it in every layout, only the coral "!" stays fixed (owner, 30 Nov 2026; superseded on 9 Dec 2026: the thread's notice alone).
  In code, those are `OutsideThread`'s cases, the one door; the check fails on any other.
- What Life says comes in progressively: text word by word, blocks one after another, each from blurred to sharp; his
  own words appear at once; under Reduce Motion everything appears whole (owner, 23 Nov 2026; the answer now lands
  whole, its blocks one after another, 29 Nov).
  **Superseded in scope:** progressive words superseded by [29 Nov, App v4 rebuilt from v3](#29-nov-2026).
- The thread follows Life's reveal in batches (owner, 23 Nov 2026; replaced 29 Nov: one turn on the screen, nothing
  pushes in).
  **Superseded in scope:** superseded by [29 Nov, App v4 rebuilt from v3](#29-nov-2026).
- Small blocks stay as they are; a page-sized answer shows whole while it is the latest and collapses into its card
  when he next writes, never on its own (owner, 23 Nov 2026).
  **Superseded in scope:** collapse-on-next-ask superseded by [29 Nov, three layouts](#29-nov-2026).
- Turn by turn, one turn on the screen, as turn by turn v3 draws it: his words are a title card, rising from the field
  when typed or written in low as he speaks, then lifting; while Life works, one quiet line under them; when the answer
  lands, his words shrink to a caption at the top and the whole answer arrives at once, its parts one after another,
  scrolling under the caption when taller than the screen. A new ask sends the turn away up and blurred. Earlier turns
  are a full-screen pager, one turn a page, snapping from turn to turn, opened by "Pull down for earlier turns", a pull
  down or a wheel up. A turn Life starts has no title: one line of why, then its card rising from below. Every answer
  from Life is aligned left and opens with a large headline (owner, 29 Nov 2026; replaces 28 Nov's pinned question and
  23 Nov's word-by-word reveal and following).
  Superseded on 1 Dec 2026 by the following decision.
- Life answers in one continuous thread. Sending shows his words at the bottom. A growing answer follows the bottom until its beginning reaches the top. A long answer opens at its first line. Scrolling by hand pauses following until his next send (owner, 1 Dec 2026).
- Words for Life add a turn; decisions update in place. A new turn: anything that gives Life words to reply to (typed
  or spoken text, a pill that says words, a draft's quick-edit chip). In place, no new turn: an option, Yes or No, Later,
  Send this draft, picking a person, a rating, a name or note typed into the ask. No follow-up at all: Later, a rating,
  skipping an ask, an ask already answered; a failed send stays on its button. An ask answered away from the current
  turn (an earlier turn, a notification) updates where it is, and Life adds one short line at the bottom ("You sent the
  note to Sam"). A decision's follow-up ("Sent.", or a next ask that comes from it) appears under the ask, in the same
  turn or page (owner, 29 Nov 2026; his pick 1A of 30 Nov).
- **Superseded:** the thread layout setting is gone ([9 Dec](#9-dec-2026)). The thread layout is his setting, three modes: threaded; pager, each turn a page, a new turn a new page; mix, every
  turn but the last threaded and the last paged (his ask at the top, the answer at least a screen tall, scrolling when
  longer), a new turn sending the previous one up into the thread. An update changes a turn where it is. Components
  never know the mode (owner, 29 Nov 2026).
  Superseded on 1 Dec 2026 by the following decision.
- Show earlier restores past turns a day at a time.
- Into the chat ([design][into-chat]): everything the phone showed outside the thread is a turn, the Pendant page and
  what only iOS can draw excepted. The app answers a few words itself ("settings", "connection", "diagnostics",
  "backup", "pair"), at once and offline, its turns looking like Life's; "settings" shows every real setting, live, in
  one turn; the count stays the round number; a face's tap plays the name and the profile is the answer, replacing the
  profile over the thread (owner, 30 Nov 2026, picks 1A 2A 3A 4A).
- A block names a kind of content (a place, a paper, values in rows, things that wait), never a look; how it looks is
  the app's. A new need first extends an existing block or a new ref type that `items` draws; a new block only when no
  existing kind fits. Block-choice question cases check the main session picks the right one (owner, 30 Nov 2026).
- His picks of 29 Nov: the opening screen is a big "Hi" on the left, no date, then Life saying "Here's what's waiting on
  you" and the rows, with room between them, centred in the height; items in a list are rows that unfold their card
  under the row; a thing alone is one dark card; a replaced draft stays faded with why; a place is a tile with "Maps";
  which person is face tiles; work under way is a still ring. Cards swiped sideways are parked, his idea kept for later
  (owner, 29 Nov 2026).

### Items and asks

- An item is an ask or a matter, shown as a row, folded, or unfolded; copies are one live item, so a choice made in one
  shows in all (owner, 23 Nov 2026).
- An item has one state from the grid (needs you, Later, under way, waiting on someone, settled, queued, outdated,
  held, earlier draft, deleted for both of you, stopped), shown alike wherever it appears (owner, 23 and 26 Nov 2026).
- The grid grows with what really happens; a new state gets its row (its line, tap and Undo) before it is built, and
  nothing shows outside it (owner, 23 and 26 Nov 2026).
- An item changes state where it is; it never moves or vanishes; the count says what is left (owner, 23 Nov 2026).
- The item says how it stands, so no line repeats it; Life's lines are only for what happens between items
  (owner, 23 Nov 2026).
- An item is tappable only while it needs him or is under way; once settled it is history: no tap, no Reopen, its due
  date no longer coral (owner, 23 Nov 2026).
- One shape for every ask: who asks in large (face or mark), the one-line ask as title, the line "what · when", at most
  one line of why, the body of its kind, the answers; the row and the unfolded ask share the header (owner, 23 Nov 2026).
- A title is the one-line ask, what he must do, verb first and short, never a person's name alone (owner, 23 Nov 2026).
- Cards need a short imperative ask line written by the agent that asks (owner, 23 Nov 2026).
- An ask does not show its matter, for now (owner, 26 Nov 2026).
- Bodies by kind: a fix, why and numbered steps; a reply, its chat with the draft; a choice, option cards; a payment,
  the amount large, to whom, the IBAN in mono, the reference, "Open your bank"; a calendar add, when, where, reminder;
  a call, the number to tap and what to say; waiting on someone, one line and their last message, no answers
  (owner, 23 Nov 2026).
- A choice's options are cards: a radio, the name, Life's pick preselected, one line of facts, and for a place a
  "Google Maps ↗" chip that opens the place without picking it (owner, 23 Nov 2026).
  **Superseded in scope:** place control superseded by [29 Nov, seven picks](#29-nov-2026).
- A selected option is only a little lighter than the others, its radio filled (owner, 23 Nov 2026).
- "Life's pick" is blue everywhere, the ask's pick cards included: blue always means Life's guess (owner, 26 Nov 2026).
- A closing check opens with the matter's name, then why Life thinks it is done, then the question (owner, 26 Nov 2026).
- Your move and the payment ask follow the original prototype (owner, 26 Nov 2026, lab).
- Long work handed on shows as under way with its estimate, a still ring, never a spinner (owner, 26 Nov 2026, lab
  pick "on it, with an estimate" A). Its title says what is being done (its agent's line, else its kind's), never
  his words again; it opens the matter its work is on, else is a plain line (owner, 8 Dec 2026).
- A late reply lands at the bottom when he is free, led by a line that links back (owner, 26 Nov 2026, lab pick A).
- No "more details" button and no full view of everything: the rest stays behind the field (owner, 23 Nov 2026).
- Asks are built from a few typed parts; anything they don't fit renders through a plain fallback, recorded as a miss,
  and his real inbox run through the prototype is the test set (owner, 23 Nov 2026).

### Rows and unfolding

- No cards: rows are bare (face, title, line, no background), and no box wraps a list (owner, 23 Nov 2026).
- A row's line is what it is, then when it is due ("240 € for the leak · Fri"); coral only for today or tonight; no
  date, none shown (owner, 23 and 26 Nov 2026).
- A list of asks is always one vertical list of rows (owner, 26 Nov 2026).
- Several items in an answer come as rows; a single item arrives unfolded, in place, under Life's sentence of where it
  stands, with no page of its own (owner, 24 Nov 2026).
- A tap unfolds an item where it is; several can be open at once; each folds by its ⌃ or when answered; typing,
  speaking or Life's next message leave them open (owner, 23 and 26 Nov 2026).
- Unfolded, an item takes room above and below, its header grows, and a very faint wash sits behind it, with no edge
  (owner, 23 Nov 2026).
- Answer buttons live only on unfolded items and on an ask Life brings to the bottom (owner, 23 Nov 2026).
- A row offers only Later, and only for a task done outside Life (pay, call), on the newest list; a decision has no
  Later on its row (owner, 23 Nov 2026).
- Answered away from the bottom, an item folds in its new state and Life's line at the bottom says so ("You answered
  **Pay Tomas 240 €**"), the name a link that scrolls back and lights it once (owner, 23 Nov 2026).
  **Superseded in scope:** away-answer treatment superseded by [29 Nov, words add a turn and decisions update in place](#29-nov-2026).
- An ask Life brought to the bottom that he skips loses its buttons, and one quiet line closes it: "Left for now, still
  waiting on you" (owner, 23 Nov 2026).
  **Superseded in scope:** closing line superseded by [30 Nov, Into the chat](#30-nov-2026).

### Drafts

- A draft is branded per app: the app's own logo, the chat's name and size ("Halden house · 5"), "Open WhatsApp ↗" in
  the app's colour (owner, 23 Nov 2026).
  **Superseded in scope:** header superseded by [30 Nov, chat card](#30-nov-2026).
- A quoted message looks like its app everywhere: its mark, its colour, its link (owner, 26 Nov 2026).
- At most the last 5 cited messages plus the one replied to; older ones are "Earlier in WhatsApp"; unrelated ones in
  between are one quiet count, not tappable (owner, 23 Nov 2026).
- Tapping any message opens the real chat (owner, 23 Nov 2026).
  **Superseded in scope:** opening the chat from individual messages superseded by [30 Nov, chat card](#30-nov-2026).
- The chat is one global component, used wherever a chat shows: only the messages that matter to the ask, the rest
  one quiet count ("3 unrelated messages"); never an endless scroll; it scrolls, and opens at the bottom on the latest;
  it looks like its app (that app's look, adapted to Life's), and draws every capability of the app's capability grid
  (reply, mention, reaction, file) (owner, 28 Nov 2026).
  **Superseded in scope:** "never an endless scroll", in Messaging only, superseded by [9 Dec, the Messaging tab](#9-dec-2026) (full history); the chat strip stays bounded.
- A draft card's head: the person's or group's picture (initials when none) and name, the app's name, and an arrow that
  opens that chat (owner, 28 Nov 2026; replaces 23 Nov's "no app name").
- His messages take the app's colour mixed into black; the draft takes the app's own sent-bubble colour (WhatsApp's
  green), with a 1.5 px dashed outline that fades once sent ([brand, no borders][brand-values]) (owner, 21, 23 and 28 Nov 2026).
- Quick edits (shorter, warmer, other words) change a draft before it goes and need no Undo (owner, 23 Nov 2026).
- A held ask (another open ask into the same chat) waits behind the open one and is asked when it settles
  (owner, 26 Nov 2026).

### Taps and feedback

- Every tap shows its result: the button turns to doing ("Sending…", waiting for the real outcome), then done (a tick,
  "Sent", green) for one second, then the item takes its new state (owner, 23 Nov 2026).
- A failure shows on the button itself: "Not sent", tap to try again; or "May have gone", no retry (owner, 23 Nov 2026).
- The failure states ("Not sent", "May have gone", "Already answered") are designed in the lab and picked by him
  before anything draws them (owner, 26 Nov 2026).
- Answered at the same moment elsewhere, the later tap does nothing and reads "Already answered: Sent"
  (owner, 23 Nov 2026).
- Undo is an attempt, never a promise: "Undoing…", then "Undone · Reopen" (Reopen brings the ask back), or one line
  saying why it couldn't (owner, 23 Nov 2026).
  **Superseded in scope:** send-specific Undo superseded by [30 Nov, send cancellation and deletion](#30-nov-2026).
- A send has Undo only for the short while Life holds it; after that, never (owner, 26 Nov 2026).
  **Superseded in scope:** superseded by [30 Nov, send cancellation and deletion](#30-nov-2026).
- Under way never spins for ever: Life first tries to fix a stalled task unseen, else the item comes back to needs you
  with one line of why; a few minutes for a draft, a long task's own deadline for the rest (owner, 23 Nov 2026).
- An ask goes out of date when someone wrote in its chat since, he answered there himself, or its agent replaced it;
  the whole row fades to the back, its line the reason; unfolded, it folds (owner, 23 Nov 2026).
- Nothing traps him in a step: every question can be left, and typed or spoken words always answer (owner, 26 Nov 2026).
- The microphone is felt as it starts and as it stops; his ask as it goes, a card as it arrives and Life's answer as it
  starts, each with one light tap, never per word; an unlock or a pairing with how it ended; one setting turns every haptic of the app off (owner, 22 Dec 2026).

### Answers to his questions

- Life's words are full Markdown, as in AI chat apps: headings, lists, bold, quotes, code, tables, images, and `life:`
  names that unfold what they name in place (owner, 23 Nov 2026).
  **Superseded in scope:** answer tables are semantic blocks, rather than Markdown tables; superseded in that scope by [30 Nov, typed blocks](#30-nov-2026).
- Under the words, only what the answer is about, never a data model's page: items in their states, pictures, a table,
  a phrase to say, a place (owner, 23 Nov 2026).
- A picture, or a phrase to show someone, opens full screen on a tap: the one exception to "nothing opens a screen"
  (owner, 23 Nov 2026).
  **Superseded in scope:** full-screen exception superseded by [30 Nov, Into the chat](#30-nov-2026).
- Life failing to answer says "I couldn't answer that."; tapping his question asks again; never "tell the caretaker"
  (owner, 23 Nov 2026).
- Answer his question directly, as an assistant would, then go on: "What's on today" shows the day's list at once (no
  reveal step by step), then "You also have 3 decisions to make" and lists them (owner, 28 Nov 2026).
- "Did Jade answer?": "Yes, Jade answered at 9:12. Here's what she said.", then the chat, then the ready draft with its
  options (owner, 28 Nov 2026).
- "Tell Ben…" needs no lead line: straight to the draft card (owner, 28 Nov 2026).
- A card that arrives says first why, in one line: "Sam just texted that Café Dalon is closed today. Here's your
  draft." (owner, 28 Nov 2026).
- A day's events are a vertical list; a sideways row stops working past three (owner, 28 Nov 2026).
- One standard format for a day ("What's on today", "How's my day"), the same in every answer and follow-up
  (owner, 28 Nov 2026).
- The act first, its figure second: "Pay the electricity bill", then 84 € (owner, 28 Nov 2026).
- A block proposed for an answer must read on its own: no row he can't place (a bare "Maps", a lone event title, a
  floating face) (owner, 28 Nov 2026).

### While Life works

- One line under his words says what Life is doing now, until its answer starts; one line, never a list
  (owner, 24 Nov 2026).
- A step is a verb and what it acts on ("Reading your chat with Nora"): the verb quiet, the object bright, a person with
  their face; never a tool's, an agent's or a ref's name (owner, 24 Nov 2026).
- Each new step takes the last one's place: the old blurs away upward, the new inks in (owner, 24 Nov 2026).
- A step that reads or acts turns a spinner; thinking has its own mark (three dots circling) and a shimmering
  "Thinking…"; a retry says "Taking a little longer…" (owner, 24 Nov 2026).
- When the answer starts, the line blurs away and the words ink in where it was (owner, 24 Nov 2026).
  **Superseded in scope:** word reveal superseded by [29 Nov, App v4 rebuilt from v3](#29-nov-2026).

### Life's questions

- Life answers as it wants, then ends with its question when it needs one; a question is not an item, is not counted
  and never notifies (owner, 23 Nov 2026).
- Each kind of question gets its own control (owner, 23 Nov 2026, design E of the questions page).
- Which one or an offer: two equal pills under the question, the likelier inverted (cream, black text) and on the
  right; a yes before an act the same, the act's answer on the right (owner, 24 Nov 2026).
- An option with consequences: option cards with one line of facts and Life's pick in blue (owner, 23 Nov 2026).
- A value: a row of equal round pills with gaps, never a merged segmented control (owner, 23 Nov 2026).
- A person: their faces side by side; his own words: the field starts his sentence with Life's suggestion and the
  microphone calls softly (owner, 23 Nov 2026).
- Doing something else leaves the question, with no closing line (owner, 23 Nov 2026).
- An answer can start real work: it carries a small lit mark, and the work shows under his question as an item in its
  state; work that would send in his name becomes an ask with its draft, the yes on the exact words (owner, 23 Nov 2026).

### Profiles

- A face is a person's or organization's; a tap opens their profile over the thread: the face rises to the top, the
  thread blurs and darkens, the page eases in under it (owner, 23 and 24 Nov 2026).
  **Superseded in scope:** profile overlay superseded by [30 Nov, Into the chat](#30-nov-2026).
- Its sections: who they are to him, ways to reach them (round app buttons, no words), what needs him, where things
  stand, what waits on them, what is coming up, the last time, what they are like (in Life's blue) (owner, 23 and 24 Nov 2026).
- A glass back button, or a drag in any direction, lets it go and the face flies back (owner, 23 and 24 Nov 2026).
  **Superseded in scope:** superseded by [30 Nov, Into the chat](#30-nov-2026).
- A profile is one level deep, never a stack: tapping an item on it closes the profile and asks it in the thread, his
  bubble in his own words, then Life's answer (owner, 23 and 24 Nov 2026).
  **Superseded in scope:** superseded by [30 Nov, Into the chat](#30-nov-2026).
- An organization shows its own picture when Life has one, else its initials, never a generic mark; its face is a full
  circle everywhere (owner, 26 Nov 2026).
- The matter page and the profile use the generated overviews (owner, 26 Nov 2026, lab).

### Arrivals and notifications

- A follow-up card lands at the bottom with Life's lead, at once if he is free, else once he stops typing, speaking or
  reading; it never pushes away an open ask (owner, 23 Nov 2026).
- If he has scrolled up, nothing jumps: a small down pill shows (owner, 23 Nov 2026).
- In the app, no banner (owner, 23 Nov 2026).
  **Superseded in scope:** owner's pick of 6 Dec 2026 — show native notification banners while Life is open too.
- A notification is the ask: its one-line title, who and when, the draft, at most two answers (the main one and Later,
  in the card's words) (owner, 23 Nov 2026).
  **Superseded in scope:** owner's pick of 6 Dec 2026 — expanded notifications render rich content for every card type
  (drafts, plans, payments/QR, events, paid runs, links, questions) with up to four smart actions (recommended first,
  secondary one-tap option, Reply…, Later).
- Silence when it worked; only a failure notifies (owner, 23 Nov 2026).
- Answered on a notification, the ask lands in the thread as its item in its state, then his answer as his question in
  the card's words with the bell and the time (owner, 23 Nov 2026).
  **Superseded in scope:** notification bubble superseded by [29 Nov, in-place decisions](#29-nov-2026) and [30 Nov, Into the chat](#30-nov-2026).
- Opened without answering, Life brings the ask to the bottom with its answers (owner, 23 Nov 2026).
- "Hey Life": one notification that it was heard, replaced by the answer; not read aloud; no live listening; the
  pendant only ([hey Life page][heylife]) (owner, 27 Nov 2026).

### Failures and offline

- Offline, everything still works and is queued (his words with a small clock, his answers, his sends); back online,
  each goes only if nothing changed, and a dropped one says so; nothing is greyed (owner, 23 Nov 2026).
  **Superseded in scope:** "everything queued, nothing greyed", in Messaging only, superseded by [9 Dec, the Messaging tab](#9-dec-2026) (one inline mark, nothing queued).
- A failure that needs him is an ask of kind "fix": its face what broke, its title the one-line fix, its line what it
  costs and since when, its body the steps for where he is (owner, 23 Nov 2026).
- Away from home, a fix's main answer is "Remind me when I'm home"; it offers only a step Life can really do
  (owner, 23 Nov 2026).
- Life's code writes fix asks from a fixed list of failures it knows how to fix; the caretaker takes only what is not
  on the list (owner, 25 Nov 2026).
- What he can do nothing about is a notice: an ask's header only (mark, what is wrong, what it means and since when),
  no body, no answers, no tap, not counted; one per problem, settling like an item ("Back online · 2 sent")
  (owner, 23 Nov 2026).

### Words

- Wording follows [brand.md, wording][brand-wording]: the question first and ending in "?", nothing said twice, no
  system words, no number he can't act on (owner, 19 and 26 Nov 2026).
- A mark or a number on a control, never a word, wherever a mark can say it; words go to VoiceOver
  ([brand, minimal][brand-values]) (owner, 23 Nov 2026).
- "Later" is the one quiet word, on a solid `tint` pill with no border; a clock confused (owner, 23 Nov 2026).
- Words only on an ask's and a question's answers, a confirm's two choices and a draft's quick-edit chips; three words
  at most (owner, 26 Nov 2026).
  **Superseded in scope:** exclusive word list superseded by [30 Nov, words on controls](#30-nov-2026).
- Every fact once on a card: no name, title, line or icon said twice (owner, 26 Nov 2026).
- No numbers he doesn't need: no counts, durations, confidence or "1 of N" (owner, 26 Nov 2026).
- Life may say "I" in its sentences; a button never does (owner, 26 Nov 2026).
- No agent names or roles anywhere he looks (owner, 22 Nov 2026).

### Buttons and colour

- The recommended answer is the only cream fill, full width, saying what it does ("Send to Nora"); the others are equal
  quiet pills under it: Later (or the card's "Not now"), an alternative, Drop it; never bare text (owner, 23 Nov 2026).
  **Superseded in scope:** exclusive cream-fill reading superseded by [26 Nov, cream also marks chosen values](#26-nov-2026) and [30 Nov, Tell Life](#30-nov-2026).
- Side by side, Later comes first and the recommended answer is on the right, where the thumb is (owner, 26 Nov 2026).
- Cream also marks a chosen value (an on switch, a selected pill), the live microphone and Send, and "Delete for both"
  in the Undo confirm (owner, 26 Nov 2026).
- Colour means something: `flag` needs him, `ai` Life's guess, `ok` it worked; exceptions are an app's colours on its
  drafts, faces' hues and the aura ([brand, values][brand-values]) (owner, 26 Nov 2026).
- No hairlines anywhere: settings and tables separate rows by spacing only (owner, 26 Nov 2026).
- Emoji are monotone; reactions are the rating's 👎 👍 🤩, plus 👀 for handed-on work (owner, 26 Nov 2026). Never a
  mark that only says Life got his words: it always does, his phone shows it thinking and whether Life is online
  (owner, 4 Dec 2026).
  **Superseded in scope:** the reaction set, in Messaging only, superseded by [9 Dec, the Messaging tab](#9-dec-2026) (the network's reactions).

### The look

- Colours only from `tokens.css`: the 13 tokens plus `tint`, `glass`, `wash`; never a literal ([brand][brand-values])
  (owner, 26 Nov 2026).
- Manrope, seven sizes (26, 19, 16, 15, 13.5, 13, 11.5), weights 450, 600, 650; no capitals ([brand][brand-values])
  (owner, 19 and 26 Nov 2026).
- Four radii (pill, 12, 18, 22), spacing 8, 16, 24, 48 ([brand, shape][brand-values]) (owner, 26 Nov 2026).
- No borders, outlines or rings; the draft's dashed outline and the edge are the exceptions ([brand][brand-values])
  (owner, 19 Nov 2026).

### Motion

- Nothing jumps: every state change, new element and layout shift animates ([brand, motion][brand-motion])
  (owner, 19 Nov 2026).
- By itself only the edge, the pendant, the ink-in, the suggested asks and the thinking shimmer move; a long task is a
  still ring that fills at each milestone, never a spinner (owner, 26 Nov 2026).
  **Superseded in scope:** rotating suggestions superseded by [30 Nov, suggested questions](#30-nov-2026).
- Unfolding is not the ink: it measures first, scrolls just enough for the whole item to fit without its header going
  under the top edge, then opens in one 0.4 s reveal; folding reverses it (owner, 23 Nov 2026).
- Answers never sit under the field (owner, 26 Nov 2026).
- Motion is dialled back only after the owner has used it on the phone (owner, 23 Nov 2026).

### Voice

- Voice is read, not drawn: the words show dim and each turns cream as it plays; no waveform, no duration
  (owner, 26 Nov 2026).

### Settings

- An instruction he just gave shows as its switch, so a tap undoes it; "What can I change?" lists only real settings
  (owner, 26 Nov 2026).
- How he wants things: each choice on its person or matter (owner, 26 Nov 2026, lab pick Settings 1 C).
- Something broken first: the count becomes the warning, the fix as a sheet (owner, 26 Nov 2026, lab pick Settings 2 B).
  **Superseded in scope:** fix sheet superseded by [30 Nov, Into the chat](#30-nov-2026).
- Direct or smart mode: one setup card in the thread (owner, 26 Nov 2026, lab pick Settings 3 A).

### How a design is done

- Every proposal is tried on a real matter of his, not only a made-up one; real data stays in private places, never
  the repo (owner, 23 Nov 2026).
- A design brief, to a person or an agent, starts from this page: decisions already taken here are never asked again
  or redesigned away (owner, 28 Nov 2026: "I've already taken decisions on this").
  **Superseded in scope:** brief location superseded by the [30 Nov brief consolidation](#30-nov-2026).
- Prototypes are edited in this folder and checked in the designs app; never published as a copy elsewhere; every
  name, place and number in them made up (owner, 25 Nov 2026).
- A new or changed card is first scored, as a screenshot only, by a reviewer with no context (owner, 26 Nov 2026).
- Accessibility follows the design: clipped text is a bug; contrast and text size the prototype provides are not
  blocking: "I just want things to be fast" (owner, 27 Nov 2026).
- Done means ran live on his real Life, then a screenshot compared element by element with the prototype
  (owner, 26 Nov 2026).
  **Superseded in scope:** exclusive v4 comparison superseded by [30 Nov, Into the chat and Tell Life](#30-nov-2026).
- Composed, never bespoke: every screen is built only from Life's fixed set of components (the answer blocks, the card
  parts, App v4's components); agents and designs fill them with data and never draw new UI for one case, since agents
  can't write UI at runtime (owner, 28 Nov 2026: "we won't be able to cater for all of the multitudes of projects that
  people are gonna do… we have to build up all of the components in advance").
- A missing part becomes a general component: a design that needs something new proposes one component usable by any
  matter or project, with its data shape, marked "new component"; never a screen made for one example (owner, 28 Nov 2026).
- The review test: swap the example for a very different one (a photo cleanup for a CV, a trip for a party); if the
  screen breaks, it's bespoke (owner, 28 Nov 2026).

### Not doing

- A full screen for an ask, a zoom, a "more details" view (owner, 23 Nov 2026).
- Each tap becoming his bubble with a copy of the item at the bottom: it felt like a chat bot (owner, 23 Nov 2026).
- Reopen buttons on settled items; an outcome said twice (owner, 23 Nov 2026).
- Light mode on the phone, for now, and words on an answer outside the listed ones (owner, 23 and 26 Nov 2026).
  **Superseded in scope:** dark only superseded by [30 Nov, light mode](#30-nov-2026).
  **Superseded in scope:** word restriction superseded by [30 Nov, words on controls](#30-nov-2026).
- From AI chat apps: many conversations, a sidebar, regenerate, edit a message, copy, a model picker, a trace of the
  work (owner, 23 Nov 2026).
  **Scoped:** these are AI-chat conversations; Messaging's chats are his real chats ([9 Dec, the Messaging tab](#9-dec-2026)).

## Historical open questions

- Onboarding, round 2 ([host][onb-host], [phone][onb-phone]): the phone's onboarding in Life's thread rather than its own
  screens (not reviewed yet); one Full Disk Access ask for every Mac source; sign-in and payment pages opened inside
  Life's window; the former transcription provider issuing a key at sign-up; messaging apps connected from the phone only; a recovery key
  shown once; drawn, not decided.
  **Superseded in scope:** phone permissions portion settled by [30 Nov, phone permissions](#30-nov-2026); host proposals remain open.
- Turn by turn, before it ships: the arrivals rule first, then live items in history, "You" and "Life" labels against
  marks, centred reading, turns taller than the screen, the mesh beside the edge, the largest text sizes ([proposal][v5]).
  **Superseded in scope:** layout portion settled by [29 Nov, three layouts](#29-nov-2026).
- Turn by turn's first slice and the order after it ([proposal][v5]); the rows-or-tiles rule (rows always, tiles only
  for a run of at most 5 one-tap asks of one kind, 8 rows then "N more") ([design system][ds-tiles]).
  **Superseded in scope:** rows/tiles and first layout slice superseded by [29 Nov, seven picks and v3 rebuild](#29-nov-2026).
- Settings: the 9 proposals of 24 Nov ([board][settings]). The lab took 1 C, 2 B and 3 A; still open whether 1 B, 2 C
  and 3 C join them, whether Settings keeps only mode, devices and sending with logs and diagnostics behind one "For
  the developer" row, and Face ID before a Send changed by voice ([prototypes notes][prototypes]).
- How answer shapes are made (fixed blocks, components the agent composes, or generated HTML): the plan's; the
  components of 23 Nov are a proposal, and the lab left them open ([answer components][answers]).
  **Superseded in scope:** settled by [30 Nov, typed blocks](#30-nov-2026); semantic blocks only.
- The icons of the count and the pendant; what Later offers (a fixed "tomorrow morning", or a few choices); haptics.
  **Superseded in scope:** what Later offers is settled by [4 Dec, Later asks when](#4-dec-2026).
- An unrelated ask while he is in the app: follow its notification level (quiet: only the count; normal or urgent:
  lands once he is free), and whether Life should notify fewer asks at all.
- Ask row titles (30 characters, two lines clamped), two-line row spacing, the leading mark's order, dropping "Your
  move" ([design system][ds-rows]).
- Voices to name: one row right after the top blocking asks (above "N more"), opening the list of voices (18 Dec 2026, `voice-naming-list-walk`); still non-blocking and never in the badge count (updated 2 Dec 2026 from "in N more"; [design system][ds-voices]).
- His own step's title: the prototype names the action, the server sends the matter's name; a short imperative needs a
  prompt change ([waiting list audit][waiting]).
- Whether an ask's sub line may fall back to the matter it serves, given "no matter on an ask" ([waiting list audit][waiting]).
- Context with deep links: not designed yet (owner, 26 Nov 2026, lab).
- Not yet designed, from the inventory: Stop while Life answers, "what Life did" as a list, standing intentions, what
  he told Life, the budget gauge, a Live Activity ([inventory][inventory]).
  **Superseded in scope:** Stop is now drawn by AskField.swift; check the live inventory rather than this historical list.

## Decisions log

Newest first. The notes merged into this page, at their last commit: [current spec][spec], [design log][log],
[v4 guidelines][guidelines], [prototypes][prototypes], [answer components][answers], [component inventory][inventory],
[lab decisions][lab], [prototype audit][audit], [waiting list audit][waiting], [fresh eyes][fresh-eyes],
[parity][parity], [catalog][catalog], [assembly][assembly], [final][final], [integrate 2][integrate-2],
[layout][layout], [nav][nav].

### 25 Dec 2026

- **Voice naming: direct swipeable deck:** the voices row opens straight into the first waiting voice (no intermediate list hop), with a centered counter (`1 of N`) and `Skip` on the right, a swipeable moment card (`1 / N` dots and arrows, live word highlight, readable before Play, no auto-play, no progress bar or speed pill), one primary pill for a guess or likely face chips plus `+ Name someone` opening a focused search-and-create sheet (and direct typing/dictation in the bottom bar), and tactile in-place confirmation straight to the next voice (owner, 25 Dec 2026, picking Proposal A from the [voice naming rework](2026-12-25-voice-naming/index.html)). Supersedes `voice-naming-list-walk`. <!-- picks: voice-naming-direct-deck -->
- **Security split from Privacy, and Automation's tile shows one real small task:** Settings splits Security (who can use Life and what opens with his face: Hey Life voice check, Unlock from iPhone, Saved logins, Connected apps) out of Privacy (data sharing, sources, About you, Hidden, People and services, Privacy policy) so both sit cleanly in the six-tile home grid beside Preferences. The Automation tile draws one real small task ("Buy milk") showing what is left for him to do at the current level (You add it / Add it? + Add / Life added it ✓) rather than abstract bars (owner, 25 Dec 2026). <!-- open: visual refinements in Settings home and Security page; no standalone gate pick yet -->

### 23 Dec 2026

- **Settings left, Pendant right, small titles, no search for now:** off the Duo's side bar, every tab has Settings at the top left and the Pendant at the top right. Messaging's search is gone until one search covers every screen; its filters are round glass. Titles stay small: the large one, folding over the filters, made the list tremble (owner, 23 Dec 2026: "let's nuke the search for now", "liquid glass", "make them round as well"). <!-- picks: settings-left-pendant-right -->
- **Nothing but the message in a chat's bubble:** no time and no ticks in any bubble, picture, voice message, sticker or link card. A long press says when ("Today 21:04", and on his how far it went) over the reactions and options; his newest message alone has "Sent", "Delivered" or "Read" in quiet words under it, "Edited" stands under the bubble, and the day line comes back after an hour of quiet (owner, 23 Dec 2026: "it messes with our beautiful UI", "kind of like Instagram, it shows in the contextual menu"). <!-- picks: bare-message-bubbles -->
- **No Inbox:** two tabs, Life and Messaging, and no page of what waits on him. Broken setup is one line at the top of the chat and a notification; an agent's draft or decision is its notification, its chat or matter, and one row in the chat with Life at the time it was asked, gone once he answers; who questions are on the person's page and the voices page; updates and leftover setup are in Settings; the app's badge counts agents' questions and broken setup alone. "What's waiting on me?" gives the whole list (owner, 23 Dec 2026: "it's gonna be nuked"). Supersedes `home-three-parts`, `home-done-or-still-on` and `inline-setup-card`. <!-- picks: no-inbox -->
- **Bare tabs, a quiet pill that turns to glass in motion:** wherever Life draws its own tabs (an iPhone, the Duo open upright), the tabs' icons sit bare under the field with no capsule round them. The chosen one rests on a flat, quiet pill, so the field stays the one glass thing there; pressed, dragged or travelling, that pill is clear Liquid Glass, wider and shorter mid-trip, an icon filled only where it lies under it, and it goes flat again as it lands. What scrolls behind the tabs softens in iOS's own scroll edge, as under every bar: Life's own blur there was tried and dropped (owner, later on 23 Dec 2026: "let's just ship default for now, with the default iOS scroll edge blur", "remove any custom behavior"). The pill is his pick (owner, 23 Dec 2026, from a recording of ChatGPT's app: the active tab "not too liquid [glass] so that it doesn't draw too much attention compared to our composer", "ideally a mirror one-to-one"). Conversations keep the tabs under their composer until typing starts, just like Life (owner, 25 Dec 2026). They stand 26 pt above the screen's edge, and 16 pt on the Duo open upright, as far as the field stands from its sides (owner, 31 Dec 2026: "the tab should sit actually closer to the bottom of the screen"). The lens is the system tab bar's own, its platter cleared. Supersedes `chatgpt-tabs`' glass capsule (no sidebar and the Duo's side bar stay). <!-- picks: bare-lens-tabs -->
- **Write receipts say what changed and open it:** each confirmed change above a reply shows its actual words as a chat link (`ChatLinkRow`: sage tick, the link colour, `↗`, two lines at most, a press that gives under the thumb), with one muted line under it: "New instruction", "Instruction changed", "Instruction ended" or "Saved to memory". A tap opens that exact thing over the chat: an instruction to edit or remove, saved words to read; a change with nothing to open stays plain text (owner, 23 Dec 2026: "instead of just like they're clickable and then we should deep click into the specific memory in the settings so that people can delete it or edit it"). Supersedes `write-receipts-inline`'s collapsed "Saved to memory" row; its place, tick and fold past 3 stay. <!-- picks: write-receipts-open -->

### 22 Dec 2026

- **One loading look:** a screen with nothing to show yet draws what it knows (title, face, name), then Life's own spinner in its centre, never the system's, and never a placeholder or a shimmer of made-up content; what arrives then comes in from the top, section after section. The main thread always shows whatever it has. <!-- picks: one-loading-look -->

### 18 Dec 2026

- **Soft edges, top and bottom, as Claude draws them:** on the thread, a pushed page and Messaging's chat list, search and chats, content blurs and darkens into the page as it passes under the top bar and above and under the field and tabs: one smooth band from a little before each bar to the screen's edge, its blur and its dim rising together, never a hard-edged frosted strip and never one row showing as a shape behind the composer. A band shows only once content runs under its bar, so a page at rest at its top has none (owner, 18 Dec 2026, sharing Claude's app: "I like this from Claude, soft edge blurs colle top and bottom"). `softScrollEdges()`. Supersedes `bottom-bar-fade`'s clean fade and `main-screen-soft-edge`'s system edge; nothing is drawn behind the field and tabs themselves. <!-- picks: soft-scroll-edges -->
- **Soft edges are iOS's own, as in Claude's app:** on the thread, a pushed page and Messaging's chat list, search and chats, what scrolls under the top bar and the field and tabs softens in the system's soft scroll edge and stays faintly visible through their light glass; nothing of Life's is drawn over the scroll (owner, 19 Dec 2026, from a recording of Life beside Claude's app: Life's own band "is actually completely opaque. We can't see the contents like scrolling underneath", and it switched on and off; Claude's is "very subtle"). `.scrollEdgeEffectStyle(.soft, for: .vertical)` under each `safeAreaBar`. Supersedes `soft-scroll-edges`. <!-- picks: native-soft-edges -->
- **A light glass composer, as Claude draws it:** Ask Life's field and every chat's composer are a clearly visible glass pill a touch lighter than the page with a thin, legible edge; what passes under it is dimmed and blurred out of reading. In Ask Life's field the + sits in a round well on the left, the resting mic and the unlit Send in the same wells on the right; a lit Send and a running mic keep their solid cream; a chat's composer keeps its glass discs. The top bar's round buttons, the chosen tab's capsule, the search field and Close are the same glass, one family as in his screenshot (owner, 18 Dec 2026: "clear but slight glass composer, not a fan of the current composer"; tabs and top bar following it was the builder's call, named for his veto). One token, `Glass.bar`; one well, `Metrics.Opacity.well`. Supersedes `clear-bar-glass`'s clear unfrosted glass. <!-- picks: soft-glass-composer -->
- **A clean fade above the bottom bar:** the thread, a pushed page and Messaging's chat list fade out over 24 pt just above the field and the compact tabs, and nothing shows under them; the soft blurred edge stays at the top only (owner, 18 Dec 2026: "a blurry band under the composer instead of a clean fade", and a faint ghost pill behind the composer, which was a row blurred under it). `fadesAboveBottomBar()`. Narrows the soft scroll edge of 2 Dec to the top on these screens. <!-- picks: bottom-bar-fade -->
- **Tabs as ChatGPT draws them, no sidebar:** the sidebar and its toggle are gone in every pose. Wherever the system has no vertical bar on the side (an iPhone, the Duo open upright) the two tabs are small icon-only buttons centred under the field with no pill behind them; the chosen one sits in a clear glass capsule (`Glass.bar`) that slides to the other on a short spring while the tab changes at once ("must feel super snappy"). Where it has one (the Duo open on its side, or folded and held sideways) the tabs are the system's own, in that vertical bar on the right edge with Settings and the Pendant ("I never meant sidebar, I always meant native tabs on the side, on the right side"). No top-left button: Life has no chat list. The component gallery moves from the top bar to Settings → Diagnostics (owner, 18 Dec 2026, approving the drawn poses: "I agree with all other changes, let's go for it"; references in his data repo's `docs/design/references/2026-12-18-duo-navigation/` and `2026-12-18-compact-tabs/`). Supersedes `one-tab-pill`'s shared pill and `compact-tabs`' side tabs on regular width. <!-- picks: chatgpt-tabs -->
- **Naming voices: a list, then one at a time:** the voices row opens the list of every voice waiting, each row Life's question and one muted line (its reason for a guess, else the conversation it was heard in, then when); nothing ticked, nothing answered from the list. A row opens that voice; "One by one" walks them all in order. One voice: play first (the speed pill stays), where and when it was heard, Life's reason in its colour, then a big Yes when it guesses; with no guess, "It's me" first, then the people it may be, then "Someone else…"; "A stranger", "TV or video" and "Don't ask again" are one tap each, and when Life is sure it is TV or a stranger it asks that first. An answer slides the next voice in; the walk's end is the list again, what he named ticked under "Named just now". No counter, no Undo (Life keeps none for a voice), never named without his tap (owner, 18 Dec 2026, picking A and B from the [design](2026-12-18-voice-naming/index.html): "B default not preticked and: click on one name or row -> A; click on one by one and nice easy A flow"). Supersedes the voices row opening straight on the first voice. <!-- picks: voice-naming-list-walk -->

### 17 Dec 2026

- **Write receipts inline above the reply:** confirmed Ask Life writes show directly above the reply (even when a turn fails or stops after committing a write): each non-memory change inline with a sage tick (`Palette.ok`) and literal writer text (`WriteReceiptRow`), folding past 3 behind a quiet `"Show N more"` disclosure, with the collapsible `"Saved to memory"` row right under them when words were kept; plain text, no cards or borders (owner, 17 Dec 2026, picked A over a single collapsed row and a footer wash slip so stray writes are caught at a glance). <!-- picks: write-receipts-inline -->
- **Toasts that stack:** every toast is one module's, floating over the interface at the top: a capsule of the bars' clear glass (`Glass.bar`) whose glass forms as it settles into place and dissolves as it lifts off, with a light tap of the haptics as it lands, the success tap for good news ("haptic feedback on entering", the owner, the same day); several stand apart in a column, newest on top, three at most, each readable (a deck of overlapping glass reads as mud); new words about the same thing change inside the same capsule; a swipe up or sideways puts one away (owner, 17 Dec 2026: "they were supposed to be overlay over the interface and nice entering and exiting animations, looking beautiful liquid glass, stackable"). The column over a deck and the swipe's silence until the outage ends were the builder's, named for his veto. The connection toast is the first; its words, tap and 4 s stay. Supersedes `floating-connection-toast`. <!-- picks: stacking-toasts -->
- **The connection toast floats:** the one connection toast is drawn over the screen, a glass capsule just under the top bars (never over Back or their buttons) over both tabs and every page pushed on them, the thread included; the screen no longer shifts down to make it room (owner, 17 Dec 2026, asked to keep it pushing the screen down or float it over content: "Float over content"). His exception to "nothing draws over the thread", named in that invariant. Words, tap, "Back online" and a sheet's inline mark stay as `connection-toast` had them. Supersedes `connection-toast`. <!-- picks: floating-connection-toast -->
- **One glass pill for both tabs:** in compact width the two tabs sit in one clear glass pill, so each reads over what scrolls under it, the chosen one on a quiet fill that slides to the other on a tap. Before, only the chosen tab had glass and text ran straight through the other (owner, 17 Dec 2026, to "Put both tabs in one clear glass pill so each stays readable over content, with the selected tab still obvious": "do all and ship"). Supersedes `compact-tabs`' glass on the chosen tab alone; where the tabs show and hide stays. <!-- picks: one-tab-pill -->
- **Clear glass on Close:** every sheet's Close is the bars' clear glass (`Glass.bar`) too. The system frosts its own and offers no other glass, so Life draws them (`clearClose` in `Sheets`). A pushed page's Back stays the system's for now: hiding it stops the system's swipe back on pages that push plainly (Settings), and the swipe wins (`native-push-pages`); a clear Back follows once its swipe is proven. Cards, sheets and the toast keep the glass they had; the side rail of the iPhone Duo keeps the system's buttons, which it sizes itself (owner, 17 Dec 2026, to the same proposal: "do all and ship"). Extends `clear-bar-glass`; supersedes `glass-close-everywhere`'s system button. <!-- picks: clear-nav-glass -->
- **The soft edge on the main screen:** nothing is drawn behind Life's field and tabs: what scrolls under them softens in the scroll's own edge and shows through their glass, as on a chat page, on the thread and on every page under the field. The page-colored fade that turned solid behind the field is gone (owner, 17 Dec 2026: "i want same soft edge on main screen too please"). <!-- picks: main-screen-soft-edge -->

- **The pendant's page shows what it hears, live:** under its state and battery, where his sound is (pendant, phone, computer) with one line about it, then the last things heard: words as soon as they exist, each passage saying once how far its voices got. A voice with no name is a coloured face with no label, the same colour each time it speaks ("ok", owner, 17 Dec 2026); a guess reads "Maybe" and its likeness. The row he reads stays put when new speech lands. Picked, not built: TV folds into one line ("Sounds like TV, 5 min": "yes", same day), once TV is told from people reliably. <!-- picks: pendant-live-words -->

### 16 Dec 2026

- **One connection toast:** Life out of reach is said once for the whole app, a small glass capsule at the top of the screen above both tabs and every page pushed on them ("You're offline", "Your computer isn't answering", since when); a tap shows what it means where he is; back in reach it reads "Back online" (and how many waiting answers went) for 4 s, then goes. It sits above the tab view, which gives it the room, so it never covers the thread's or a chat's newest words nor their top bars; a sheet covers it, so a Messaging sheet repeats the notice inline. Replaces the thread's notice turn and the inline mark atop every Messaging screen: his veto of P6's reading of the "global toast" (owner's overnight ask of 16 Dec 2026, "Global connection toast: one app-wide indicator for no internet and Mac not reachable, replacing the in-chat offline component"; placement and behavior decided overnight, named for his veto). Supersedes `out-of-reach-notice-only` and `messaging-offline-muted`'s inline mark; a network down and the muted acts stay as they were. <!-- picks: connection-toast -->
- **Clear glass on the bars:** the bars and the composer (the ask field and every chat's composer with its chips, translation row and notices, the compact tab pill, the thread's top bar, the onboarding's back circle, the field's resting mic and unlit Send) are clear Liquid Glass with no frosted layer: over the black page only the glass's edge shows, and content scrolling under it refracts. One token, `Glass.bar`: `.clear` with the page's own tint at 85% (`Metrics.Opacity.barTint`; raised from 70%, owner, 17 Dec 2026: "tint a tad more"), so what passes under stays dim enough for the field's words; that tint is the one knob. In light the glass still shows the text behind sharply, so the composers' placeholder is darker there: ink at 75% (`Metrics.Opacity.promptLight`), against 60% in dark (owner, 17 Dec 2026, picking from 60/75/85: "75 OK"). A lit Send and a running mic keep their solid cream. Cards (already clear, 6 Dec) and sheets stay as they are; glass over messages (date separators, the new-messages pill, menus) is not a bar and keeps its own. The system's own bars (a pushed page's back button, the side tabs on the Duo and regular width) stay native (owner, 16 Dec 2026: still Liquid Glass, but the default glass looks frosted over black; he wants no lighter layer at all). Supersedes the frosted `.regular` look of the field (1 Dec), the compact tab pill (9 Dec) and the top bar; the soft scroll edge (2 Dec) stays. <!-- picks: clear-bar-glass -->

### 9 Dec 2026

- **Pair an app, not only iPhone:** Pairing codes connect any app (phone, Codex, Claude, ChatGPT, CLI), not only iPhone. Life's Mac menu bar and Windows tray use `Pair an app…` (matching Settings' `Pair an app` in `mac-step-words.json`), the phone onboarding instruction says `then Pair an app.`, the reopened pairing window on Mac and Windows is titled `Pair an app` with the pairing code shown for any app, and Life's OAuth approval page points to `Pair an app` in Life's menu. Supersedes the `Pair iPhone…` label from [2 Dec](#2-dec-2026) ("Sometimes pairing is not just with iPhone but menu bar menu says that", owner, 9 Dec 2026). <!-- picks: pair-an-app-wording -->
- **Settings drawn from Life's list:** Settings is its own glass button beside the Pendant (with no pendant, the one button), no longer a row inside the Pendant. Its root lists the sections in Life's order, each with its changed values; a section's page draws each setting by its kind: pills with cream for the chosen one (four that don't fit one line go two by two), a stepper, a switch, or a value that opens its own page; "Default: X" under each and Reset only when changed; spacing alone between rows; a subtle "i" on a row with words about it opens one solid half-height sheet (what it is, what changes, default, a note). Search, `settings/<key>` links, and Instructions with History and Add in its top bar. The phone holds no setting's key or words: a new setting needs no app release ("go with all your recommendations, as beautiful as you can", owner, 9 Dec 2026, on the simulator mock). Supersedes Settings inside the Pendant (4 Dec). <!-- picks: settings-from-the-read -->
- **The halo is gone:** the edge glow, its switch, its controls and its colours are removed from the app, the designs and the brand; working, speaking, a landed answer and no Mac each keep their own home (the steps line, the field, the answer, the thread's notice). Supersedes the edge's exception of 23 Nov, the off-by-default of 28 Nov and the halo-controls pick of 1 Dec. The thread layout setting (threaded, pager, mix) is gone for good too (owner, 9 Dec 2026). <!-- open: nothing to pick: a removal by his ruling -->
- **No Face ID before Send:** the setting, its switch and the Face ID prompt are gone; a card's Send (app, phone or Watch notification) sends its draft with the device unlocked, and the settings block's box of switches is now "Look" (appearance) ("nuke that Face ID check before sending, nuke it out of the code base", owner, 9 Dec 2026) <!-- open: nothing to pick: a removal by his ruling -->
- **Out of reach once, in words:** on the Life tab, the thread's notice ("You're offline", "Your computer isn't answering") alone says Life is out of reach; the top bar has no '!' button ("Thread notice only: the notice in the thread explains it in words; the top bar stays clean", owner, 9 Dec 2026). Supersedes the coral mark of 26 Nov. <!-- picks: out-of-reach-notice-only -->
- **One close, the system's glass:** every sheet closes with the system's glass close button (`Button(role: .close)`), in its bar (`CloseItem`) or its head (`SheetHeader`); no flat tile close ("Native glass everywhere: the system's glass close button on every sheet, as Settings in the Pendant already uses", owner, 9 Dec 2026). <!-- picks: glass-close-everywhere -->
His rulings of 8 Dec 2026 (`docs/plans/2026-12-08-chats-tab/decisions.md`), worded and approved by the plan review he delegated it to.

- **Two tabs:** Life (the one thread, unchanged) and Messaging, every chat of his but mail, in the system's Liquid Glass tab bar (its look in compact width superseded by the compact tabs below), shown once Life is paired and set up. The edge, the field, the count and the pendant are always there on the Life tab; Messaging has its own list and chat pages, with no field until the chat's own composer. <!-- picks: messaging-tab -->
- **Full history in Messaging:** a chat page scrolls its whole history, paged, opening on the newest. The chat strip stays bounded. <!-- picks: messaging-full-history -->
- **The network's reactions in Messaging:** reactions are the network's, any emoji the chat takes, in colour. <!-- picks: messaging-network-reactions -->
- **Out of reach in Messaging:** bridge down or Mac asleep is one mark, the app's own out-of-reach notice with Messaging's line (and the network's), inline at the top of every Messaging screen; it reads his "global toast" as that mark, never a toast over a chat, named for his veto. Mac asleep mutes every act, a network down only what touches that network; nothing is queued. <!-- picks: messaging-offline-muted -->
- **Not doing, scoped:** "many conversations, a sidebar" means AI-chat conversations; Messaging's chats are his real chats. <!-- picks: messaging-not-doing-scope -->
- **Draft ready and incoming messages (updated 28 Dec 2026):** a chat draft (an agent's card) notifies "Draft for X is ready" with every bubble whole; the tap opens that chat page with the draft, its name and Life's spinner first (`one-loading-look`), never the last screen. Incoming messages also notify per network when enabled in `messaging.messageNotifications` (owner ruling 28 Dec 2026 so he can mute native apps and use Life as his primary messaging client): strictly ids-only pushes, deterministic hot path, rich notifications with unlocked Quick Reply / Mark as read / Mute, and cross-device auto-dismissal. <!-- picks: draft-ready-notification -->
- **The message menu in Messaging:** a message's menu may reply, react, forward, edit, unsend and hide; every send still goes only as his card's answer. <!-- picks: messaging-message-menu -->
- **Full conversation, both ways:** a card's chat head opens its chat page; Open in <app> is one tap away on every chat page and in the head's menu. Refines the 28 Nov arrow and `chat-window`. <!-- picks: full-conversation-both -->
- **Compact tabs** (9 Dec, 14:50, his ChatGPT screenshots): the system's tab bar is much too large. On a compact-width iPhone the tabs are small icon-only glass buttons under the field, the chosen one in a glass pill that morphs on a tap, no labels (accessibility labels kept), Messaging's unread count kept; while he types (keyboard up) they hide and the field takes the room, with the keyboard's spring; a chat page hides them as it hid the system's. On the iPhone Duo, foldables and other regular-width layouts the system's own tabs stay, as its side tabs (`sidebarAdaptable`). <!-- picks: compact-tabs -->

### 8 Dec 2026

- Every file Life shows (a card's draft files, his asks' photos and files) opens on tap as a full page, zoomed out of its chip, in Quick Look (any kind); Back or the native swipe closes it ("press to see, beautiful native transition", owner, 8 Dec 2026). <!-- picks: files-open-full-page -->

### 6 Dec 2026

- **Show sent words immediately.** Draw the actual bubble in place for typed words, dictation and quick answers (17 Dec 2026). <!-- picks: send-in-place -->
- **Plain bullets:** an ask's or matter's dot is never coloured, whatever its day or kind ("no color on the bullet
  points, they don't mean anything", owner, 6 Dec 2026); a settled row keeps its tick, a later one its clock. Supersedes
  the coral dot for today, tonight and fixes. <!-- picks: plain-bullets -->
- **Pages grow from what he tapped:** a page opened from a row (an ask, "Name N voices", a matter breadcrumb, a face,
  a person's matter, a matter's draft) zooms out of it with the system's zoom and shrinks back into it on Back, a swipe
  from the left edge or a drag down; a page opened from no row (a notification, a link inside Life's words) still
  pushes. The system draws both ("the ones that grow from the item you press… natively handled by iOS", owner,
  6 Dec 2026). Refines `native-push-pages`. <!-- picks: zoom-from-row -->
- **Pages push natively:** an Ask, Matter or Person page opens with the system's push and closes with its back button or a swipe from the left (the edge or anywhere on the page), the composer staying put; no custom zoom, blur or drag. The thread keeps its own round glass buttons; a page has the system bar's round back button ("go back to fully native with side swipe to dismiss", owner, 6 Dec 2026). Supersedes the zoom, backdrop blur and custom swipe of 4 Dec. <!-- picks: native-push-pages -->
- **Tappable chat things in indigo:** every row that opens something (an ask, "Name N voices", "Confirm N people") draws its title and chevron in the indigo accent (`ai`), and a person's name inside Life's words too, so they read as links; done and later rows stay muted, the dots keep their colours ("keep indigo for now", owner, 6 Dec 2026). <!-- picks: indigo-chat-links -->
- **The third part is "Done, or still on?":** what Life has evidence is done first, then every other step of his, quiet and private matters included, each with Done, Not now and Drop; still 3 rows, outside the badge, no push. The app is his inbox and cleaning it is his (owner, 6 Dec 2026). Supersedes "a step not due never shows on home" (28 Nov 2026). <!-- picks: home-done-or-still-on -->
- **Faces stay on older turns:** a `which_person` block keeps drawing its faces once he has answered or moved on, since they say who the people are; only the latest turn takes a tap, the others' tiles fade and the picked one stays lit. A past `question` block still draws nothing: its buttons carry nothing his next message doesn't ("still didn't show, fix plz", owner, 6 Dec 2026). <!-- picks: faces-stay -->

### 5 Dec 2026

- **Answer blocks drawn natively:** every answer block kind, place and question included, is its own SwiftUI view drawn with Life's tokens, looking as before; the app keeps no A2UI renderer. (owner, 5 Dec 2026, "yes option A") <!-- picks: native-answer-blocks -->
- **Plain "Hi", rows with an inline chevron:** the greeting is "Hi", no name. Every ask, matter and voice row (`ChatLinkRow`) is its title in regular weight (he took the bold off the same day) with no underline and a chevron inline after its last word, in its font; no right-aligned chevron, no unfolding preview. A part's rest is a muted "Show N more" pill on the left under its rows (he brought the pill back the same day); rows sit a little further apart. Supersedes the underlined links with chevron preview of 3 Dec (owner, 5 Dec 2026). <!-- picks: inline-chevron-rows -->
- **Home in three parts, as Life says them:** the greeting, then up to three parts in a fixed order (what waits on him now, Life's questions, what looks done), each Life's sentence in chat text with at most 3 rows and an "N more" pill that unfolds the rest in place; an empty part is left out. Supersedes "broken items + ≤3 blocking asks" (owner, 5 Dec 2026). <!-- picks: home-three-parts -->

### 4 Dec 2026

- **Later is one tap:** an ask's Later pill is one tap with no menu and no `until` (gated on the server's `askAgainAt`, showing `"Back <when>"` beneath the pill; Life returns at its chosen time and reports it in `changed.until`). The pill spins while Life records it; the ask stays open, reads `"Back <when>"` and offers Undo, never vanishing under him. Settles "what Later offers" in Open questions (updated 18 Dec 2026 under vertical-1 Rule 11). <!-- picks: later-asks-when -->
- **Asks titled by their step; Life's words select in place:** a your move ask's title is its step, the matter only its breadcrumb; its Mark as done and Drop end that step alone, the next step's ask follows. Closing the whole matter is on the Matter page ("Mark matter done", "Drop matter", each confirmed). The Ask screen no longer carries who moves next: it lives on the Matter page only (no second fetch, no late layout shift). A long press on Life's words selects them in place with the system's handles and menu ("Ask Life about this", React); his bubble lifts with Copy and Edit and ask again; asks, places, tables and documents get native context menus, never a send. Life's reaction sits on his bubble's top corner and pops in. Supersedes the Ask screen's control bar below and the 30 Nov "Mark as done closes the matter". (owner, 4 Dec 2026) <!-- picks: step-titled-asks-and-selection -->
  **Superseded in scope:** "never a send", in Messaging only, superseded by [9 Dec, the message menu](#9-dec-2026).
- **In-chat progressive backdrop blur, persistent context-aware input & truthful send flow:** Asks, Matters, and Profiles render directly inside `RootView`'s chat `ZStack` (`InChatOverlayStack`) strictly above `ThreadView` and strictly below one persistent `AskField` in `.safeAreaBar(edge: .bottom)`, preserving `NavigationStack` at the root so iPhone Duo's right-side vertical rail stays native (showing `<` back while an overlay is open; regular iPhones show a true 44×44 circular Liquid Glass `<` back button with a 24 pt chevron). Each overlay drives a 120fps GPU-composited `.thinMaterial` progressive backdrop blur + source-frame zoom + horizontal swipe-to-dismiss from one continuous progress value with zero safe-area clipping so content scrolls full-bleed behind the top edge and behind `AskField`, and unblurs live as you drag back, stacking cleanly Chat → Ask → Matter → Profile. Main chat keeps one round Liquid Glass Pendant button: Settings is a native row inside the Pendant's full-screen `NavigationStack` (native `Button(role: .close)` on the Duo rail), no separate Settings button; the Pendant button morphs into the 24 pt `<` Back when an overlay opens, and zoom scales from the center, keeping scroll offset on close. Pendant and Settings cover `AskField`. The one persistent `AskField` adapts its placeholder to the open overlay, handles draft hand-editing in place (`Editing draft`), and returns cleanly to the main chat when sending a question or instruction about an overlay (superseding separate `"Tell Life"` bottom pills on Ask/Matter). Ask actions (`Send`, `Later`, `Yes`/`No`) sit inline right under the draft/card (Option A). Sending a draft drives live `DraftDelivery` ticks and button progress (`"Sending…"` → `"Confirming…"` → calm sage `✓ Sent` / `✓ Done`), stays on the confirmed state for 2 seconds, then returns automatically to the previous screen; failures preserve exact server reasons (e.g. `Not sent: LINE signed Life out…`), never auto-dismiss, and disable re-send on uncertain (`May have gone`) deliveries. (owner, 4 Dec 2026) <!-- picks: persistent-input-and-zoom-blur -->
- **Full-screen Matter view & Ask controls (Matters Rebuilt):** Any full-screen Ask (`CardFullScreenView`) belonging to a matter gives a direct one-tap jump (`MatterBreadcrumbLink`) into the full-screen Matter view (`MatterFullScreenView`), drawn in the same `ZoomPageShell` editorial grammar. The full-screen Matter view shows the ending, who moves next (`MatterControlBar` with `"I'm handling it"` / `"Hand back"`), active draft & open asks, wait and next look (`MatterWaitStrip`), coding/worker progress (`MatterCodingStrip`, including `pi` worktree branch), durable conversation (`MatterConversationList`), steps, and cited evidence (`MatterEvidenceRow`). The Ask screen folds in inline draft hand-editing/dictation (holding the matter on open and handing back if left unchanged), and matter-scoped Tell Life / quick-edit routing. Legible reading/UI text (`<= 19 pt`) uses Apple SF Pro while large display headlines (`>= 24 pt`) use variable DM Sans (`opsz` + `wght` with true italics). Drafts in non-primary languages may include `draft.translation`, rendered calmly beneath the exact sent bubble. (owner, 4 Dec 2026) <!-- picks: full-screen-matter-and-ask -->
  **Superseded in scope:** the Matter page's content and its breadcrumb superseded by [25 Dec, the matter page is one level above a request](#25-dec-2026); hand-editing and its fonts stay.

### 3 Dec 2026

- **Chat-first layout & text-first inline links:** Standard right-aligned subtle bubble for the owner and left-aligned plain Markdown (no bubble) for Life; park turn-by-turn and centered-text experiments. Opening screen keeps `"Hi"` plus a compact tappable list of waiting asks. Inside chat, asks and matters render as bold underlined text-first links (`ChatLinkRow`) with an optional trailing chevron that unfolds a quiet two-line muted preview underneath; never unfold full Ask cards inside chat. Keep A2UI baked in for compact semantic blocks (`place`, `phrase`, etc.). Keyboard never auto-opens on launch, Ask open, or notification open, and dragging anywhere on even a short thread (or tapping background) dismisses it smoothly. (owner, 3 Dec 2026) <!-- picks: chat-first-links -->
  **Superseded in scope:** A2UI for compact blocks superseded by [5 Dec, answer blocks drawn natively](#5-dec-2026).
- **Proper native Settings screen & top bar (Option A):** Stop injecting settings, connection, diagnostics, backup, or pairing turns into chat. Top bar keeps Settings on the top-left (plus a coral `"!"` connection button only when offline) and the Pendant dot on the top-right; Settings opens a native `NavigationStack` sheet (`SettingsScreen`) hosting all live setting groups plus Connection, Diagnostics, Backup, and Pair with Mac. (owner, 3 Dec 2026) <!-- picks: native-settings-screen -->
- **Full-screen zoom Asks, Matters & People + instant notification launch:** Tapping any Ask, Matter, or Person link opens a native full-screen `ZoomPageShell` with `.navigationTransition(.zoom)`, native `.presentationBackground(.regularMaterial)` progressive blur, and interactive swipe/drag scale-down dismiss. Custom full-screen Ask screens (`CardFullScreenView`) lead with Draft Messages (spacious chat strip, quick edits, floating bottom action bar). Tapping a push notification opens the full-screen Ask directly with zero flash of chat (showing a calm loading state if the card isn't cached yet) and zero keyboard autofocus. (owner, 3 Dec 2026) <!-- picks: zoom-full-screen-asks -->

### 2 Dec 2026

- **Dedicated first-run onboarding & radical simplicity:** Launch hands off from a static adaptive `L` splash (`LaunchL`) via a smooth scale-down/fade into a single continuous cinematic onboarding stage (`Pair` → `Notifications` → `Your pendant` → `Location` → `Microphone` → `Apple Health` → `You’re all set` → Thread). No sideways page pushing: background, one calm mist glow, persistent top bar (native Liquid Glass `<` back circle + steady progress dots), and airy floating bottom footer stay anchored while elements exit completely before the next step’s elements stagger in. Confirmed Mac pairing settles for ~2.2 s (tappable immediately if in a rush). The `You’re all set` finale uses one bare drawn sage-green checkmark with zero rings, discs, or gradients above `Open Life`. (owner, 2 Dec 2026) <!-- picks: onboarding-single-stage -->
  **Superseded:** by [23 Dec, one day](#23-dec-2026).
- **Inline QR pairing & Mac menu bar:** The Pair screen embeds a compact borderless rounded-square QR viewfinder directly on screen (one-tap `Allow camera` in place, `Other options` sheet for iPhone Camera and Paste link) and renders Life’s actual vector `L` mark inline when referencing the Mac menu bar (`Click [L] in your Mac’s menu bar,\nthen Pair iPhone.`). Mac menu bar shows a calm startup loading state, renames pairing to `Pair iPhone…`, and auto-shows the 5-minute QR code immediately on open. (owner, 2 Dec 2026) <!-- picks: inline-qr-pairing -->
  **Superseded in scope:** the `Pair iPhone…` label superseded by [9 Dec, Pair an app](#9-dec-2026).
- **Global look, copy & motion rules:** Replace neon green `#30d158` globally with calm sage `--ok` (`#78b88a` dark / `#2c7a4b` light); keep green strictly restrained on confirmation. Hard zero-borders rule everywhere (no `.stroke` outlines on options, previews, or viewfinders). Float bottom footers over full-bleed scrolling content via `.safeAreaBar(edge: .bottom)` + `.scrollEdgeEffectStyle(.soft, for: .vertical)` (never opaque bottom bars slicing scrolled content) and hide scrollbars during guided onboarding. Use `Glyph(.mic)` consistently for microphone everywhere. Never use em dashes (`—`) or en dashes (`–`) in user-facing copy, avoid prosaic fluff, control line breaks intentionally on centered copy, and give pills more horizontal than vertical padding. (owner, 2 Dec 2026) <!-- picks: sage-brand-green -->
- **Inline setup & reusable zoom page:** Welcome opens clean after >5 min; unfinished inline setup uses quiet Variant A with optically symmetrical padding, horizontal pill-to-checkmark morph kept visible in-sitting until all done (`You’re all set`), and consistent `"Set up your phone"` title. Keep reusable `ZoomPageShell` (static global backdrop blur + native `.navigationTransition(.zoom)` + live bottom `AskField`) for future full-focus pages like People’s Page. (owner, 2 Dec 2026) <!-- picks: inline-setup-card -->

### 1 Dec 2026

- 1 Dec 2026: Tell Life sends a visible turn like any other send; a later answer never takes focus from a newer send or link. Setup turns follow the same scroll and respect a hand scroll; a notification without a matching ask leaves the viewport in place and resumes following. The field and controls use native scroll-view safe-area bars. <!-- picks: thread-keyboard -->

- The owner picked variant A for ask cards, the ask field, halo controls (superseded: the halo is gone, [9 Dec](#9-dec-2026)), backup, connection, diagnostics, onboarding, pendant, profile, settings rows, answer blocks, shared components and thread items. <!-- picks: first-design-variants -->

- Leave clearly more space between the owner's words and Life's reply in turn by turn and mix.
  Superseded on 1 Dec 2026. Leave 40 pt between his words and the reply and 48 pt between turns. <!-- picks: thread-speaker-gap -->
- In threaded, put the owner's words in a right-aligned bubble. Life's answer starts at the leading edge. <!-- picks: thread-question-bubble -->
- Use fewer text sizes across the conversation. Make paragraphs, lists and section labels large enough to read
  alongside the owner's message. The thread uses a 22-point reading size and a 26-point headline, both scaled
  with Dynamic Type. This supersedes the length-based sizing of 28 Nov and the 44-point one-idea headline.
  Superseded on 1 Dec 2026. Messages use 17 pt regular, H1 uses 22 pt semibold and H2/H3 use 17 pt semibold. All follow Dynamic Type.
  Superseded later on 1 Dec 2026: H1 shares the 64 pt greeting, H2 is 32 pt and H3 and deeper are 24 pt, semibold. Body and owner messages remain 17 pt regular.
  Superseded on 22 Dec 2026: H1 and the greeting are 48 pt; the rest is unchanged. <!-- picks: thread-reading-size -->

### 30 Nov 2026

- The phone keeps light mode: Auto, Dark or Light, as the app ships it; designs cover both themes (owner, 30 Nov 2026). <!-- picks: phone-appearance -->
- Into the chat: his picks 1A 2A 3A 4A ([The thread](#the-thread)). <!-- picks: decision-follow-up phone-turn waiting-count settings-turn -->
- Tell Life about this: [v2](2026-11-30-tell-life-about-this-v2.html), join B (one block: bar and field in one rounded capsule), his pick; only on an opened item, a worded pill, sent as his turn "About <title>: …", the processing only on the pill (superseded on 1 Dec: normal visible turn). <!-- picks: tell-life-join -->
- Chat card: the 28 Nov contract is approved. Person or group picture (initials if none), name, app, arrow opens the real chat; a bounded maximum height and scroll initially at the latest message. Swift and the HTML library must match it. <!-- picks: chat-window -->
- Suggested questions: follow-ups under the latest answer only; no rotating suggestions in the empty field. <!-- picks: latest-suggestions rotating-field -->
- Send cancellation and deletion: offer cancel during the actual short hold; after send, delete-for-everyone only where the chat allows it, with confirmation. No universal Undo or promised duration. <!-- picks: send-cancellation -->
- Words on controls: keep destination words ("Maps", "Open app") where they clarify the action, and the approved worded exceptions (answers, confirms, quick edits, Later, Tell Life, Allow/Why?); icons elsewhere. <!-- picks: destination-words -->
- Phone permissions: [picked list in the thread](2026-11-29-setup-permissions/index.html), Allow and Why? in each row, Why? expands in place, microphone during setup, and both iOS location asks explained. <!-- picks: permission-reason -->
- Typed blocks: semantic content kinds only, extend an existing block or items ref first; see [the thread decision](#the-thread) (30 Nov). <!-- picks: semantic-answers -->
- Brief consolidation: the latest explicit pick governs its scope, even if not yet in App v4 or Swift; implementation gaps are tracked separately. The life-ui-ux-design skill is the current brief. <!-- picks: brief-authority -->

#### Checked picks

From 30 Nov onward, each dated entry names its pick IDs in a `picks` comment. An undecided entry carries `open: <reason>` instead.
Each ID names the approved part of a decision covered by [its Bun check](../../scripts/gates/design-decisions.test.ts).
The scene illustrates the behavior named here. Other choices in that scene keep their own approval status. When a later pick changes that behavior, mark the old row superseded and name the replacement.

| Decision ID | Status | Picked behavior | Scene |
|---|---|---|---|
| `write-receipts-inline` | approved | Confirmed Ask Life changes render inline above the reply (and on failed/stopped turns) with a sage tick and literal writer text, folding past 3 behind "Show N more" | [WriteReceiptRow](../../apps/ios/Life/Thread/WriteReceiptRow.swift) |
| `write-receipts-open` | approved | A confirmed change shows its own words as a chat link with what became of them under it, and a tap opens it; one with nothing to open stays plain | [WriteReceiptRow](../../apps/ios/Life/Thread/WriteReceiptRow.swift) |
| `voice-naming-direct-deck` | approved | The voices row opens straight into the first waiting voice (no list hop) with a swipeable moment card (readable before Play, no auto-play), primary guess pill or likely face chips plus a focused search-and-create sheet, and in-place confirmation advancing straight to the next voice | [VoicesFullScreenContent](../../apps/ios/Life/Items/VoicesFullScreenContent.swift) |
| `voice-naming-list-walk` | superseded by `voice-naming-direct-deck` | The voices open on their list (question, reason or conversation, when; nothing ticked); a row opens one voice, "One by one" walks them; Yes for a guess, "It's me" first without one, a stranger, TV and background one tap; the end is the list with what he named | [Naming voices](2026-12-18-voice-naming/index.html) |
| `pendant-live-words` | approved | The pendant's page: where his sound is, then the last passages heard, live; a voice with no name is a coloured face without a label, a guess says Maybe and its likeness | [LatestTurnsView](../../apps/ios/Life/Pendant/LatestTurnsView.swift) |
| `stacking-toasts` | approved | Toasts float at the top over both tabs and the thread in one column of clear glass capsules, newest on top, three at most, each put away by a swipe; out of reach is one of them (title, mark, since; a tap for the line; "Back online" for 4 s); a sheet repeats it inline | [ToastHost](../../apps/ios/Life/Toasts/ToastHost.swift) |
| `floating-connection-toast` | superseded by `stacking-toasts` | Out of reach, one glass toast floating at the top of the app over both tabs and the thread (title, mark, since; a tap for the line; "Back online" for 4 s); a sheet repeats it inline | [ConnectionToast](../../apps/ios/Life/Root/ConnectionToast.swift) |
| `connection-toast` | superseded by `stacking-toasts` | Out of reach, one glass toast at the top of the app above both tabs (title, mark, since; a tap for the line; "Back online" for 4 s); a sheet repeats it inline | [ConnectionToast](../../apps/ios/Life/Root/ConnectionToast.swift) |
| `soft-glass-composer` | approved | The field and the chat composer are a visible light glass pill, a touch lighter than the page with a thin edge, what passes under it out of reading; in Ask Life's field + in a round well on the left, resting mic and unlit Send in wells on the right (a chat's composer keeps its discs); top bar, search and Close the same glass (`Glass.bar`) | [AskField](../../apps/ios/Life/Field/AskField.swift) |
| `native-soft-edges` | approved | The thread, pushed pages and Messaging's list and chats soften under the top and bottom bars in iOS's own soft scroll edge, content faintly visible through the bars' light glass; nothing of Life's drawn over or behind the bars, its own tabs included (the owner, 23 Dec 2026: "default iOS scroll edge blur… remove any custom behavior"). Since 26 Dec the bottom above the tabs also has Life's drawn blur, and since 27 Dec the chat list's top is Life's own blur and fade in place of the system's, down to the network filters, rows still seen through it (since 30 Dec a chat's top, and only a chat's, is Life's own blur with no black fade: the owner, "I decided to just remove the black one, but I never said to remove the blur"); which edge has what, on every Duo pose, is one table: [EdgeBlur](../../apps/ios/Life/Root/EdgeBlur.swift) | [ThreadView](../../apps/ios/Life/Thread/ThreadView.swift) |
| `soft-scroll-edges` | superseded by `native-soft-edges` | The thread, pushed pages and Messaging's list, search and chats blur and darken into the page in one smooth band at the top and bottom bars, only where content runs under them; Home's opaque section headers stay sharp | [ThreadView](../../apps/ios/Life/Thread/ThreadView.swift) |
| `one-floating-glass` | approved | Every pill, menu and round button over a page (the session pill, toasts, the unread and draft pills, the arrow down, filters, the reaction bar and message menu) wears the composer's glass, `Glass.bar`, words on it or not; lit ones name their colour. Android: the composer's fill (`JumpPill`). No other glass passes the gate | [Glass](../../apps/ios/LifeUI/Design/Glass.swift) |
| `dictation-bar` | approved | A dictation begun in Life's chat goes on over the rest of the app: away from that chat, one bar over the foot of the page in front (waveform, time, last words, Stop, Send; then where the words went), never over the thread, and nothing on the page moves. iPhone, Mac and Android | [DictationBar](../../apps/ios/Life/Dictation/DictationBar.swift) |
| `clear-bar-glass` | superseded by `soft-glass-composer` | Bars and the composer (field, chat composer and its rows, compact tab pill, top bar, onboarding back circle, resting mic and unlit Send) are one clear unfrosted glass, `Glass.bar`; cards and sheets keep theirs (Close: `clear-nav-glass`) | [Glass](../../apps/ios/LifeUI/Design/Glass.swift) |
| `bottom-bar-fade` | superseded by `native-soft-edges` | The thread, pushed pages and the chat list fade out cleanly just above the bottom bar (field, compact tabs), nothing under it; the soft edge only at the top | [ThreadView](../../apps/ios/Life/Thread/ThreadView.swift) |
| `bare-message-bubbles` | approved | A chat's bubble holds its message alone: no time, no ticks. A long press says when, over the reactions and options; his newest message alone says how far it went, under it; the day line comes back after an hour of quiet | [MessageCaption](../../apps/ios/Life/Messaging/MessageCaption.swift) |
| `settings-left-pendant-right` | approved | Off the Duo's rail every tab has Settings at the top left and the Pendant, once one is paired, at the top right (the owner, 27 Dec 2026), under a small title that never folds; Messaging's filters are round glass | [PhoneControls](../../apps/ios/Life/Root/PhoneControls.swift) |
| `no-inbox` | approved | Nothing lists what waits on him, broken setup is one line at the top of the chat | [ThreadView](../../apps/ios/Life/Thread/ThreadView.swift) |
| `bare-lens-tabs` | approved | With no vertical bar on the side (iPhone, Duo open upright) the tabs are bare icons under the field, the chosen one on a flat quiet pill that is clear Liquid Glass only while pressed, dragged or travelling; what scrolls behind them softened by iOS's own scroll edge; no sidebar: with a vertical bar (Duo on its side, or folded and held sideways) the system's own tabs in it, on the right edge | [CompactTabBar](../../apps/ios/Life/Root/CompactTabBar.swift) |
| `chatgpt-tabs` | superseded by `bare-lens-tabs` | No sidebar: with no vertical bar on the side (iPhone, Duo open upright) the two tabs are small icons under the field, the chosen one in a sliding glass capsule (`Glass.bar`, as `soft-glass-composer` draws it), no pill behind; with one (Duo on its side, or folded and held sideways) the system's own tabs in that bar on the right edge | [CompactTabBar](../../apps/ios/Life/Root/CompactTabBar.swift) |
| `one-tab-pill` | superseded by `bare-lens-tabs` | Compact width: the two tabs as small icon-only buttons in one clear glass pill under the field, the chosen one on a fill that slides, hidden while the keyboard is up or under a chat page; regular width and the Duo keep the system's side tabs | [CompactTabBar](../../apps/ios/Life/Root/CompactTabBar.swift) |
| `clear-nav-glass` | approved | A sheet's Close (`CloseItem`, `SheetHeader`) is `Glass.bar`, drawn by Life; a pushed page's Back stays the system's, its swipe kept; the Duo's rail keeps the system's | [Sheets](../../apps/ios/Life/DesignSystem/Sheets.swift) |
| `main-screen-soft-edge` | superseded by `native-soft-edges` | Nothing is drawn behind Life's field and tabs: content softens in the scroll's own edge, as on a chat page | [RootView](../../apps/ios/Life/Root/RootView.swift) |
| `pair-an-app-wording` | approved | Pairing uses the single label `Pair an app` (from `mac-step-words.json`) across Mac menu bar, Mac/Windows pairing window, iOS onboarding, Windows tray, and OAuth approval page | [MenuBar](../../apps/mac/Sources/LifeApp/MenuBar.swift) |
| `out-of-reach-notice-only` | superseded by `stacking-toasts` | Out of reach, the Life tab says it once: the thread's notice in words; no '!' in the top bar | [Notices](../../apps/ios/Life/Items/Notices.swift) |
| `glass-close-everywhere` | superseded by `clear-nav-glass` | Every sheet's Close is the system's glass `Button(role: .close)`, in the bar (`CloseItem`) or the sheet's head (`SheetHeader`) | [Sheets](../../apps/ios/Life/DesignSystem/Sheets.swift) |
| `compact-tabs` | superseded by `bare-lens-tabs` | Compact width: the two tabs as small icon-only glass buttons under the field, the chosen one in a morphing glass pill, hidden while the keyboard is up or under a chat page; regular width and the Duo keep the system's side tabs | [CompactTabBar](../../apps/ios/Life/Root/CompactTabBar.swift) |
| `search-third-tab` | approved | Search is the third tab and finds anything but chats: results by kind, three rows each, a chip per kind, late answers only adding; the field, tabs and blur stand where the other tabs have them; a second tap brings the keyboard | [SearchTab](../../apps/ios/Life/Search/SearchTab.swift) |
| `messaging-tab` | approved | Once paired, Messaging is a tab beside Life with its own stack, as `bare-lens-tabs` draws them | [MessagingTab](../../apps/ios/Life/Messaging/MessagingTab.swift) |
| `messaging-full-history` | approved | A chat page scrolls its whole history, paged, opening on the newest; the chat strip stays bounded | [ChatPage](../../apps/ios/Life/Messaging/ChatPage.swift) |
| `messaging-network-reactions` | approved | A chat page shows the network's reactions, any emoji, in colour | [ReactionPills](../../apps/ios/Life/Messaging/MessagingComponents.swift) |
| `messaging-offline-muted` | superseded by `stacking-toasts` | Out of reach, every Messaging screen shows the one out-of-reach mark inline at its top with Messaging's line, never a toast | [MessagingTab](../../apps/ios/Life/Messaging/MessagingTab.swift) |
| `messaging-not-doing-scope` | approved | "Not doing: many conversations" means AI-chat conversations, never his real chats | [Current brief](../../.claude/skills/life-ui-ux-design/SKILL.md) |
| `draft-ready-notification` | approved | A chat draft notifies "Draft for X is ready", every bubble whole; incoming messages also notify per network when enabled in `messaging.messageNotifications` (ids-only push, rich view, Quick Reply/Mark as read/Mute); the tap lands straight on that chat | [DraftLandingPage](../../apps/ios/Life/Messaging/DraftLandingPage.swift) |
| `one-loading-look` | approved | First loads: what is known at once, then Life's spinner centred after 0.3 s, then the content in order; no made-up placeholder and no system indicator | [PageLoading](../../apps/ios/Life/DesignSystem/PageLoading.swift) |
| `messaging-message-menu` | approved | A long-pressed message lifts with the reaction bar over it and Reply, Edit, Unsend, Forward…, Translate as its chat takes them; a swipe right replies; every send goes as his card's answer | [ChatPage](../../apps/ios/Life/Messaging/ChatPage.swift) |
| `full-conversation-both` | approved | A card's chat head opens its chat page ("See full chat"); Open in <app> is one tap away on every chat page and in a message's menu | [DraftView](../../apps/ios/LifeUI/Draft/DraftView.swift) |
| `later-asks-when` | approved | Later is one tap with no menu or `until` (gated on the server's `askAgainAt` and showing `"Back <when>"` beneath the pill); pending spinner, then `"Back <when>"` with Undo, the ask kept open. | [AskComponents](../../apps/ios/Life/Items/AnswerPills.swift) |
| `files-open-full-page` | approved | A tap on a file chip (a card's draft file, his ask's file) pushes a Quick Look page zoomed out of the chip; Back or the swipe closes it. A picture has Save beside Share: one tap to Photos, its tick in place (the owner, 2 Jan 2027) | [FilePage](../../apps/ios/Life/Items/FilePage.swift) |
| `send-in-place` | approved | His own message appears in place as soon as he sends. | [ThreadView](../../apps/ios/Life/Thread/ThreadView.swift) |
| `persistent-input-and-zoom-blur` | approved | One persistent context-aware `AskField` over the thread and its pages (their zoom, blur and custom swipe superseded by `native-push-pages`), native Duo vertical rail, inline Option A Ask actions, live send progress (`Sending…` / `Confirming…` → calm sage `✓ Sent` → 1 s auto-return, his 4 Dec 2026 pick; the row then stays settled in place), and truthful `Not sent:` / `May have gone` errors. | [OutsideThread](../../apps/ios/Life/Root/OutsideThread.swift) |
| `step-titled-asks-and-selection` | approved | A your move ask titled by its step (Mark as done ends that step; the whole matter closes on the Matter page), no who-moves-next bar on the Ask screen, Life's words selectable in place with native menus, Life's reaction on his bubble's corner. | [SelectableText](../../apps/ios/LifeUI/Chat/SelectableText.swift) |
| `native-answer-blocks` | approved | Every answer block, place and question included, is its own SwiftUI view with Life's tokens; the app has no A2UI renderer. | [PlaceBlock](../../apps/ios/LifeUI/Cards/PlaceBlock.swift) |
| `home-three-parts` | superseded by `no-inbox` | Home greets him, then Life's parts in order (now, questions, done), each its sentence, at most 3 rows and an "N more" pill unfolding in place | [ThreadView](../../apps/ios/Life/Thread/ThreadView.swift) |
| `chat-header-in-page` | approved | A chat page's header (Back, who, its apps) is part of the page: over its scroll, in the composer's glass, gone with it on Back and swipe; on the Duo's rail Back is the system's | [ChatPageBar](../../apps/ios/Life/Messaging/ChatPageBar.swift) |
| `swipe-between-tabs` | approved | Only a tap changes tab, never a sideways swipe (the owner, 27 Dec 2026). Every page stays mounted (`TabStack`), so a tap costs no more than showing one; the Duo's rail keeps the system `TabView`; a chat row swipes left only (Archive, Mute, Pin), Read and Unread in its menu | [RootView](../../apps/ios/Life/Root/RootView.swift) |
| `sent-under-pill` | approved | A sent bubble pinned at the top rests under the session pill, by the pill's own distance to the screen's top on the Duo | [ThreadView](../../apps/ios/Life/Thread/ThreadView.swift) |
| `native-push-pages` | approved | Ask, Matter and Person pages pushed on the root `NavigationStack` (system push, back button, swipe back), each with the `AskField` | [OutsideThread](../../apps/ios/Life/Root/OutsideThread.swift) |
| `zoom-from-row` | approved | A page opened from a row grows from it and shrinks back into it: the system's zoom (`pageZoomSource`, `.navigationTransition(.zoom)`); Back, edge swipe and drag down | [OutsideThread](../../apps/ios/Life/Root/OutsideThread.swift) |
| `plain-bullets` | approved | An open ask's or matter's row has one plain dot, never coloured; ticks and clocks stay muted | [ChatLinkRow](../../apps/ios/Life/Items/ChatLinkRow.swift) |
| `indigo-chat-links` | approved | Rows that open something (asks, Name N voices, Confirm N people) and names in Life's words drawn in the indigo accent `ai`; done and later rows stay muted | [ChatLinkRow](../../apps/ios/Life/Items/ChatLinkRow.swift) |
| `home-done-or-still-on` | superseded by `no-inbox` | The third part is "Done, or still on?": what looks done, then every other step of his, quiet and private ones included, 3 rows and a pill, outside the badge | [life-thread](../../apps/server/src/host/life-thread/life-thread.ts) |
| `inline-chevron-rows` | superseded by `ask-row-marks` | Greeting "Hi"; ask rows regular weight, no underline, chevron inline after the title, no preview; a muted "Show N more" pill, left, under each part | [ChatLinkRow](../../apps/ios/Life/Items/ChatLinkRow.swift) |
| `ask-row-marks` | approved | Greeting "Hi"; an ask row leads with a bare mark of what it opens (draft's app, person, voice, matter icon), title in at most two lines, a ↗ glued to its last word | [ChatLinkRow](../../apps/ios/Life/Items/ChatLinkRow.swift) |
| `quiet-show-more` | approved | "Show N more" and "Show earlier" pills on the faint wash, close to the page | [TintPill](../../apps/ios/Life/DesignSystem/TintPill.swift) |
| `matter-page-levels` | approved | One level above a request: a matter's page says its name, one sentence, a drawing only when seeing beats reading, Needs you (its open requests, the first one open), Also open (pieces with their day on the left, which do not open) and one History row; everything he can do with it is in •••. A request of a matter names it as "Part of <matter> ↗" directly under its title, which opens it (`request-page-ends-with-draft`). | [Matter page](2026-12-25-matter-page-levels/index.html) |
| `request-page-ends-with-draft` | approved | A request's page names its matter as "Part of <matter> ↗" directly under the title; under the draft stand only its buttons and what came of them, nothing moves from Send until the page goes back, and the rating waits for the settled request's page | [CardFullScreenView](../../apps/ios/Life/Items/CardFullScreenView.swift) |
| `reply-names-its-page` | approved | Words he sends from a request's, matter's or person's page show in the thread as his bubble with a quote at its top: what it is, its title in at most two lines, one muted line of its state and ↗; its tap opens the page | [ReplyHeader](../../apps/ios/Life/Thread/ReplyHeader.swift) |
| `thread-requests-verb-row` | approved | Requests in the thread have a cream title, one muted line and a trailing verb pill (cream when solo open, quiet otherwise) that opens or expands and never sends; settled requests show a tick and what happened with no strikethrough | [Requests in the thread](2026-12-25-thread-requests-vs-inline/index.html) |
| `thread-request-cards` | approved | A request in the thread and what it opens to sit on one quiet card with room around it; its title is never repeated once open; settled ones stay a bare line | [ThreadRequestView](../../apps/ios/Life/Items/ThreadRequestView.swift) |
| `thread-catch-up-pill` | approved | What Life said since he last read and he can't see shows as `N new messages` with an arrow to where it starts, up or down, over the composer in the arrow down's place; it goes back to where he left off | [NewMessagesPill](../../apps/ios/Life/Messaging/NewMessagesPill.swift) |
| `people-links-in-answers` | approved | The first plain mention of someone he knows in an answer opens their page; a shared name, a guess or an organization stays plain | [link-people](../../apps/server/src/host/life-thread/link-people.ts) |
| `full-screen-matter-and-ask` | superseded by `matter-page-levels` | Full-screen Ask links directly into its full-screen Matter (`MatterFullScreenView`), folds in inline draft hand-edit/dictation, and Matter shows ending, who moves next (`"I'm handling it"` / `"Hand back"`), draft, wait & next look, coding progress, conversation, steps and cited evidence. | [Full-screen Matter & Ask](2026-12-04-matter-and-ask/index.html) |
| `chat-first-links` | approved | Right-aligned owner bubble, left-aligned plain Life Markdown, text-first bold underlined `ChatLinkRow` links with chevron preview (no inline ask cards), and always-draggable keyboard dismiss. | [ChatLinkRow](../../apps/ios/Life/Items/ChatLinkRow.swift) |
| `native-settings-screen` | superseded by `settings-from-the-read` | Native `SettingsScreen` (Connection, Diagnostics, Backup, Pair), opened from a row inside the Pendant since 4 Dec (no top-left button); no utility settings turns injected into chat. | [SettingsScreen](../../apps/ios/Life/Settings/SettingsScreen.swift) |
| `settings-from-the-read` | approved | Settings has its own glass button in the top bar; its root lists `read_settings`'s sections with their values, each page draws its rows by control kind (pills, stepper, switch, a value page), "Default: X" and Reset when changed, an "i" opening one half-height sheet, search, Instructions with History and Add in the top bar, and the phone's own pages; no setting's words in Swift. | [SettingsScreen](../../apps/ios/Life/Settings/SettingsScreen.swift) |
| `zoom-full-screen-asks` | superseded by `persistent-input-and-zoom-blur` | Asks, Matters, and Profiles open in full-screen `ZoomPageShell` with native `.navigationTransition(.zoom)` and backdrop blur; push notifications launch straight into `CardFullScreenView` with zero chat flash or keyboard autofocus. | [CardFullScreenView](../../apps/ios/Life/Items/CardFullScreenView.swift) |
| `onboarding-single-stage` | superseded by `phone-setup-day` | Launch splash hands off into one continuous cinematic onboarding stage with anchored safe-area bars and a bare drawn checkmark finale. | [OnboardingFlowView](../../apps/ios/Life/Onboarding/OnboardingFlowView.swift) |
| `phone-setup-day` | approved | The phone's setup is one day, a page for each moment, with the sun's way above; `SetupWalk` picks the pages from what is true, parts arrive and leave one after the other, and the day plays at the end with what is still off. | [OnboardingFlowView](../../apps/ios/Life/Onboarding/OnboardingFlowView.swift) |
| `inline-qr-pairing` | approved | Pair embeds a compact borderless inline QR viewfinder, the vector L mark in the sheet that says where the code is, and auto-shows the 5-minute QR code (label superseded by `pair-an-app-wording`). | [OnboardingPairStage](../../apps/ios/Life/Onboarding/OnboardingPairStage.swift) |
| `sage-brand-green` | approved | Global calm sage `--ok` (`#78b88a` dark / `#2c7a4b` light) synced across brand tokens, iOS, Mac, and email. | [Brand tokens](../../assets/brand/tokens.css) |
| `inline-setup-card` | superseded by `no-inbox` | Returning-user inline setup uses quiet Variant A with reusable `ZoomPageShell` preserved for full-focus pages. | [SettingsSetupCard](../../apps/ios/Life/Settings/Areas/General/SettingsSetupCard.swift) |
| `first-design-variants` | approved | Each area keeps its first design. Thread items and shared components retain a single design example. | [Selected phone scenes](2026-12-01-picked-scenes/README.md) |
| `thread-speaker-gap` | approved | More space between question and answer. | [Thread](2026-11-28-turn-by-turn-v3/index.html) |
| `thread-question-bubble` | approved | Threaded questions align right in a bubble. | [Thread](2026-11-28-turn-by-turn-v3/index.html) |
| `thread-keyboard` | approved | The scroll view owns its bars and the latest scroll intent wins. | [Thread](2026-11-28-turn-by-turn-v3/index.html) |
| `thread-reading-size` | approved | A 17-point reading size, 48-point H1, 32-point H2 and 24-point H3. | [Thread](2026-11-28-turn-by-turn-v3/index.html) |
| `dark-only` | superseded by `phone-appearance` | The earlier dark-only phone | [App v4][v4] |
| `phone-appearance` | approved | The phone applies Auto, Dark and Light. The design tokens support both themes. | [Appearance](2026-12-01-shared-components/index.html) |
| `decision-follow-up` | approved | 1A · The outcome of a decision stays on the item. | [Decision follow-up][into-chat] |
| `phone-turn` | superseded by `settings-from-the-read` | 2A · A local command adds an already answered turn without calling Life. | [Phone turns][into-chat] |
| `waiting-count` | superseded by `settings-from-the-read` | 3A · The round number opens the list locally. The broken connection mark opens connection. | [The count][into-chat] |
| `settings-turn` | superseded by `settings-from-the-read` | 4A · The settings command opens the live settings block with every default group. | [Settings][into-chat] |
| `tell-life-join` | superseded by `persistent-input-and-zoom-blur` | Join B · The open item arms a single block containing the item bar and field. | [Join B](2026-11-30-tell-life-about-this-v2.html#join-b) |
| `chat-window` | approved | Relevant messages have a bounded height, open at the bottom, and the arrow opens the real chat. | [Chat card](system/LifeUI/DraftView.js) |
| `send-cancellation` | approved | The app only offers undo when available and shows the confirmation for deletion. | [Send line](system/DesignSystem/SentLine.js) |
| `destination-words` | approved | A destination word names the maps app: a place offers a chip for each one the phone has, "Apple Maps", "Google Maps" or both (8 Dec 2026). | [Place tile](system/DesignSystem/PlaceBlock.js) |
| `permission-reason` | superseded by `no-inbox` | The permission row opens its own Why? in place. | [Permission list](2026-11-29-setup-permissions/index.html) |
| `semantic-answers` | approved | The brief's answer kinds match the actual block registry. | [Answer components](2026-11-23-chat-first/2026-11-25-answer-components.html) |
| `latest-suggestions` | approved | Follow-ups belong under the latest answer. Rotating suggestions in the empty field are superseded. The brief carries both parts. | [Thread](2026-11-28-turn-by-turn-v3/index.html) |
| `rotating-field` | approved, pending | App v4 still rotates empty-field suggestions on a timer. Remove that rotation when the prototype adopts the 30 Nov decision. | [App v4][v4] |
| `faces-stay` | approved | A `which_person` block draws its faces on every turn; only the latest takes a tap; earlier tiles fade but the picked one. | [PersonCards](../../apps/ios/Life/People/PersonCards.swift) |
| `brief-authority` | approved | The current brief governs new work; dated history records supersessions. | [Current brief](../../.claude/skills/life-ui-ux-design/SKILL.md) |

### 29 Nov 2026

- Words for Life add a turn, decisions update in place; the thread's three layout modes, components never knowing the
  mode ([The thread](#the-thread)). The [1 Dec decision](#1-dec-2026) replaced those layouts with one thread.
- App v4's Ask Life is rebuilt from turn by turn v3 (the title card, the caption, one answer that scrolls, the pager of
  earlier turns), and his seven picks on the decision page are in ([The thread](#the-thread)).

### 28 Nov 2026

- Ask Life's thread goes turn by turn on the existing thread, so he tries it on his real data at once: his question a
  pinned header with a soft edge under it, a turn at least a screen tall, a gentle snap to a turn's top, the question's
  size by length ([The thread](#the-thread)).
  **Superseded in scope:** superseded by [29 Nov, App v4 rebuilt from v3](#29-nov-2026).
- Onboarding, host, round 1 review ([host][onb-host]): the welcome, languages, "How far back", the phone step and the
  menu bar are kept. No "Life's pick" for the AI: each option says where his words go (Anthropic, or OpenRouter then
  DeepSeek). The OpenRouter route is DeepSeek Flash, latest, only at zero-data-retention providers, about $5–20 a
  month by use; SECURITY.md names it as the default route. Automate as much as possible: no key to make or copy by
  hand, no account or payment flow that leaves him lost; every failure path is drawn (why, in his words, and one fix),
  not only the tick. "iMessage", not "Messages"; Apple Mail is a source; ChatGPT and Claude are imports (read once),
  not sources. The build fetches each app's real icon and normalizes it.
- Composed, never bespoke ([mini projects][mini]): screens use only Life's fixed components filled with data; a missing
  part is proposed as one general component with its data shape; a screen that breaks when the example is swapped for
  a very different one is bespoke. Mini projects was redone this way, every scene on a photo cleanup and party invites.
- Turn by turn review ([turn by turn][tbt]): variation A is the base: its idle, typing, hold to talk, Life works, slow
  ask, failed read and the "Hey Life" notification replaced in place are kept as they are; B's answer flow for "Did
  Jade answer?" wins. Earlier turns: a full-screen pager with magnetic snapping, not every turn shown at once. The
  comparison page switches scenes and variations with no full reload; the next variations are per topic (motion, an
  answer's content) rather than whole apps. Chat replies get their own exploration: three variations of the one chat
  component.
- Top controls on the iPhone Duo all on the right, in every posture; on a regular iPhone the count left, the pendant
  right. The life-ui-ux-design skill holds the rules in force.
- Cards: one main button with the rest as small pills; the middle of a card drawn its own way per kind; shown: what
  happens if he doesn't answer, Life's plan steps, the sources read, next suggestions. One shape for every card or a
  shape per kind is explored in variations on App v4's data, unfolding on a tap.
- The edge glow is off by default in the app, on only by his setting; the designs keep it.
  **Superseded:** the halo is gone ([9 Dec, the halo is gone](#9-dec-2026)).
- App v4 plays turn by turn, with the judge's fixes from turn by turn v3 (all but stacking cards instead of swiping): a
  headline on every answer, faces first when two people share a name, a replaced draft kept faded with its reason
  above the new card, a smaller home header, a failed read that leads with what Life knows, then what it can still do,
  and "Pull down for earlier turns" at the top. A payment card shows the amount, the payee's IBAN as on the invoice,
  a main button opening the bank app he pays with, and "Paid?" with Mark as done when Life can't see the payment. On a regular iPhone, tapping the count lists every open ask, as
  the Duo's hand does.

- The turn by turn prototypes play the real flow ([real flow][realflow]): one quiet step line while Life works
  ([product][product-rules]); a question about a message an agent already drafted a reply to brings that card, Send one
  tap away; new answer blocks may be proposed, marked "new component" (once "new block"); Life never speaks aloud.

### 27 Nov 2026

- The pendant's page is built (lab pendant D, "yes build it anyway"): its dot opens the page, one status line and
  Pause as a switch that acts at once; when it lost the phone, only the fix ([product][product-rules]).
- Turn by turn chosen as the app's direction, after "Not now" earlier the same day; app v4 stays the approved design
  until he picks a drawn one ([hand-over][turns], [proposal][v5]).
  **Superseded in scope:** superseded within picked scopes by [29 Nov, v3 rebuild](#29-nov-2026) and [30 Nov picks](#30-nov-2026).
- "Hey Life": a notification replaced by the answer (Live Activity parked), not read aloud, no live listening, the
  pendant only ([hey Life page][heylife]).
- Every ask gets a reply: "Yes, always reply" ([product][product-rules]).
- Accessibility follows the design; clipped text is a bug ([v4 guidelines][guidelines]).
- He asked to compare rows with the lab's tiles; the verdict (rows) is a proposal ([design system][ds-tiles]).
  **Superseded in scope:** rows later picked on [29 Nov, seven picks](#29-nov-2026).

### 26 Nov 2026

- App v4 is the one approved design; the app is built to it, and done means ran live, compared with it
  ([v4 guidelines][guidelines]).
  **Superseded in scope:** v4-only scope superseded by [30 Nov picks](#30-nov-2026); live proof remains.
- His eleven design system answers, all as recommended: tokens plus `tint`, `glass`, `wash`; seven type sizes; four
  radii; the motion exceptions and a still ring; the colour exceptions; monotone emoji; "I" in Life's sentences only;
  words only on answers, confirms and chips; an instruction as its switch; the spec updated in one pass; dark only
  ([design system][ds]).
  **Superseded in scope:** dark only superseded by [30 Nov, light mode](#30-nov-2026).
  **Superseded in scope:** word list and suggested-ask motion superseded by [30 Nov, words and suggested questions](#30-nov-2026).
- "Start from his seat": every fact once, no numbers he doesn't need, the original prototype wins, no matter on an ask,
  the recommended answer on the right, a message looks like its app, voice read not drawn, a closing check's order,
  fresh eyes before he sees a card ([rulebook][rulebook-seat]).
  **Superseded in scope:** prototype exclusivity superseded by [30 Nov picks](#30-nov-2026).
- His answers on the prototype: "tonight" is coral like "today", organizations show their picture or initials in a full
  circle, Life's pick is blue everywhere, no hairlines, failure states picked in the lab, several items open at once
  ([rulebook][rulebook]).
- Confirmed: cream also marks a chosen value, the live microphone, Send and "Delete for both"; nothing traps him in a
  step ([rulebook][rulebook]).
- The lab: "the selections are fine; anything I didn't select, we go with your pick"; among them no matter on an ask,
  your move and payment as the original prototype, on it with an estimate, a late reply, the pendant's page, the
  generated overviews, Settings 1 C, 2 B, 3 A; context deep links later; answer components left open ([lab][lab]).
  **Superseded in scope:** fix sheet and answer-block question superseded by [30 Nov, Into the chat](#30-nov-2026) and [typed blocks](#30-nov-2026).
- The lab's sideways focused list removed: "the sideways list was an exploration"; asks are always a vertical list
  ([waiting list audit][waiting]).
- The opening screen: "Hi" and his first name, what is broken, at most 3 blocking asks, a pill for the rest
  ([product][product-rules]).
- Undo on a send while Life holds it, held asks, earlier drafts, deleted for both and stopped join the states grid
  (from app v4, adopted with answer 10) ([design system][ds]).
  **Superseded in scope:** send-specific distinction clarified by [30 Nov, send cancellation and deletion](#30-nov-2026).
- The edge's brand exception and the motion and colour exceptions written into brand.md, closing the spec's open point
  ([brand][brand-values]).
  **Superseded in scope:** always-on glow superseded by [28 Nov, edge glow off by default](#28-nov-2026).

### 25 Nov 2026

- Fix asks are written by Life's code from a fixed list of failures it can fix; the caretaker takes the rest
  ([spec][spec]).
- The prototypes live in the repo, the only source; every name in them made up ([prototypes][prototypes]).

### 24 Nov 2026

- The steps line while Life works: a verb and its object, one line, each step inking in over the last ([spec][spec]).
- A question's two answers are equal pills, the likelier inverted and on the right ([spec][spec]).
- Several items in an answer come as rows ([spec][spec]).
- Profiles open over the thread, one level deep ([spec][spec]).
  **Superseded in scope:** superseded by [30 Nov, Into the chat](#30-nov-2026).
- Settings: 9 proposals drawn, none decided then ([prototypes][prototypes]).

### 23 Nov 2026

- The design session that set the chat-first app; its decisions are recorded in Historical guidelines ([spec][spec], [log][log]).
- How to work: the main loop first in a clickable prototype; the old kit is not the design system, only its
  foundations; every proposal tried on a real matter ([log][log]).
- The edge, the field, the count and the pendant on every screen; no tab bar, no drawer ([log][log]).
  **Superseded in scope:** always-on glow superseded by [28 Nov, edge glow off by default](#28-nov-2026).
  **Superseded in scope:** "no tab bar" and "on every screen", scoped to the Life tab, superseded by [9 Dec, the Messaging tab](#9-dec-2026).
- Minimal is the brand; "Later" is the one word, a clock confused ([log][log]).
  **Superseded in scope:** exclusive word restriction superseded by [30 Nov, words on controls](#30-nov-2026).
- His bubble is a quiet tint, over the full cream bubble and bare text ([log][log]).
- The yardstick of a human assistant in iMessage, written into product.md ([log][log]).
- No "more details" button, no full view of everything, after he caught himself asking for one ([log][log]).
- One page shape for every ask, "who asks, in large" with the wide answer ([log][log]).
- Answers: the main one full width, the others as equal pills, never bare text ([log][log]).
- Drafts branded per app, at most 5 cited messages ([log][log]).
- The item states grid; items change state where they are ([log][log]).
- Suggested asks always on, following his latest action ([log][log]).
  **Superseded in scope:** superseded by [30 Nov, suggested questions](#30-nov-2026).
- Copies are one live item; several items unfolded at once ([log][log]).
- Unfolding's own motion; the thread follows in batches ([log][log]).
  **Superseded in scope:** batch following superseded by [29 Nov, App v4 rebuilt from v3](#29-nov-2026).
- No cards, choosing "space and scale" over a spine and over focus by dimming ([log][log]).
- Unhappy paths: outdated as one state, under way with a limit, offline queues everything ([log][log]).
- An outdated ask is faded, over struck through, a pointer, a ghost line and a hollow face ([log][log]).
- Failures that need him are fix asks; what he can't act on is a notice with an ask's header ([log][log], [spec][spec]).
- Undo is an attempt, never a promise ([log][log]).
- Notifications: the ask, at most two answers; answered there, his bubble with the bell ([log][log]).
  **Superseded in scope:** notification bubble superseded by [29 Nov, in-place decisions](#29-nov-2026).
- Arrivals in the app: no banner, a follow-up lands when he is free, a down pill if scrolled up ([log][log]).
- Answers to his questions: full Markdown, items, pictures, a picture or phrase full screen ([spec][spec]).
  **Superseded in scope:** Markdown tables and overlays superseded by [30 Nov, typed blocks and Into the chat](#30-nov-2026).
- Life's questions: each kind its control (design E); an answer can start real work ([spec][spec]).
- A soft cap on spending, asked once before passing it ([product][product]).
- The log folded into one current spec; the two "your turn" ways dropped ([log][log]).

Reversed or superseded on 23 Nov 2026 itself (all in the [log][log]):

- A collapsed matter and each waiting row on a subtle solid card: reversed on 23 Nov: no cards, rows are bare.
- Tapping a preview, row or person opened a page with a zoom: reversed on 23 Nov: no other screen, the zoom went.
- Action buttons only on the latest item of the thread: reversed on 23 Nov: buttons live on unfolded items.
- A matter's page laid out by its state, with Done, Reopen and "1 more after this": reversed on 23 Nov: no page of its
  own, no Reopen on settled items; its rule "show only what is needed, everything reachable by asking" stays.
- What a page adds to the thread ("Asked on <page>"): reversed on 23 Nov with pages.
- The action bar with a quiet Later and the other answers as one quiet line of text: reversed on 23 Nov: equal pills.
- A choice's options as rows: reversed on 23 Nov: option cards.
- A done row leaving the list, Later taking the row out with "tomorrow morning · Undo": reversed on 23 Nov: items never
  move or vanish, Later is a state on the row.
- Suggested follow-ups only while an ask is latest: reversed on 23 Nov: always on.
  **Superseded in scope:** later superseded by [30 Nov, suggested questions](#30-nov-2026).
- The quiet send as a soft cream disc: reversed on 23 Nov: an outlined circle, inking in last.
  **Superseded in scope:** suggested-send treatment superseded by [30 Nov, suggested questions](#30-nov-2026).
- The thread stopping with the new block's top in view: reversed on 23 Nov: it follows in batches.
  **Superseded in scope:** batch following superseded by [29 Nov, App v4 rebuilt from v3](#29-nov-2026).
- An ask opened from a list appearing again at the bottom, its row dimmed: reversed on 23 Nov: it unfolds in place.
- A switch to compare with a full screen per ask: reversed on 23 Nov: no full screen to answer an ask.
- Opening as "your turn, then the item" with a debug flag for folding, opening in place parked: reversed on 23 Nov:
  opening in place came back as the default, the two ways were dropped.
- One item open at a time, folded by typing or speaking: reversed on 23 Nov: several at once, left open.
- His answer from a notification followed by Life's outcome line ("Sent to Idris"): reversed on 23 Nov: the states
  grid says how it ended once.
  **Superseded in scope:** later superseded by [29 Nov, away-answer outcome](#29-nov-2026).
- Three ways compared for how an answered ask says it ended: settled on 23 Nov by the states grid.
- One system message for offline, in a family of system messages: reversed on 23 Nov: fix asks and notices.
- What he can do nothing about as one quiet line: reversed on 23 Nov: a notice with an ask's header.
- The edge's first state named "waiting on you": reversed on 23 Nov: "idle", with a fixed faint halo under the lights.
- Naming voices left for later: settled on 18 Dec 2026, a list then one at a time (`voice-naming-list-walk`).

Reversed later:

- A send has no Undo, and no hold before sending: reversed on 26 Nov: app v4 holds a send briefly and offers Undo
  meanwhile ([design system][ds]).
  **Superseded in scope:** later clarified by [30 Nov, send cancellation and deletion](#30-nov-2026).
- The edge waits for its brand exception before it is built: closed on 26 Nov: written into brand.md, built in v4.
- The lab's sideways focused list (pick A): reversed on 26 Nov: "an exploration" ([waiting list audit][waiting]).
- Settings undecided (24 Nov): partly settled on 26 Nov by the lab's 1 C, 2 B, 3 A ([lab][lab]).

### Before 23 Nov 2026

- The rules his design rests on predate the chat-first app and live in [`brand.md`][brand] and [`product.md`][product]:
  the app's look as Life's brand (18 Nov), no capitals, no borders, nothing jumps and removing load first (19 Nov), a
  vivid green for success (20 Nov), the draft's dashed outline (21 Nov), pure black with few cards and "make the
  technology disappear" (22 Nov).

[product]: ../product.md
[product-rules]: ../product/rules.md#the-rules
[brand]: ../brand.md
[brand-values]: ../brand.md#the-values
[brand-wording]: ../brand.md#wording
[brand-motion]: ../brand.md#motion
[rulebook]: 2026-11-23-chat-first/2026-11-26-original-components.md
[rulebook-seat]: 2026-11-23-chat-first/2026-11-26-original-components.md#start-from-his-seat-his-word-26-nov
[ds]: 2026-11-23-chat-first/2026-11-25-app-v4-design-system.md
[ds-rows]: 2026-11-23-chat-first/2026-11-25-app-v4-design-system.md#ask-rows-titles-and-the-leading-mark-proposal-26-nov-2026
[ds-voices]: 2026-11-23-chat-first/2026-11-25-app-v4-design-system.md#voices-to-name-proposal-26-nov-2026
[ds-tiles]: 2026-11-23-chat-first/2026-11-25-app-v4-design-system.md#a-list-of-matters-rows-or-tiles-proposal-27-nov-2026
[v4]: 2026-11-23-chat-first/2026-11-25-app-v4.html
[onb-host]: 2026-11-28-onboarding/index.html
[onb-phone]: 2026-11-28-onboarding/phone.html
[settings]: 2026-11-23-chat-first/2026-11-25-settings-board.html
[v5]: 2026-11-23-chat-first/2026-11-27-v5-turns-proposal.md
[heylife]: 2026-11-23-chat-first/2026-11-27-hey-life-turns.html
[turns]: https://github.com/eric-edouard/life/blob/ea855cf85add842c68dd7b85737e858619877d18/docs/handoff/2026-11-27-turn-by-turn.md
[realflow]: 2026-11-28-turn-by-turn-v3/2026-11-28-real-flow.md
[tbt]: https://github.com/eric-edouard/life/blob/040db13018a0272148422c3a6de4d35aea305fa7/docs/design/2026-11-27-turn-by-turn-v2/index.html
[mini]: 2026-11-28-mini-projects/index.html
[spec]: https://github.com/eric-edouard/life/blob/a0f45c4002d9c9cce3f381e546960d7e54bbaf2e/docs/design/2026-11-23-chat-first/2026-11-23-current-spec.md
[log]: https://github.com/eric-edouard/life/blob/a0f45c4002d9c9cce3f381e546960d7e54bbaf2e/docs/design/2026-11-23-chat-first/2026-11-23-design-decisions.md
[inventory]: https://github.com/eric-edouard/life/blob/a0f45c4002d9c9cce3f381e546960d7e54bbaf2e/docs/design/2026-11-23-chat-first/2026-11-23-component-inventory.md
[guidelines]: https://github.com/eric-edouard/life/blob/10979cf229a0d8b4495b9b32911e8c93290fa529/docs/design/2026-11-23-chat-first/2026-11-27-v4-guidelines.md
[prototypes]: https://github.com/eric-edouard/life/blob/a32accdc6254fb133285ff86081f825b3f3abea7/docs/design/2026-11-23-chat-first/2026-11-25-prototypes.md
[answers]: https://github.com/eric-edouard/life/blob/10979cf229a0d8b4495b9b32911e8c93290fa529/docs/design/2026-11-23-chat-first/2026-11-23-answer-components.md
[lab]: 2026-11-23-chat-first/2026-11-26-lab-decisions.md
[audit]: https://github.com/eric-edouard/life/blob/10979cf229a0d8b4495b9b32911e8c93290fa529/docs/design/2026-11-23-chat-first/2026-11-26-prototype-audit.md
[waiting]: https://github.com/eric-edouard/life/blob/10979cf229a0d8b4495b9b32911e8c93290fa529/docs/design/2026-11-23-chat-first/2026-11-26-waiting-list-audit.md
[fresh-eyes]: https://github.com/eric-edouard/life/blob/10979cf229a0d8b4495b9b32911e8c93290fa529/docs/design/2026-11-23-chat-first/2026-11-26-fresh-eyes-review.md
[parity]: https://github.com/eric-edouard/life/blob/10979cf229a0d8b4495b9b32911e8c93290fa529/docs/design/2026-11-23-chat-first/2026-11-26-parity-review.md
[catalog]: https://github.com/eric-edouard/life/blob/10979cf229a0d8b4495b9b32911e8c93290fa529/docs/design/2026-11-23-chat-first/2026-11-26-catalog-review.md
[assembly]: https://github.com/eric-edouard/life/blob/10979cf229a0d8b4495b9b32911e8c93290fa529/docs/design/2026-11-23-chat-first/2026-11-26-assembly-review.md
[final]: https://github.com/eric-edouard/life/blob/10979cf229a0d8b4495b9b32911e8c93290fa529/docs/design/2026-11-23-chat-first/2026-11-26-final-review.md
[integrate-2]: https://github.com/eric-edouard/life/blob/10979cf229a0d8b4495b9b32911e8c93290fa529/docs/design/2026-11-23-chat-first/2026-11-26-integrate-2-review.md
[layout]: https://github.com/eric-edouard/life/blob/10979cf229a0d8b4495b9b32911e8c93290fa529/docs/design/2026-11-23-chat-first/2026-11-26-layout-review.md
[nav]: https://github.com/eric-edouard/life/blob/10979cf229a0d8b4495b9b32911e8c93290fa529/docs/design/2026-11-23-chat-first/2026-11-26-nav-review.md
[into-chat]: 2026-11-29-into-the-chat/index.html

### 9 Dec 2026

- **Rows say what they open:** an ask's row starts with a small bare mark of what a tap opens, no tile behind it: the app a draft goes through (WhatsApp, Gmail), a person to confirm, a wave for voices, else its matter's icon; its title takes at most two lines, a ↗ glued to its last word instead of the chevron, never alone on a line ("small icon on the left, no background… the arrow that goes to the upper right corner"; "retry without the ellipsis… we don't have a single alone", owner, 9 Dec 2026). A title leads with what matters and fills the line with its context ("Reply to Lena about XXX"). Supersedes `plain-bullets`; settled and later rows keep their tick and clock. <!-- picks: ask-row-marks -->
- **Quiet "Show more":** the "Show N more" and "Show earlier" pills sit on the faint wash, close to the page ("the background should be a bit more subtle", owner, 9 Dec 2026). <!-- picks: quiet-show-more -->

### 23 Dec 2026

- **The phone's setup is one day:** after pairing, from the night to the evening, each page switches one moment on, then the day plays back with what is still off (the owner's "Yes, to all, let's go", 23 Dec 2026; [design](2026-12-23-phone-onboarding/README.md)). "We have sequential, staggered appearing transitions, same for disappearing, and felt really super smooth": every page keeps that motion. <!-- picks: phone-setup-day -->

### 25 Dec 2026

- **The chat's header is the page's:** Back, who and the apps' marks stand over the chat's own scroll in the composer's glass (`Glass.bar`), and slide away with the page; the name never waits to be measured ("I want it to be fixed inside", owner, 25 Dec 2026). The Duo's rail keeps the system's Back. <!-- picks: chat-header-in-page -->
- **Sent words rest under the session pill:** as far below it as it stands below the screen's top on the Duo (owner, 25 Dec 2026). Copy, Reply and Share are drawn at 15 pt, a little smaller. <!-- picks: sent-under-pill -->
- **The matter page is one level above a request:** at a glance where the whole thing stands, then only what needs him, then the pieces still open, each with its day large on the left. Its plan notes, status words, project, agent progress, steps and sources leave the page for one History row; who moves next, instructions, hiding, done and drop are in •••. Only a request opens; a piece says what it is and stops. Every request of a matter ends with one quiet row to it ("yes to both", owner, 25 Dec 2026; [design](2026-12-25-matter-page-levels/index.html)). <!-- picks: matter-page-levels -->
- **Requests in the thread use the verb row:** indigo opens something (inline links in prose, numbered steps, matter links and write receipts), a pill asks for something. Requests in the thread have a cream (`fg`) title, one muted line and a trailing verb pill (`Start`, `Choose`, `Review`, `Answer`, `Check`) — cream when it is the turn's only open request, quiet otherwise — that opens or expands the request and never sends. Answering one opens the next; extra non-outgoing options on a draft sit quietly beside Later (more than two in •••) instead of demoting the draft back to a link; settled requests show a tick and what happened with no strikethrough ("all great, let's go with all of the recommendations", owner, 25 Dec 2026; [design](2026-12-25-thread-requests-vs-inline/index.html)). <!-- picks: thread-requests-verb-row -->

### 27 Dec 2026

- **A request in the thread is a card:** its row, and what it opens to, sit on one quiet card with room around it, so it is clear what can be opened ("these collapsible accordions should have a card background so that it's clear as to what they are"; "it needs to breathe more", owner, 27 Dec 2026). The title is never repeated once open. A settled request stays a bare line. The rest of the 25 Dec verb row stands. <!-- picks: thread-request-cards -->
- **Catch up from the bottom:** the thread still opens at its newest words. When Life said something above the screen since he last read, `2 new messages` with an arrow up takes the place of the arrow down, over the composer, and goes back to where he left off ("a catch-up pill above composer that brings us back to the last read message", owner, 27 Dec 2026; [scroll grid #26](thread-scroll-acceptance.md)). What comes in below while he reads far up says so too, `1 new message` with an arrow down, as in chats (owner, 31 Dec 2026). <!-- picks: thread-catch-up-pill -->
- **People in Life's answers are links:** the first time an answer names someone he knows, their name opens their page (owner, 27 Dec 2026). A shared name, a guess or an organization stays plain. <!-- picks: people-links-in-answers -->
- **Search is the third tab:** one place finds anything in his life but his chats, which keep Messaging's own search. It takes the place of the round search button at the bottom right ("a very weird position"). The field, the tabs and the blur under them stand at the same place on all three tabs, and only a tap changes tab: the sideways swipe is gone. What is found stands by kind, three rows each, "All N" beside a kind that holds more and a chip per kind (owner, 27 Dec 2026, of three structures: "Let's go with C"). Fast answers show first and later ones only add; "Nothing found" is said once every read has answered. <!-- picks: search-third-tab -->

### 29 Dec 2026

- **A request's page ends with its draft:** the matter it belongs to is "Part of <matter> ↗" directly under the title, no longer the last row ("Part of …" directly under the title, owner, 28–29 Dec 2026). Under the draft stand only its buttons and what came of them ("at the bottom, we should only have the draft buttons and nice send confirmation"); nothing on the page moves from Send until it goes back, and the rating waits for the settled request's page. <!-- picks: request-page-ends-with-draft -->
- **A reply names its page:** of four drawings of a reply sent from a request or a matter, the quote inside his bubble ("For the designs I prefer A", owner, 29 Dec 2026). It replaces "About <title>:" before his words, opens the page, and stands at its final height from the tap on. The composer does not change. <!-- picks: reply-names-its-page -->

### 31 Dec 2026

- **A dictation for Life, from anywhere:** dictating in Life's chat and going to read something else stopped the recording with an error. It goes on, and away from that chat a bar over the page's foot shows the time, his last words, Stop and Send, and moves nothing. Chosen over a pill at the top and over the microphone alone, knowing it covers the newest messages of a chat (`docs/design/2027-01-01-dictation-everywhere/visual.html`, "Bottom bar", owner, 1 Jan 2027). <!-- picks: dictation-bar -->
- **One glass for everything that floats:** the unread pill had been given a denser glass of its own the day before and read as a black pill. Every pill, menu and round button over a page now wears the composer's glass, words on it or not ("we should have a single kind of style for all of the pills that are overlaying the UI", "it should be using the same shade as the composer", "maybe even gated", owner, 31 Dec 2026). Extends `soft-glass-composer`. <!-- picks: one-floating-glass -->
