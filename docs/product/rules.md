# Product: Principles and rules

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

   | Rung                            | Examples                                                                       |
   | ------------------------------- | ------------------------------------------------------------------------------ |
   | Do it, leave no trace           | reading, sorting, settling what is obvious (a dated step past its day)         |
   | Do it; found when asked         | a to-do ticked, a fact corrected, an agent started on a matter                 |
   | Do it, say so once              | an appointment agreed in a chat, added to the calendar, removable              |
   | Ask first, with the exact thing | anything sent in their name, anything that spends money, anything irreversible |

   The top rung is an invariant ([`AGENTS.md`](../../AGENTS.md): sends only on a card's draft, on the person's answer).
4. Hidden is never unreachable. What is not shown is there when asked: "what did Life do today?", "show me my
   settings". The conversation is the way to anything; the screen holds only what needs the person.
5. When matters as much as whether. A card in the middle of a conversation with someone is useless then, even if
   it matters. Notification levels and deadlines decide part of this; where the person is and what they are doing
   should decide more.
6. Ask well, so as to ask less. One decision per card: what, why, and what each answer does. The likely answer
   ready to tap. Never ask what Life can read, never ask twice what was answered, and never remind someone of what they
   already know. Code holds the card's part of this (`OWNER_REQUEST_SELF_CHECK`, `memory/owner-requests/request-submission.ts`).
   But an open step of the person's on a matter stays asked until it ended or their word, never hidden by its age, date, sender
   or a stopped agent (his rule of 27 Nov 2026; `open-steps-asked.test.ts` walks every path). Only their own words
   ("don't ask me about code work"), or its being someone else's or their own work done elsewhere, move it to its
   matter's page alone; never a promise to a person, a due day or money without their words. A bill owed for
   something delivered, with no due day, blocks a week on, until they say it is paid (his words of 28 Nov 2026).
   A lone to-do or promise no matter holds is only noticed: no card, no badge, there when they ask what else is open
   (his ruling of 22 Dec 2026, "by default life should be a bit more silent").
7. A few things stay on screen. Where the stakes are immediate, a button beats a conversation: what is waiting on the
   person, the pendant (its dot opens its page, with Pause as a switch that acts at once; his ruling of 27 Nov 2026) and
   what is broken. While it catches up on a long backlog (a first sync of a used pendant can take hours), its page
   shows what is left, a bar and a rough time to go. Where the pendant's light decides his next step (pairing, and a
   problem like not connected or busy elsewhere) one line says what it shows, per model; never on a healthy
   pendant. "What its light means", always a row on the Pendant page, opens the light guide. An Omi on old firmware is updated
   by the phone itself, never by sending him to Omi's app: at first setup "Update your Omi" comes before any sync
   (saying what an old one's earlier recordings lose), later one quiet row on its page; it needs 30 % battery or the
   charger, shows its progress, counts only once the Omi restarts on the new version, and tries again only on his tap.
   The Pendant page shows “Syncing to this phone” while live Omi audio arrives. The indicator expires after 15 seconds without new frames or when the stream stops. Battery reports alone cannot keep it active.
   The Pendant page identifies CV1 versions 3.0.20 and 3.0.21 that can sync but skip wireless updates.
   Pairing checks the version on the current link. When an
   update applies, pairing waits for verification. A person can cancel before transfer or after a failure.
   Earlier audio syncs in the background. The person can finish setup without waiting for it.
   What he keeps of what the pendant hears is his choice, on Settings › Pendant › Recording privacy and in setup once Life knows
   his voice: everyone's voices or only his conversations, audio and words or words only. An example conversation shows what each
   choice leaves. Keeping less takes a second tap; keeping more is saved at once. Never chosen, everything is kept. A conversation
   without him waits on New voices for 24 hours, with a clip, Keep and Delete now. A recording kept as words says “Audio not kept”.
   The pendant has one page on iPhone, Mac and Android, whichever door he takes (its button, Settings → Pendant, a link, a
   notification): the pendant drawn with its state as the large words, the one thing to do, its settings, then what was just
   heard (the owner, 1 Jan 2027). On the Mac it holds what the Mac can change and says the rest is on the phone.
   What is known of it keeps the room of three lines (four for an Omi), and the one thing to do a room of its own, so an ordinary
   change of state moves nothing below; a second problem, a longer message or an Omi's firmware update can.
   One row, Change phone or pendant, leads to a new phone's code, another pendant and, on Android, forgetting this one.
   A pendant another phone holds is moved here by a guide, in the pairing sheet and in setup (`PendantFreeing`, both phones): save its
   recordings on that phone first, or say it is gone; then, for a Limitless, what its reset erases, and only then how to do it.
   Life can’t tell how much is still on it, and says so. An Omi needs no reset.
   “Hey Life” is one page in two places: a page of the phone's setup and a row on the Pendant page. The row says where it stands (`HeyLifeSetup`) and opens the page at the step still missing: speech into words
   at the computer, his voice, saying it once, then ready. A fact that wasn't read never makes a step. One sample is enough:
   more of his voice is asked for only when his computer turned his “Hey Life” down as often as it took it. A pendant he paused
   is no problem to solve. Without a pendant the page teaches his voice through the iPhone and ends there.
   His voice: he reads a few lines, listens back, and **Only me** alone sends the sample to his computer. A pendant still
   sending older recordings starts by itself after them, or he uses his iPhone at once. Saving with a pendant turns
   detection on, even after an earlier opt-out, and the page says so before he does. Leaving changes nothing.
   Trying it: the phone shows it heard him, then that Hey Life is ready. Whether the voice was his is his computer's to
   say, a minute or more later: nobody waits for it, and “It’s you” or “Life wasn’t sure it’s you” shows only once it did.
   After 20 seconds without hearing it the page says so. He can always go on.
   Off, Life still hears “Hey Life” once the recording syncs, and answers later. Three practice cues for future training stay
   optional and separate. Both iPhone and Android support on-device phone detection and use the same choice in setup. Below that state, the pendant's page shows where his sound is (pendant, phone, computer) with the one
   thing to say about it, then the last things heard, live: at most a day, about 40 turns. Words show as soon as they
   exist; a voice not listened to yet, a guess and a voice nobody knows each look like what they are, and nothing unknown
   is said as fine. These few are the only fixed points; everything else Life brings up.
   The phone opens on the chat, where he left it. What waits on him has no page of its own (the owner, 23 Dec 2026):
   each thing is said once where it belongs ("What waits on him" below). Unsent words stay in the field while the app
   stays running.
8. Life's insides never show; what it did always can. No agents, roles, models or prompts on screen (agent health
   lives only in Settings' diagnostics); while Life works, one quiet step line that changes with each read ("Reading
   your chats") (his decision of 28 Nov 2026). What was done is always findable, and undoable where it can be.
9. An empty screen is a valid screen. Never fill it to look busy, and never say all is well. A UI idea that serves a
   builder's view instead of the person's (a "more details" button, a full view of everything, a toggle just in case)
   is said to be one before it is built (his ask of 23 Nov 2026).
10. Every ask gets a reply (his "Yes, always reply" of 27 Nov 2026). When Life registers a spoken request,
    the thread shows it as heard. It ends with an answer, a card or a reason. A short Pendant press hands
    Life what was just heard, whoever said it, with his button instruction (`voice.pressInstruction`), even in silence.
    Its immediate acknowledgement, “Pendant button pressed”, confirms only the press, since a press may do anything (the owner, 29 Dec 2026).
    On a paused Pendant the thread says so and offers Resume recording. A greeting from a voice not
    named yet runs at once (his ruling of 19 Dec 2026); one named as someone else starts nothing.
    On the notification, Reply opens Life with his typed follow-up about that exchange. Stop is offered while
    the request is running. Both require unlock and a fresh match from the same paired Life. If Life cannot
    confirm the action, the notification says so. A tap still opens the exchange.
    A quiet line says “Sending…”, “Life has it” or “Waiting for your last ask”. As work starts the whole
    line shimmers gently (still with Reduce Motion). Show one working line even as another ask connects.
    Show the current tool activity or the short opening line of a public Codex summary. Summaries appear
    only on his phone during the turn. Private reasoning stays out of the thread. A longer search can
    share one grounded finding and the question still open. Keep the words above the line through later
    steps and reconnects. Offline or reconnecting, show that instead of animated work. Once complete,
    the checked reply stands on its own (16 Dec 2026).
    Life's questions stay under their answer while the chat goes on, and nothing waits on them (his "ok go" of 23 Dec
    2026, replacing his ask of 5 Dec 2026). One plain question has two buttons. Several, or answers that need a line of
    explanation, all show with one open (`docs/design/2026-12-23-questions-in-chat/`): a tap folds it into its name and
    answer, in place of his bubble, and opens the next; "Something else" takes his own words. His answers stay on the
    phone and go as one reply to that answer: after the last, before what he says next, or when he leaves the chat. An
    answered line opens again, and the new answer is a new reply. One that a later answer of Life's settles becomes a
    line saying how Life knows, with "Not right?"; none goes by age. Faces to pick from and offers still take a tap on the latest answer
    alone. When the keyboard opens while he reads the end, the chat and a page ride
    up with it so their end stays above it; scrolled back to earlier lines, nothing moves (his ask of 6 Dec 2026).
