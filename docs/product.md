# What Life shows, and when

Explanation: the rules for anything a person sees from Life — the iPhone app, a future Mac app, notifications, mail
— and why. Read it before designing or changing any of them. How it looks is [`brand.md`](brand.md); this page is
what appears, when, and what Life does without asking. "The person" is whoever uses Life (today, the owner).

## The principle

Do everything that can be done without the person. Show only what needs them, or what they asked for.

It comes from the owner's directions of 22 Nov 2026 ("Life takes care of shit for you in the background… anything that
really, really we cannot do and actually needs you, then we spoon-feed it to you"; "make the technology disappear")
and of 23 Nov 2026 ("Never show anything useless to the user. Only show what actually needs them, or what they asked
for"). The bar is a 70-year-old who doesn't know how to use an iPhone.

The yardstick for the app's design (his word of 23 Nov 2026): a good human assistant gets almost everything done with
him in an iMessage or WhatsApp thread. What they can do there, Life can do in its own thread, and better, since it owns
the screen (cards with answers, a draft shown as it will go, a map link, an ask that closes itself). A screen, view or
control that such an assistant would never need is a sign the design serves the builder, not the person.

## Why this is hard

A menu is an app saying "I don't know what you want, so here is everything." Apps, Apple's included, can't judge
what matters to someone at a given moment, so every feature must be reachable by navigation, and that is where depth,
settings screens and features found only by exploring come from. Life can judge: it reads the person's life and has
an agent in it. So it can replace navigation with judgment. Judgment can be wrong, and the rules below are what make
that safe.

## The rules

1. The two wrongs are not equal. Showing something useless costs seconds, and over time teaches the person to
   ignore Life. Hiding something that mattered loses a deadline, money or someone waiting, and trust goes at once. Show
   it when missing it costs something that can't be undone; otherwise Life handles it or stays silent.
2. Silence must be trustworthy. Silence means "all handled" only if Life reliably says when something is broken.
   So what is wrong and needs the person comes before anything else (the Mac unreachable, the pendant not recording, a
   login expired, the budget about to be passed), and Life shows it is present without reporting ("Life is working on it"). What Life can fix itself it fixes, unseen. What is degraded but works
   shows nothing.
3. Acting without asking is a ladder. Which rung an act takes depends on whether it can be undone and whether it
   is in the person's name or spends their money:

   | Rung | Examples |
   |---|---|
   | Do it, leave no trace | reading, sorting, settling what is obvious (a dated step past its day) |
   | Do it; found when asked | a to-do ticked, a fact corrected, an agent started on a matter |
   | Do it, say so once | an appointment agreed in a chat, added to the calendar, removable |
   | Ask first, with the exact thing | anything sent in their name, anything that spends money, anything irreversible |

   The top rung is an invariant ([`AGENTS.md`](../AGENTS.md): sends only on a card's draft, on the person's answer).
4. Hidden is never unreachable. What is not shown is there when asked: "what did Life do today?", "show me my
   settings". The conversation is the way to anything; the screen holds only what needs the person.
5. When matters as much as whether. A card in the middle of a conversation with someone is useless then, even if
   it matters. Notification levels and deadlines decide part of this; where the person is and what they are doing
   should decide more.
6. Ask well, so as to ask less. One decision per card: what, why, and what each answer does. The likely answer
   ready to tap. Never ask what Life can read, never ask twice what was answered, and never remind someone of what they
   already know. Code holds the card's part of this (`DECISION_SELF_CHECK`, `memory/owner-requests/request-submission.ts`).
   But an open step of the person's stays asked until it ended or their word, never hidden by its age, date, sender
   or a stopped agent (his rule of 27 Nov 2026; `open-steps-asked.test.ts` walks every path). Only their own words
   ("don't ask me about code work"), or its being someone else's or their own work done elsewhere, move it to its
   matter's page alone; never a promise to a person, a due day or money without their words. A bill owed for
   something delivered, with no due day, blocks a week on, until they say it is paid (his words of 28 Nov 2026).
7. A few things stay on screen. Where the stakes are immediate, a button beats a conversation: what is waiting on the
   person, the pendant (its dot opens its page, with Pause as a switch that acts at once; his ruling of 27 Nov 2026) and
   what is broken. These few are the only fixed points; everything else Life brings up. The phone opens on them (his yes
   of 26 Nov 2026): on a first launch, or back after 5 minutes away (relaunch included; his yes of 6 Dec 2026), a clean
   screen greets him, then Life's parts in order (what waits on him now, its questions, then "Done, or still on?": what Life has evidence is done first, then every
   other step of his, quiet and private matters included, each with Done, Not now and Drop and, when newer than the step, when it was last mentioned and where, linked ("Last mentioned 12 Oct, in your chat with Mia."); his picks of 5 and 6 Dec
   2026: the app is his inbox, his to clean), each Life's sentence, at most 3 rows and a muted "Show N more" pill on the left that unfolds the rest in
   place; the greeting is "Hi"; an empty part is left out; the count stays the open "now" total. Show earlier brings
   back a day at a time. Back sooner, the sitting continues (after a force close, scrolled to the latest). Unsent
   words stay in the field while the app stays running.
8. Life's insides never show; what it did always can. No agents, roles, models or prompts on screen (agent health
   lives only in Settings' diagnostics); while Life works, one quiet step line that changes with each read ("Reading
   your chats") (his decision of 28 Nov 2026). What was done is always findable, and undoable where it can be.
9. An empty screen is a valid screen. Never fill it to look busy, and never say all is well. A UI idea that serves a
   builder's view instead of the person's (a "more details" button, a full view of everything, a toggle just in case)
   is said to be one before it is built (his ask of 23 Nov 2026).
10. Every ask gets a reply (his "Yes, always reply" of 27 Nov 2026). A spoken "hey Life" shows in the thread as heard at
   once, then ends in the answer, a card, or a plain line saying what Life couldn't do and why; never silence.
   Until the answer, one line under his words says where it stands, never "Thinking…" before something thinks:
   "Sending…", "Life has it", "Waiting for your last ask", then "Thinking…" and
   each step (4 Dec 2026).
   Only the latest answer's question buttons can be tapped: once he has said more, an earlier answer's questions are
   stale and are not drawn (his ask of 5 Dec 2026). When the keyboard opens while he reads the end, the chat and a page ride
   up with it so their end stays above it; scrolled back to earlier lines, nothing moves (his ask of 6 Dec 2026).

## The phone

The dated picks behind each line are in [`design/philosophy.md`](design/philosophy.md).

- The thread is chat-first. Asks and matters in it are text links (`ChatLinkRow`), never cards. A tapped ask, matter
  or person opens full screen over the thread with a blurred backdrop, zoomed from the centre, swiped sideways to close,
  the thread's scroll kept.
- A tapped card push opens its Ask at once: no flash of the chat, no keyboard.
- He tunes Life's pacing by asking Ask Life (his preferences): how many days ahead a step he owes asks him, how near
  a deadline a push breaks through, how long an agent waits on his own promise, the reminder on Life's appointments,
  how many to-do items are added a day, and how important a matter must be to interrupt. Ask Life says the new value
  and its default; "put it back" restores it. Safety never changes this way.
- One field sits at the bottom everywhere but the Pendant and Settings. It is one line (+, words, keys); once he is in
  it or it holds words, the words take their own full-width row above +, microphone and Send. While Life answers, an
  empty field shows Stop; with words, Send steers the answer under way.
- Photos and files go with an ask from the field's + (Camera, Current screen, Photos, Files); Current screen attaches
  a picture of the screen he is on, for feedback without a screenshot (his ask of 6 Dec 2026). Send waits until all are up, and his sent
  ask shows them. A matter's conversation takes words only.
- A draft's Edit opens it in that same field, holding the matter while open and handing it back if cancelled unchanged.
- An ask's answers sit right under its draft or card. Only the tapped button shows progress ("Sending…",
  "Confirming…", then a calm "✓ Sent" or "✓ Done"), the others fade, and the screen goes back on its own after a
  second; the row then stays settled in place. A failure shows Life's reason, never goes away on its own, and a send
  that may have gone can't be sent again.
  Every button that waits on Life shows it at once: its own spinner, the others faded and off, then its result or
  its failure in words, never a silent tap (his ask of 6 Dec 2026). Naming a voice moves to the next one as soon as
  Life took it, or as soon as it is kept for when Life is back.
- A matter shows who moves next ("I'm handling it" / "Let Life handle it") and closes or drops whole by his word; an ask's
  Mark step done ends its step and closes the matter only when no open step remains. A step he ended keeps its page: a Done or Dropped block with when, then what it
  was and the words that raised it (his ask of 7 Dec 2026), and Undo while Life offers one.
- A matter closes the moment its last to-do, promise, wait or to-do item ends on a record; a matter Life only suspects
  is over asks him first (his answers of 10 Dec 2026).
- An answered card keeps the page it was asked on: its words, context and draft as he saw them, his pick ticked
  ("Sent" once Life saw it go) with the other answers off, and Undo only while its chat still allows it; no Edit,
  since no network lets Life change a sent message (his ask of 7 Dec 2026).
- A card about who someone is (a person, a name, a voice) has Skip in Later's place: Skip goes to the next card and
  this one waits until he says; its field asks "Who is this person?" (his ask of 7 Dec 2026).
- A card's buttons are its options. One that needs a person, a name or a note asks for it on tap; one this build
  doesn't know opens "Tell the agent…". A multi-select card's options are rows he ticks (the recommended one comes
  ticked), sent together by one full-width Done; its Drop and Later stay single taps (8 Dec 2026). Its context is one link that opens a sheet (a `life:` link inside it opens
  there, with Back; a web link opens in Safari's view). Its needs are rows; a link shows its full host and opens only on
  his tap. A QR is the card's hero with its text, a transfer's bank adds its app's card, its amount has a copy
  button, and every `text` need carries a copy button by default (`copy: false` only to hide it; 9 Dec 2026). These cards are clear Liquid Glass; a copy button is a round glass button whose tap shows "Copied" just above
  it (his ask of 6 Dec 2026). Life's "seen it done" is one line above the answers. While Life is looking, one busy answer stands in their
  place.
- A phrase shown to someone fills the screen while the field and the top controls fade.
- Once paired, the phone has two tabs, Life and Messaging (no tab bar during onboarding). On an iPhone they are two
  small glass icons under the field, the chosen one in a pill, Messaging's with its unread count; they hide while he
  types and on a chat page. On a wide screen (the Duo unfolded, an iPad) and on the Duo's side rail they are the system's side tabs. It opens on Life after a
  cold launch or 5 minutes or more away, else on the tab he left; a link or push opens on its own tab. A `chat:` link
  (in an answer or a card's context) opens that chat in Messaging; a `msg:` link still opens the message as evidence.
- Messaging lists his chats from every network Life reads on his Mac: a network filter, pinned chats first, then the
  rest, and "Archived (N)" last; search finds chats and messages (newest first). Settings → Messaging's "Show chats
  by" shows one row per chat or one per person, and per network its draft notifications (On, Quiet, Off) and, where
  the network carries them, "Send read receipts" and "Show when you're typing" (both off until he turns them on). Pin, Mute, Archive, Read, Unread, Hide in Life and Show in Life again are marks
  in Life only, from swipes and menus; opening a chat at its newest marks it read (and sends a read receipt only where
  he switched them on). A chat page shows every kind of message, reactions, "Edited" versions and others' typing,
  with Copy and "Open in <app>"; its head opens the chat's info sheet (faces, name and network, the network's trouble,
  and under "Only in Life" its draft notifications for this chat and, on a 1:1, for that person (Default, On, Quiet,
  Off), then Pin, Mute, Archive, Unread and "Show hidden messages"). The Messaging tab's badge counts his
  chats with unread, read while Life is in front too; while Messaging is in front one held poll keeps the list and the
  open chat live. Messaging sends the exact draft shown on his Send; replies, reactions and edits use the same card flow.
- A chat page has its composer and a failed send stays as "Not sent" with Try again. Long press lifts a message with
  its reaction bar; swipe replies, and the menu offers Forward and Translate. Voice notes light their words as they play.
- Above the composer, “Pair again to send from Messaging” appears when this phone is not paired to send, with Pair again opening pairing in Settings.
- Above the composer, “<who> wrote since this draft. Life is redrafting…” appears when a new message stops an agent’s draft while Life prepares its replacement.
- “Better wording” appears in the composer’s translation row when translation is on and ready; it asks his provider to improve the translated bubbles in his writing style, and is unavailable while Life is out of reach.
- “Unsend for everyone” appears in his own message’s long-press menu while its network supports it and its allowed time remains; tapping it asks for confirmation before removing the message for everyone in that chat.
- A draft into a chat (an agent's chat-draft card, or a quick suggestion Life made when someone wrote) notifies as
  "Draft for Mai is ready", every bubble whole in its body and its expanded view, never a chat strip or picture. Its
  actions are Send, Edit… (opens the chat) and, on an agent's card, Later. Send reads the draft again first and sends
  nothing if it changed ("That draft changed. Open the chat"); a quick suggestion goes as his own message, never
  queued, and "Mai wrote since" stops it as Life words it. A tap reads the draft under a loading skeleton (never the
  last screen, no keyboard), then opens its chat page (a suggestion's bubbles in the composer); a card with no chat
  draft opens the card. A draft already answered says "That draft was already handled" atop its chat page, or
  Messaging's list when the read names no chat. Out of reach, the skeleton shows the out-of-reach notice and reads
  again once Life answers; a read that fails, or 15 s with no answer, ends on Messaging's list with "Couldn't open
  that draft: <reason>". Messages themselves never notify: the real apps do.
- Out of reach, every Messaging screen shows the same inline notice as the thread at the top of its content
  (its title, then "Since 5:00 PM. Nothing is sent until your computer answers", or "until you're online"), never a toast, and its marks are off: rows
  don't swipe and every menu entry, Mute's included, is greyed, while the chats he holds stay at full contrast to read
  and open; a network signed out on his Mac keeps its Life-only marks.
- When his Mac stops answering the phone's syncs for 2 minutes while the phone has a network, one notification says
  so ("Your computer isn't answering"), and its next answer replaces it with "Your computer is back" (his ask of 8 Dec 2026). The
  phone watches because a Mac that is down can't speak; it judges only when it runs, so without the Pendant waking it,
  he may hear late (`MacReach`).

## Money

Life's paid services run under one monthly amount the person sets. It is a soft cap (the owner's choice of 23 Nov
2026): Life projects the month from its spending (`read_model_spending`) and, before passing the amount, asks once whether to
raise it or slow down. Past it, Life first slows what can wait (handing matters out, backfills, background models) and
never stops recording or answering. A prepaid balance about to run out is asked the same way. Whether fixed
subscriptions count toward the amount is open. Not built yet: [the chat-first plan](https://github.com/eric-edouard/life/blob/ea855cf85add842c68dd7b85737e858619877d18/docs/plans/2026-11-23-chat-first-app.md).

Next: [`brand.md`](brand.md) for how it looks.

### Editing Settings on the phone

Structured settings open as fields, lists or named values. Save writes the whole value once; Life validates it before keeping it. Mail alerts take the sender and recipient together. Unknown voice settings show Unavailable until the voice server answers. Completed setup steps can be opened again on the computer.

A completed Ask Life reply rereads settings even when it is a replay. Forget disconnects the chosen connection without deleting recordings. Replacing an unreachable pendant asks again before the phone forgets it.

Before a rule closes matching open matters, the phone asks for destructive confirmation. This includes Do nothing defaults and restored rules. Removing items or named values from structured settings asks before Save.

Turning Agent service, Backup or Connector off pauses the service and keeps its configuration. Turning it back on restores the same settings and connector origin. Open at login follows the next successful status read without restarting the app.
