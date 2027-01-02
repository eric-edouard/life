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

   | Rung                            | Examples                                                                       |
   | ------------------------------- | ------------------------------------------------------------------------------ |
   | Do it, leave no trace           | reading, sorting, settling what is obvious (a dated step past its day)         |
   | Do it; found when asked         | a to-do ticked, a fact corrected, an agent started on a matter                 |
   | Do it, say so once              | an appointment agreed in a chat, added to the calendar, removable              |
   | Ask first, with the exact thing | anything sent in their name, anything that spends money, anything irreversible |

   The top rung is an invariant ([`AGENTS.md`](../AGENTS.md): sends only on a card's draft, on the person's answer).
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

## The phone

### Encryption

Settings → Computer → Encryption shows whether Life’s files on the computer are encrypted. Windows handles encryption automatically. A new Life on macOS 26 or later is encrypted at its first launch, with nothing to answer. A computer that can’t encrypt says why, in setup and in Settings, and setup goes on. For a Mac that already has Life, with macOS 26 or later, a verified backup, a saved recovery key and free space for a second copy of Life’s files and 10 GB more, Life asks once. Encrypt opens the sheet. Not now leaves the switch in Settings.

The owner approves on the phone. Life stops to copy and check the files, then comes back by itself. Restarts need nothing new. The sheet shows the size of the readable original until the owner confirms Delete original. That choice appears after a later restart and fresh verified backups. The sheet reports how much space came back.

After a restart, macOS can show a password window on a Mac encrypted from its first launch. Life opens its files without it. Once a phone is paired, Life asks once: Stop asking opens the sheet, where the owner approves with the computer’s password.

### A card shows only what its app can do

A button the app can't carry out is never on the card. When the app is too old for it, the card opens with "Update Life on this phone first." and Update Life, which opens Updates. On a Mac, what only the phone may do (run as administrator, encrypt, see or unlock the computer) reads "Do this from Life on your phone." Everything else on the card stays. Once the app is updated, the button is back. A notification never offers such a button: it opens in the app.

### What Life is doing, outside Life

One Live Activity says what Life is doing about the newest thing he asked, spoken or typed in the app, on the Lock
Screen and in the Dynamic Island, in the thread's own words and order (the owner's yes to each state, 22 Dec 2026). A
newer ask takes its place; background work he didn't ask for never starts one; Siri's and other apps' asks don't either.

| What is going on | It says | Island |
| --- | --- | --- |
| On its way | "Sending…", his question | Sending |
| Life works | its step, with one sweep of the thread's shimmer each, his question under it; the agents at work beside it | Answering, or their rings |
| It waits for Face ID | "Confirm with Face ID" | Needs you |
| The computer, or the phone, is out of reach | "Your computer isn’t answering" ("You’re offline"), how many requests wait | Waiting |
| The computer went quiet while Life worked | "No news from your computer", when it was last heard and what it did | No news |
| No answer came | the thread's reason, what happened first | Stopped |
| Answered | the answer's first line | Answered |
| An agent still works on what he asked, 5 minutes after the answer | one: its step, its task and how far it is; several: a ring each, "3 agents working" | 3 of 5, or 3 |

It ends when the answer lands in the open app. Away, an answer stays 5 minutes and a reason 15; work an agent still does
on that ask keeps it, 8 hours at most. The phone asleep can't send: after two minutes "Your computer isn’t answering"
becomes "Open Life to send it". A message he approved that still goes after 3 seconds shows too, when nothing else does:
"Sending your message", then "Sent" for a minute, or why it wasn't.

### A reminder he asked for

"Remind me to take my vitamins every day at 9" is kept and rung by Life, with no to-do app. Life answers in one line with
exactly what it will do, and that his computer must be on for it to ring; once his iPhone rings them by itself, that it
rings with the computer off too, once the phone has picked it up.

Each of his iPhones that allows notifications sets the next rings as its own at every contact with Life (each
reminder's next one first, then the soonest repeats),
and an answer of Life's wakes it to do so. They ring with the computer off, and again as the reminder says. A ring a phone
holds is not pushed to that phone. Done and Later, from a notification or in the app, stand with no network and are sent
when it's back; a Reply typed then waits in the chat and is sent. Once an answer, a change or a deletion stands, a silent
push has every iPhone ask again; one iOS doesn't wake, or that can't reach Life, can still ring the old way until it next
does. With Life open on the thread and the computer off, a ring shows as its notification.

One he asks to be woken by, or not to miss, rings as an alarm: the system's full screen, through silent mode and Focus,
where Stop is Done and Later is ten minutes. iOS asks him once, at the first one, with Life open (Android uses the Alarms & reminders exact-alarm permission); refused, or repeating
every minute, it rings as a notification and Life says so. Life calls it set only once his phone says it holds it.
An alarm set for a clock time follows him to a new zone by itself once it is within a day. One further out keeps the old
zone's moment if Life never runs on his phone after he travels. Crossing the date line with Life not running, an alarm
can ring on the wrong day until Life next runs.

Under it stands the reminder's row, drawn as [approved](design/2026-12-23-reminders/README.md): its title and when.

- It rings as a notification with its title and one useful line, and as one message in the thread. Both offer Done and
  Later; the notification takes a reply too. Answered in one place, it is answered in the other.
- Later in the thread asks when, in place: in an hour, the next two of 9:00, 12:30 and 19:00, or another time, which
  the field asks: "When?", his words the answer. From the notification it is an hour.
- Answered or stopped, a ring folds into one line: "Done at 9:04", "Back at 12:30" or "Stopped", with Undo until it rings
  again. An Undo takes back only the answer it stands beside: answered since elsewhere, the row says so instead. One never
  answered that stopped mattering goes, with no row.
- Rings with nothing said between them are one message, a row each: "Two left from this morning."
- A reminder is drawn once, on the newest message that names it: a new ring takes the last one's place, and a change or
  a list moves its row there.
- A tap on a row opens Stop and Change. Change puts quick changes over the field, which asks "What should change?"; what
  he sends is his words, like any. A tap on the row again, or the keyboard put away with nothing written, leaves it. A
  change or a stop can be undone from its row: a change while nothing was said since. A list asked for later offers no
  Undo for what he did before it.
- Every hour is written the way his phone writes it, 12 or 24.
- "What are my reminders?" answers with a row each. No page keeps them.
- A computer that slept through it rings once on waking and says which time it was for, unless it no longer matters; in a row, "Late, was at
  9:00" beside its useful fact.
- One with a time, whose thing Life's records could show done ("pay the rent"), is looked at just before: if it is done,
  that ring is skipped and its row in the chat ticks itself and says why ("Paid at 8:12, so I didn't ring"), with "Not done?"
  to set it back. In any doubt it rings on time. An iPhone
  that can't be reached, or has less than a minute to go, still rings.
- It can wait for something instead of a time: "when I get to the office", "when Sam sends the quote", "when the refund
  arrives", or "once a month at a good moment". Life looks each time something fits and tells him once, only when it is
  what he meant, or "every time Sam writes", each time until he stops it; an event nobody saw stays set. Under the title
  Life may add one line on what happened: "The quote came, for three windows instead of four." The row says what it waits for: "When Sam writes". An arrival is told 5
  to 10 minutes late, a payment when the bank's list is read. These rings need the computer on and are never an alarm.
  "Quiet" on a person or a chat doesn't stop one he asked for. When what brought it is something he marked sensitive,
  the notification shows his own title and line alone; the rest is in the chat.
- When Life can't check one (the AI doesn't answer, or his spending limit is reached), it says so once in the chat with
  no push, keeps the reminder and tries again.
- "Make it 10", "not on weekends", "stop", "put it back" and "what are my reminders?" are words, in the chat. "At 9" is 9
  where he is.

### A "Hey Life" ask outside Life

The same Live Activity follows it, started
by the phone itself while Life is in front, else by the Mac's push the moment his wake reaches it; the Mac pushes each
later state to it, so it moves on with Life asleep. "Life is listening…" (after the owner's "Hey Life request heard"
alert; the pendant's live level while Life is in front;
"You can keep talking." only while Life would still join his speech, two minutes at most), then, once the phone
hears his speech end (1.2 seconds of quiet after it), only what is true: "Confirming it’s you…" while the phone's
own check runs, "Sending it to your computer…" while the pendant's audio is still on its way, "Transcribing…" once
the computer says it is writing it down or has the audio; the words cross-fade in place. Then Life is
answering (as above), Life answered you (the answer's first line), or ended with the reason in
full. One mark
carries it, changing form: level bars, one writing line, Life's L, a calm tick, or the flag. The whole
activity is one tap: the answer's entry, the reason's screen (the pendant, transcription), or the thread. A reason
that only delays the ask (the pendant dropped, offline, the computer not answering or behind, an upload failing)
keeps it, and Life's entry moves it on once his words get through; an answer stays nonterminal while follow-up speech
can still join (bounded by the join window and any in-flight transcription), then ends and stays 5 minutes, a final
reason 15, or until he swipes it away (a deliberate dismissal is never revived for that ask). With no news it says so
(before an entry after 3 minutes, while answering after 11). Words still waiting for the recording 30 seconds past his
last word, or refused by it, stay with the plain reason in place of the spinner, and his tap on Send asks.
In the background (iOS refuses the phone a start there) one notification says the same at once, replaced in place,
gone by itself 15 minutes after its last change, or as soon as the Mac's activity shows and the app is awake to see
it; asleep, both stay until the app next runs. Offline, the Mac hears nothing: the notification stays and says why. In
the app his own "Hey Life…" bubble says it inside, under his words, until Life's entry lands, which the open app looks for
every 2 seconds for five minutes even once a delay's bubble is dismissed (listening, transcribing,
or a reason with its pill; never on Life's side, which shows only Life's work), and the toast away from the thread (a
reason at reading weight, its action as the bubble's pill) draws the same words and mark (`HeyLifePresentation`,
`HeyLifeMark`).
While it listens and until Life's entry has his words, his words so far show too: in the thread as the words of his own bubble,
and as the last two lines on the Lock Screen. The paired computer previews them about once a second from the pendant
(`POST /dictation/hey-life`, local Parakeet); they stay on the phone, never
in a push. Live preview words require a local speech service (on Mac, or on Windows once local Parakeet speech is installed); without it, only the states show. While he is dictating on the phone (or
whenever a candidate or live page overlaps a stored quiet range), the phone suppresses "Hey Life" wake triggers, live
previews, verified auto-sends, and open continuation listening so phone dictation never opens a second ask.
While his words show and Life has no entry yet, a quiet Send pill sits in his bubble (the owner's ask of 21 Dec 2026):
his tap sends the words he sees, verbatim, as his ask now, without waiting for his pause and the pendant's
transcription. The bubble gives way to his question at once, and the Lock Screen and the toast say "Life is answering"
with those words. Life asks it once per wake: the pendant's later ask of that wake opens nothing, and words he says
after the tap reach Life as his continuation, which steers the answer under way. A new "Hey Life" is a new ask.
While he can still add to it, the thread's working line ends with a quiet "Still listening" and bars at rest; his voice
moves the bars, his words then show in the composer, and the line fades when Life stops listening. Its room is kept, so nothing moves.
He needn't tap (his rulings of 21 Dec 2026 and 25 Dec 2026): once his speech ends, the paired
computer checks everything since the wake, waited up to 12 s, and the words go by themselves as Send would send them
once "Hey Life" is confirmed in his voice (default, Security › Hey Life listens to). A later part that is clearly someone
else's is left out; if any kept words after "Hey Life" are unsure or short, they still go through, marked so any
message to someone waits for his tap on Send. Under "Every word in my voice" (and for follow-ups), any unsure or short
part refuses. A bystander's "Hey Life" alone or no answer in time sends nothing, and the pendant's ask stays his ask.
Speaking on before it goes puts the ask back to Listening, and the next end checks it all again.

### iPhone updates

The paired iPhone checks on foreground and while active. Settings says which side to update when the
phone protocol generation ranges do not overlap. A newer external pilot build alone offers TestFlight
without claiming incompatibility. Settings shows the installed build and what the computer knows.
Turning off update checks stops remote
lookups and offers while the paired devices still compare their local protocol ranges.
Missing information stays unknown. No warning blocks recording, pairing or computer recovery.

### Computer updates

Ask Life to check for an update on the paired computer. With checks enabled, Life can reopen the desktop prompt
even after Later. Confirm there or on the phone when offered. A queued check only means the request was recorded.

On his instruction of 20 Dec 2026, the paired phone shows a computer update in Settings. It reads the live offer, with the current and offered versions and release notes.
It creates no request in memory. An eligible offer gives Update and Later. Later quiets the reminder and
leaves the offer in Settings. Unsupported or unverified installs direct the owner to the computer.
On his ruling of 26 Dec 2026 (Variant B), the main Life chat row for a new computer version also carries a 1-tap Update pill bound to the live offer, updating in place through download, wait, restart and completion alongside "See what's new" to the one Updates page (superseding the iPhone Updates sheet).
The phone gets one notification per new version, never for a deferred one nor under Only what I ask (it is announced once he
leaves that choice), and a tap opens Updates (an app older than
this kind opens as it was). Updates draws the computer and the phone side by side, each with its version, how it stands
once confirmed, and the one key it needs. It lists the steps under way, with a bar only when the computer reports how much there
is to do, and the exact clicks while the update can only be accepted on the computer.
The phone never resends an install choice. During a restart it reconnects and waits for the host to report
verified success or recovery. A prolonged loss of contact leaves the outcome unconfirmed.

The dated picks behind each line are in [`design/philosophy.md`](design/philosophy.md).

- An ask stopped by a missing setup offers that step under its reason, on the phone and the Mac. **Sign in** shows only
  on an ask refused for a missing sign-in, while the computer says no AI account is in. Any other account trouble opens
  the step on the computer. **Record your voice** shows on an ask Life marked as refused for his voice
  (`isVoiceUnverified`), while the computer says it holds no voice of his and can record one. The refusal's words never
  bring the offer. A known voice, a read that failed or a Life that doesn't send the mark offers no recording.
  The reason says what this device can do, and keeps the computer's directions only where the step is there.
  Once it is set up, the newest ask waits for **Try again**, or **Edit and ask again** for spoken words; an older one
  keeps its way to the computer. Nothing is sent by itself.
- An ask made before any AI was set up offers **Set up AI on your computer**. One made while Automatic work is off opens
  Automation and changes nothing there. One with no account chosen opens AI usage. The newest ask offers **Try again**
  once the computer confirms Ask Life can run, and says so in place of why it stopped. If Automatic work was turned off
  since, it says that and opens Automation instead. An empty chat says which of these it is. A computer that can't say, or
  didn't answer, is never taken for a missing setup.
- When an Ask Life turn confirms writes, the phone shows them above the reply (and even if the turn later fails or
  stops): a row per change with a green tick, folding past 3 behind "Show N more". An instruction or saved words show
  his words as a link, with "New instruction", "Instruction changed", "Instruction ended" or "Saved to memory" under
  them. A tap opens that exact thing over the chat: the instruction in force now, to edit or remove ("Earlier
  instructions" once it ended or was deleted); the saved words, to read or remove ("Remove this from memory?" says what goes and what stays; words saved before 23 Dec 2026 are read only); a matter, person or project on its page. A
  change with nothing to open is plain text (owner, 23 Dec 2026). Receipts come from the writers, never model text, and persist with the turn across history reads.
- When he opens the app on the thread (not a glance at Control Center, and not while he types, dictates or reads further up), Life may have put one short message there, at most once a day: the one to three
  things that matter now, each a link to its record, as an ordinary message of Life's. Often there is none. It never
  notifies, scrolls or covers the thread, and "yes, do that" answers it.
- The thread is chat-first. Asks and matters in it are text links (`ChatLinkRow`), never cards. A tapped ask, matter
  or person opens full screen over the thread with a blurred backdrop, zoomed from the centre, swiped sideways to close,
  the thread's scroll kept.
- "Open Life" is a control (Lock Screen, Control Center, Action button) and a circle under the Lock Screen's clock: one tap opens the app, nothing more. "Talk to Life" is a second control: it opens the main chat already listening.
- The Home Screen widget (small, medium, large; `apps/ios/Widgets/HomeWidget.swift` on iPhone and `apps/android/app/src/main/kotlin/com/ericedouard/life/home/HomeWidget.kt` on Android, [design](design/2026-12-23-widgets/README.md))
  shows the one thing that needs him: the first card waiting, in Life's order. In its last hour, an event with a place
  leads instead, counting down. With neither, "Nothing’s waiting on you." and what comes next. Large adds two rows and "Ask Life".
  - It draws the copy the app keeps, refreshed when he uses the app, when a card comes or goes, and on the computer's
    check-ins. Over an hour old it says "As of 14:10"; over twelve, "Open Life to catch up."
  - No tap on it sends. A card opens in the app, Later is the app's own (iOS 27), an event opens Calendar or the way in
    Maps, and the microphone opens Life listening.
- A tapped card push opens its Ask at once: no flash of the chat, no keyboard.
- He tunes Life's pacing by asking Ask Life (his preferences): how many days ahead a step he owes asks him, how near
  a deadline a push breaks through, how long an agent waits on his own promise, the reminder on Life's appointments,
  how many to-do items are added a day, and how important a matter must be to interrupt. Ask Life says the new value
  and its default; "put it back" restores it. Safety never changes this way.
- One field sits at the bottom everywhere but the Pendant and Settings. It is one line (+, words, keys); once he is in
  it or it holds words, the words take their own full-width row above +, microphone and Send. After a settled Ask Life
  reply, an empty main-thread field shows the provider's predicted follow-up with a `"Space to use"` pill (one line
  unfocused, up to 4 lines stacked); typing a leading space fills the input with it. While Life answers, an
  empty field shows Stop; with words, Send steers the answer under way. A stopped message Life may have says
  "Stopping…" until Life confirms it, across restarts and lost connections. One that never left stops at once, and one still
  "Waiting for a connection" has "Don’t send" under it. Each accepted follow-up keeps its own
  bubble. Words sent from the page of a request, a matter or a person go to the thread, their bubble headed by what they
  are about (its title and state), which opens that page. One he deleted or hid is not named. What Life had said when a
  follow-up came stays above it, and what it says next comes under it, including on reload; the one activity line is under
  his newest message still open. New words fade in from left to right, and that line comes in after them the same way. Longer work can
  include brief public updates about its scope and findings. An unsuccessful read can say what failed to load.
- Once he added a key for ChatGPT or Gemini (Settings, Pendant, **Live voice**), the Life thread's composer shows a voice key in Send's slot while the field is
  empty (morphing into Send when text is entered, with a voice key appearing left of the microphone; hidden while
  dictating, editing a draft, or outside Life's thread). Starting a conversation shows a live voice bar with the words
  as they are said, audio level, the Live voice settings (a gear), mute, and end. The words rest on their last line: new
  ones fade in after those that stand, which never move back, the first lines fade away at the top, and his words give
  way to Life's. The bar says "Connecting" until the voice can hear him, and "Reconnecting" once the connection to his
  computer is lost: the microphone stays open and the conversation goes on by itself when it is back, for five minutes at
  most. A conversation that ends with something to say leaves one line over the field. Where his computer names what is
  missing, the line has its one step: Set up when live voice is off, Add key or Change key for its company's key, and Pair again
  once the computer refused this phone. An outage or any other end offers no step. The step only opens the page: the line is still
  there if he comes back without doing it, goes by itself once it is done, and only his next tap talks again. When he says he is done, the voice says goodbye, two soft falling notes say it is closed, and the bar goes: he hears it
  with the phone in his pocket. Words he says over that goodbye ("oh wait") keep the conversation going; a cough doesn't. In it, typed words go into the conversation, and files go as an ordinary
  message. It is one conversation with the Life chat: a question carries the screen in front of him, what lands in the
  chat meanwhile can be asked about aloud, and what the voice answers without asking Life shows as his words, its
  answer and one quiet line, "Answered by the voice" (`voiceExchange`). Asking Life to switch to voice starts it (`start_live_voice`, `startsLiveVoice: true` on the answer and its
  notification tap), once an ask. Asked through the pendant ("Hey Life, let's talk"), it starts on the phone whose app is in
  front, never on the Mac app; while that phone's microphone hears him, what the pendant hears goes to no other ask, and
  it is the pendant's again as soon as the conversation ends or the phone can't listen. A voice changed meanwhile is heard
  from the next conversation. The Live voice page says who he talks with (ChatGPT, Gemini or Off), the voice, language, speed
  and soft ticks of the one he chose, and its keys: adding one checks it with its company first, and the first of a company
  picks its voice. A key is typed there and never shown again. The voice picker, with samples, holds every voice of the provider:
  the language first ("Any language" for those that speak them all), then women or men, pitch and place, each row titled
  by how the voice sounds. A plugin's approval card shows its own tile, "Add Tide times?", its one line and what it
  receives, does and reaches in plain rows; in the chat it is one row, "New plugin". Settings includes a **Plugins** area
  listing each installed plugin with its icon and a manifest-driven page (switch and custom fields). With no key, or with Off
  chosen, no voice key, bar or tool appears.
- While any of Life's workers runs a turn (never the main session's own), the top pill (the model and effort) grows a
  second row, smaller and muted, and is exactly as tall as the buttons beside it: up to three small rings, then the one
  agent's step (else its title), or "N agents working", cut at its end. Nothing about agents stands over the composer. A
  tap opens the pill into one list: Life (its warmth and how full its context is, and **Change** for its model), then each
  agent, "Just finished" for ten minutes, then an enabled plugin's chat. An agent's row has its ring (its task list's
  steps done, else the time since it started over its own estimate, never past 90 %, else a turning arc; still when no call
  was heard from it for an hour) with its provider's mark inside, its title, its step, "Step 3 of 5 · 6 min" and what runs
  it. It opens its matter; one without a matter already shows all Life has. Many agents scroll inside the pill, Life
  staying on top. The worker can name the subject in its opening text, without a separate call or a progress estimate; a
  real plan replaces it. A tap outside, Back on Android or Escape on a Mac closes it. The pill is on the thread alone, not
  on the pages pushed over it. The owner's pick of 29 Dec 2026 (B, "One list").
- Photos and files go with an ask from the field's + (Camera, Current screen, Photos, Files); Current screen attaches
  a picture of the screen he is on, for feedback without a screenshot (his ask of 6 Dec 2026), shown only while
  Settings › Computer › Connection and setup › Developer's Screen capture in composer is on (off by default, his pick of 19 Dec 2026). Send waits until all are up, and his sent
  ask shows them. A matter's conversation takes words only.
- Life is in the share sheet of any app (his ask of 22 Dec 2026): what he shares, photos, videos, files,
  links or texts, copies to the phone, then Life opens on the main chat with it in the composer, after anything he
  had typed there. Nothing is sent until he taps Send. What Life can't take (a folder) is named
  before Life opens. A draft he is editing keeps its page, and the share waits.
- A draft's pencil and sparkle use that same field (below, "A draft is one card"). Writing in one holds its matter while
  open and hands it back if cancelled unchanged.
- An ask's answers sit right under its draft or card (with 24 pt between a plain request's description and its first
  answer). The tapped button keeps its exact size, place and colour, its label fading to a centred spinner ("Still
  working" after 5 s with no news, "On your computer" for a computer step), then turns calm sage with a tick (just the
  tick on a small Send); the other answers fade out and keep their room, nothing else moves, and the screen goes back on
  its own after a second. Each bubble of a multi-message draft turns solid only when that message is confirmed sent, and
  confirmed bubbles stay solid however the send ends. A failure returns the buttons with Life's reason on one line under
  them, never goes away on its own, and a send or calendar add that may have gone is never offered again.
  An event card with no calendar set offers "Choose calendar", which opens that setting over the card and adds nothing
  (Life's `missingCalendar`). Back on the card Life reads it again, his typed words kept, and only a new tap on Add adds
  the event. Android also requires the current card version and a live connection. It never queues an Add.
  A send that did not go says "Not sent" and why on its row too, before its due day, and on its card with Try again, on
  every device and after the app starts again.
  A draft with a future `sendAt` approves into state `scheduled` (`scheduledFor`), leaving open requests, the badge and
  pushes while staying on its chat page, card page, matter and thread row with Cancel, Send now and hand edit; if it
  fails or misses its 2-hour window, it reopens and notifies once.
  Every button that waits on Life shows it at once: its own spinner, the others faded and off, then its result or
  its failure in words, never a silent tap (his ask of 6 Dec 2026).
- Voices to name open on their list: each waiting voice with Life's question and its reason, or where and when it was
  heard; nothing ticked, nothing answered from the list. A row opens that voice and its answer or Skip returns to the
  list; "One by one" walks them all, the next voice sliding in as soon as Life took the answer or kept it for when Life
  is back, and the walk ends on the list. A voice shows its moment first, then Life's guess with a big Yes, or, with
  none, "It's me" first and the people it may be; "A stranger", "TV or video" and "Don't ask again" are one tap each, and the one
  Life is sure of comes first. What he named this session shows ticked under "Named just now" (18 Dec 2026).
- Each voice clip, note or conversation starts at 1×. Picking 1.5× or 2× affects only that recording, including
  seeks, resumes and later spans. A recorded turn or conversation an answer cites plays where its link unfolds or
  opens: a turn as a read-along of its words, a conversation whole with its length and speed. Nothing shows while
  the voice server is out of reach or holds no audio for it.
- A matter shows who moves next ("I'm handling it" / "Let Life handle it") and closes or drops whole by his word; an ask's
  Mark step done ends its step and closes the matter only when no open step remains. A step he ended keeps its page: a Done or Dropped block with when, then what it
  was and the words that raised it (his ask of 7 Dec 2026), and Undo while Life offers one.
- A matter closes the moment its last to-do, promise, wait or to-do item ends on a record; a matter Life only suspects
  is over asks him first (his answers of 10 Dec 2026).
- An answered card keeps the page it was asked on: its words, context and draft as he saw them, his pick ticked
  ("Sent" once Life saw it go) with the other answers off, and Undo only while its chat still allows it; no Edit,
  since no network lets Life change a sent message (his ask of 7 Dec 2026).
- A draft his own message took the place of settles by itself, in the thread and on its page (his ask of 31 Dec 2026): "You
  answered <name>", his message where the draft was (or the way to the chat, when he wrote it in the network's app), "Your
  message may have gone" when Life can't tell. While he looks nothing moves: his words stand where the draft's were, the line
  stands where its buttons were, and the card takes its settled form out of his sight (his ruling of 1 Jan 2027). Another card about the same person stays as it is.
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
- A sign-in card (a `signin` need) shows the site's host and the account as rows. Its Sign in opens the card's own
  form in place under its answers (`SignInForm`): account and password, filled by AutoFill, then a code field if the
  site asks one; the site's words show under it after a refused try. Signed in, Life answers the card itself. Its Sign in
  is never a notification's one tap (his ruling D1 of 17 Dec 2026). Matching logins sit above the form, unranked: 1Password's
  ("Sign in with 1Password · <item> · <account>") and those saved on this phone for the card's exact address ("Sign in with
  saved login · <account>"); with none, "Bring it from your password app" opens the import and what comes is offered there at once. A saved login's tap asks Face ID (on Android, fingerprint, face or screen lock), then sends through the form; cancelled, nothing is sent.
- A CAPTCHA card (a `browser` need in `captcha` mode, his "Allow, on the card" of 31 Dec 2026) draws the CAPTCHA's picture right on the card, over
  one quiet "Skip this site" and a line saying where his taps go. It has no Something else and no Later: the page waits
  30 minutes at most. Solved, Life settles the card ("CAPTCHA solved"). Ended, it says why, with Try again while the card is open. On an
  expanded notification it has its words and Skip alone.
- A handed-over page (a `browser` need in `page` mode: a checkout, his bank's check; his pick of 2 Jan 2027) opens from
  the card's "Open checkout" over the whole screen, his computer locked or not. The page stands between two bars, never
  under them: Back, its real address and Close above; Fill card and "I paid" below (on a Mac, a line that Fill card works
  on his phone). The keyboard comes for the field he taps and never resizes the page; its lists and questions are the
  phone's own; a window the site opens says "New window", with Close window in Fill card's place. Close, another app or the
  system's Back keep the browser open and answer nothing. "I paid" closes it and reads "Marked as paid": Life never says
  that he paid. Ended before that, it tells him to check his bank before trying again. The page moves live as it does on
  his computer; with an older Life or a weak connection it is a fresh picture about every second, and nothing says so.
  When Life found the page's own address and it opens as well with nothing of Life's (`checkoutUrl`), "Open checkout"
  opens it in his own browser instead (his yes of 2 Jan 2027): on iPhone the system's Safari sheet over the card, on
  Android a browser sheet over most of the screen, on a Mac his browser. Closing it answers nothing. Under it, a quiet
  "Open on computer instead" opens the page on his computer.
- Signed in with a password he typed, a toast says "Signed in to <host>" with "Save login" (or "Update login" when one
  is saved for that address and account) for 8 seconds; Save keeps it in this phone's Keychain, behind Face ID (on
  Android, sealed by a Keystore key behind the same check as above, which Save asks too), never synced or restored to another device, then "Login saved". With no passcode or no account the toast has no button.
  Settings → Security → Your Vault shows how many there are, and after his check each one's site and account, never its password; Delete deletes one
  (Vault 3b, his word of 19 Dec 2026). They go when he removes the phone's screen lock: Android then says so there and on a card's tap.
- Your Vault (his pick of 31 Dec 2026, one name on the three apps) lists Cards, then Logins. A card shows its brand, last four
  digits and expiry ("Visa ending 4242", "Expires 08/29"), never more. Add a card takes it typed, filled by AutoFill, or from
  his password app; the review of what an app sends lists cards above logins, all chosen. Matching labels get separate numbers. Cancelled, or refused for want of a passcode or screen lock, the review stays with his picks and only his next tap saves. His own Cancel says nothing unless part was saved. A missing passcode or screen lock, known from the system alone, is named (Android opens its security settings). Any other failure says nothing was saved or, on iPhone and Mac, where part can be, what was: only what failed stays picked. A file with no logins offers to choose another. Fill card asks for authentication before filling the selected card on the computer.
- An admin command card shows the whole command as Life wrote it, in the monospace face, wrapping, then the computer it
  runs on, the files it uses that other programs can change, and what the asker says it affects. Run once opens a
  "Computer password" field the first time; after that it asks Touch ID or Face ID alone. The card then says "Running on <computer>",
  "Done on <computer>", "It ended with an error" with its last line, or "No result yet: it may still be running, or Life
  stopped". A refused password leaves the card open and says so. Settings → Security → Your Vault
  has one row for the kept password; Delete deletes it. It is never a notification's one tap (his yes of 23 Dec 2026).
- A Face ID check card ("Confirm it's you", asked by `request_owner_face_id` only when he asked for it) draws no new
  visible element: its options (`It's me`, `Not me`) render like any card. `It's me` (`verifiesOwner`) is never a
  notification one-tap and never queues offline; tapping it runs Face ID (passcode fallback) in the iPhone app,
  or Android's own prompt (fingerprint, face or screen lock) in the Android app, and
  answers with `ownerVerified: true`, while cancelling or failing sends nothing and says why under the card. With no passcode or
  screen lock, known from the system alone, the line says where to set one; Android adds "Open security settings" (iOS gives apps no link
  there). Back with one set, the line goes and the card waits for a new tap and a new check. A reason under any card, and its button, keep their room as he tries again, so nothing moves. An Unlock refused for want of Face ID, Touch ID or a fingerprint does the same. Android also says when the card changed or Life went out of reach meanwhile. Out of reach, `It's me` goes and the card
  reads "Confirming needs your computer." Any other app gets the server's refusal ("Confirm on your phone or Mac. …", then where to update).
- Asked during his own Ask Life ask typed on his iPhone (not spoken, not Siri, not a worker's), the check is confirmed in
  place on the live answer. Life streams a `face_id` line with the card's `ref` and `cardVersion`. The row waits for
  his Confirm tap before showing the system sheet. Opening or resuming Life never starts a check. While confirming,
  the device's glyph pulses beside "Confirming it's you". Passed, the glyph becomes a tick, "Verified", and the row fades after about 0.8 s as the answer streams; not
  recognised or cancelled, "Not confirmed" with one glass Try again, and under it what to do with no passcode or after too many tries. That line goes once he is back with a passcode or screen lock set, and only his Try again checks anew. Try again and the line keep their room, so nothing moves. No card shows in his thread and no push goes while
  it is handled there; still open after about 20 s (`FACE_ID_INLINE_GRACE_MS`: he left), the card is delivered and
  pushed as above. Android has no check in place yet: there the card comes once those 20 s are over.
- An unlock ask card ("Unlock your computer", `Unlock`, `Not now`): `Unlock` (`unlocksHost`) runs Unlock from iPhone
  and answers only once the computer unlocked; a failure shows its reason under the card and sends nothing; on Android with no fingerprint or face set up it adds "Open security settings". Out of reach
  it reads "Unlocking needs your computer." A phone that doesn't keep the password says so under `Unlock` from the first
  frame; the tap opens the password sheet, and once it is kept the unlock goes on. Closed, nothing is sent.
- **Unlock from phone** (Mac only) is optional. Setup offers it once a phone is paired, and the Mac menu later: pair first, approve the helper in Login Items if needed, allow Accessibility and confirm the switch. Leaving before activation preserves the previous switch. The phone keeps the password and confirms each remote unlock with biometrics. Its key sits beside Sleep now on Settings → Computer, always, with what it waits for
  under it. A tap unlocks behind Touch ID or Face ID, or opens the sheet that gives this iPhone the key (the password typed once) or
  allows Life to type it. What went wrong takes the keys' place with one way on. A
  password that may still be typed on the computer is a red card with no way to put it off, first in what needs him,
  until a try clears it or the computer reads open. Every outcome and its words:
  `plan/2026-12-23-unlock-options.md`, section 9.
- A phrase shown to someone fills the screen while the field and the top controls fade.
- See the [onboarding grid](onboarding.md) for the order, platform differences, skipped paths and gaps.
- **Computer setup** keeps the same choices on Mac and Windows. Welcome shows platform readiness. Mac offers
  every permission Life uses before identity: Full Disk Access first, then the next one still off opens, with Continue always there. Both show name and optional email, with phone under a disclosure. **Set up later**
  on the AI picker creates the local folder without signing in. The optional `aiDeferred` setting blocks provider
  calls until an explicit engine choice clears it. The screen's two uses come next, then apps and chats. History requires ready AI and connected input. Backup precedes pairing, and on a Mac Unlock from phone follows it. **Pair later** offers AI,
  phone pairing, apps and backup directly. Sleep stays separate.
- **The phone's setup is one day** (owner's pick of 23 Dec 2026, `docs/design/2026-12-23-phone-onboarding/`): after
  pairing, Health, notifications and location each offer Not now before the system sheet. Pendant follows.
  A local pendant can lead to transcription, voice and recording privacy. Setup never repeats computer
  questions. Later leaves a phone choice for the finale. Open Life stays available offline.
  Where Unlock is on at the computer, a phone without its password is asked for it after saved logins. An iPhone moved to
  another one runs setup again at its next pairing, as the Keychain stayed behind; his answers are kept.
- What only the computer can do opens there from the phone, which says what to do and moves on by itself. Once a phone
  is paired, a Mac offers Unlock from phone, then the computer's own setup ends on "Go on with your phone" and asks nothing more beside it.
- The pendant's page looks only for the model he picked and never offers Next before it is paired; its first sync goes on
  in the background. "I don't have one" is an answer; **Later** isn't.
- Pages arrive part by part and leave the same way, reversed going back; within a page only the words change. Reduce
  Motion fades.
- **Setup from the phone** (his "Yes, to all" of 23 Dec 2026): Backup in Settings can start it from the phone in a cloud folder his
  computer offers. The phone verifies the key in Keychain or Android Keystore; "Show backup key", behind Face ID or his passcode, is in
  Settings → Backup and in the pairing page's help, so it works with no computer. With no folder to offer, or on "Do it on
  my computer", the computer's window does it. Once he allows notifications, one real one arrives: "Notifications work".
- **Signing in happens here** (his "Yes, to all" of 23 Dec 2026): for an AI account or Google, "Sign in" opens the
  sign-in page in the system's sheet on the phone wherever Settings or an answer asked for the computer to
  do only that. One account is one button; several are one each, by name; Google asks its address, filled in. "Finish at
  my computer" is always under it, and takes over by itself where the page can't end on a phone (a code to paste or
  type). From a mail Google refused, that page keeps **Back to the draft** and the computer's button in the same places
  throughout. A draft or a message he typed that macOS won't let Life send has the same page from **Allow** beside its reason: it names Messages or Mail and opens
  Automation on the computer. Life never tests it or sends again by itself. A page closed, left too long or in the way of another app says so in one line and can be tried again. Memory's
  AI still signs in at the computer.
- **Google accounts** (his pick of 31 Dec 2026: a page of its own) is a row of Data sources: every account the computer holds,
  each with what Life really does with it, a signed-out one with Sign in, one more at the foot, and on an account's own page
  Remove. The words come from the computer, once for the three apps (`host/setup/google-accounts.ts`): mail and contacts are
  read from every account, the calendar and tasks only from the one each is set on. Its warning names what stops with it.
- **Move to a new phone** (his yes of 1 Jan 2027) is a row of Settings, Phone, on a phone only: after Face ID, or the phone's own check, it shows the code that
  pairs the new one, with the time it has left. The code goes as he leaves the app. The page says when it was used, and what stays on
  this phone. Nothing under the code moves as it comes or goes.
- Once paired, the phone has three tabs, Life, Messaging and Search (no tab bar during onboarding). There is no sidebar. On an iPhone and on the
  Duo open upright they are three small icons centred under the field, the chosen one on a flat quiet pill that turns
  to clear glass only while it moves, Messaging's with its count; they hide while he types and on a chat page. A tap changes tab, never a swipe, and the field, the tabs and the
  blur under them stand at the same place on all three (the owner, 27 Dec 2026). On the Duo open
  on its side, or folded and held sideways, they are the system's own tabs in the vertical bar on the right edge, with
  the Pendant and Settings above them; anywhere else Settings is at the top left of each tab and the Pendant at the top
  right. With no pendant paired there is no Pendant button: pairing is in Settings. It opens on Life after a
  cold launch or 5 minutes or more away, else on the tab he left; a link or push opens on its own tab. A `chat:` link
  (in an answer or a card's context) opens that chat in Messaging; a `msg:` link to a chat message (an answer, a card,
  a matter, a person's page, `life://open?ref=`) opens that chat on the message, highlighted, as a search hit does.
  The tap answers at once: Messaging opens with Life's spinner while Life names the chat, then the chat page; Back
  leaves it, and a late answer does nothing. Where that page can't show it (deleted or hidden, a chat Messaging no
  longer lists, no answer), its evidence takes the spinner's place. Mail, calls and a computer out of reach open
  evidence at once, as before. A search hit or alert whose message is gone shows evidence too, never other messages.
- Search finds anything in his life but his chats (his pick C, 27 Dec 2026): people and organizations, matters, projects, settings, what he
  asked Life, what was on his screen, mail, notes, photos and what was said out loud, by his words and by meaning (a word his memory never holds is looked for as the closest one it does: "leese" finds the lease). A tap on the tab
  shows it with the keyboard down; a second tap, or one on the field, brings it. Results stand by kind, three rows each, with "All N"
  beside a kind that holds more and a chip per kind under the title. What the phone holds shows as he types, then each of his computer's
  answers as it lands: a later one only adds, and no row on screen moves. "Still looking" stays at the foot until every read has answered;
  "Nothing found" is said only then, and a read that failed is named with "Try again". The last two rows ask Life the same
  words, or carry them to Messaging's own search. Before he types it lists what he opened and searched last: kept on the phone
  alone, gone with Clear, a new pairing, or as he hides (a source of his memory too) or deletes something. With the computer out of reach the phone finds people,
  settings and the part of Asked Life it holds, and says so. Every result opens its own page; a project's shows its goal, where it stands
  and its matters.
- Messaging lists his chats from every network Life reads on his Mac: a network filter, pinned chats first, then the
  rest, and "Archived (N)" last; search finds chats and messages (newest first). A network's
  filter keeps everyone with a chat there. The filter row is one line: a
  switch between chats by person and by app, All, then each network's mark alone.
  Settings → Phone → Text and messaging → Messaging networks has, per network, its draft notifications (On, Quiet, Off) and, where
  the network carries them, "Send read receipts" and "Show when you're typing" (both off until he turns them on). Above
  the networks, "Keep out of my list" holds his chat filters: what he doesn't want to see, in his own words, with how many
  chats each keeps out. A fresh install has one, "Ads, promotions and marketing", on. "Add a filter" takes any words
  ("football groups"). A filter's page has its words, "Use this filter", Remove, and each chat it keeps out with the reason and "Keep in my
  list", which lists that chat for good, whatever a filter says. His provider's fast model reads each chat against the
  words, about a minute after a message; a chat kept out moves to "Archived (N)" in Life only, out of the badge, and is
  listed again when it gets a message that is something else, or when Life can't read it within 15 minutes. With every
  filter off nothing is read. Chats kept out can still get drafted replies while Draft my replies is on (only a chat he
  archived himself stops them). Pin, Mute, Archive, Read, Unread, Hide in Life and Show in Life again are marks
  in Life only: Archive, Mute and Pin from a swipe left and the menu, Read and Unread from the menu; opening a chat at its newest marks it read (and sends a read receipt only where
  he switched them on). A row's picture carries the marks of up to four apps that person is on, stacked, the newest one on
  top. The filters are round glass; under them, and under the tabs, the list softens in iOS's own scroll edge.
  Hide in Life on a person covers linked direct chats. Hiding one chat leaves the person's other chats alone.
  A hidden Matter can still need a decision. Review hidden items in Settings → Privacy → Hidden, show one again
  or reveal them temporarily until Life goes into the background. Temporary reveal keeps alerts quiet.
  Life still captures the source and can answer direct questions. Existing prose and unlinked mentions can include a name.
  A chat's header (Back, who, its apps) is the page's own, in the composer's glass: it stays over the scroll and leaves
  with the page. A direct chat's header fits its name. A group shows its own photo or a group icon and one muted line of members
  separated by a comma and space. Typing temporarily replaces the names. Both leave room before the apps' marks, each of which
  opens the chat in its app. "New messages" stands over what came since he last read or answered, on any device. A
  forwarded message shows its own words only. One under way or that may have gone is never offered again, even after the
  app closes; Pair again, Reconnect or the PIN opens over Forward and comes back to the chat he picked, and pairing again closes both. A chat page shows every kind of message, reactions, "Edited" versions and others' typing,
  with Copy and "Open in <app>"; a quiet line opens each day ("Yesterday 19:46"), and again after an hour of quiet. No bubble
  shows a time (his ask of 23 Dec 2026): a long press opens the menu on the message's day and time, and only his newest
  message says how far it is ("Sending…", "Sent", "Delivered", "Read") under it. His own bubble rises from the field, up and a little to the right; theirs drops straight down, the same motion. A message that lands while
  he is at the newest drops into place as the chat slides up; scrolled up, nothing moves and one glass pill says
  what waits: "2 new messages", "❤️ to your message" for a reaction out of view, or "Draft ready", and past a screen with
  nothing new it is an arrow down. His own messages from another device never count. A dictation begun in Life's chat goes on while he uses the rest of the app, and its words land in Life's chat. Away from that chat a bar floats over the foot of the page (`DictationBar`): his voice, the time, his last words as they are heard, Stop and Send; a tap on the words goes back to Life's chat. Then it says "In Life's chat" with Open, "Sent to Life", or what went wrong, and goes by itself; a dictation or live voice begun elsewhere ends it, its words kept there. Out of the app the recording goes on: on iPhone the Dynamic Island and the Lock Screen run its time ("Dictating to Life", a tap goes back; "Recording stopped" if it ended meanwhile, until he opens Life), on Android a notification does, with Stop. Send during a dictation sends the words as
  they land, as in Life's thread; Stop keeps them in the field. A reaction to a message he is looking at pops onto it with a light tap; the chat's
  row says "Reacted ❤️ to your message" until something newer comes. A street address or a phone number in a
  message is underlined: a tap opens the address in his maps app (he picks when the phone has several) or offers the call. A message in another language carries its
  translation inside its bubble, in its own inset, made on his computer as the message arrives; one still being made holds
  its room ("Translating…"). A voice message is its words, lit as they are heard; a tap on one
  plays from it. A photo or video with no words is the picture alone, never its file's name; what Life can't show says
  what it is and opens the chat's own app. Its bar opens each of its networks' own app, by its mark alone, and the name takes all the room up to them; in a merged chat a small mark shows where the network
  changes. Its head opens who he is talking to, the person's or the organization's page, whose last row, "Chat settings", opens
  the chat's info sheet; a group's, or someone's Life doesn't know, opens that sheet at once (faces, name and network, the network's trouble,
  and under "Only in Life" its draft notifications for this chat and, on a 1:1, for that person (Default, On, Quiet,
  Off), then Pin, Mute, Archive, Unread and "Show hidden messages"). The Messaging tab's badge counts his
  chats with unread, read while Life is in front too; while Messaging is in front one held poll keeps the list and the
  open chat live. Messaging sends the exact draft shown on his Send; replies, reactions and edits use the same card flow.
- A draft is one card wherever it shows (`DraftCard`): the chat page (every draft of its chats, a person's page every
  network's), the card page and the matter page draw the same bubble and one row under it: a trash, a pencil, a
  sparkle, then Send, the one word, filled in the network's colour. The trash removes this draft at once, with Undo for a few seconds; the reply stays
  owed and Life drafts there again only when they write or he asks. The pencil means he writes, the sparkle
  that Life does (his ask of 23 Dec 2026).
  - With a chat draft waiting, in its chat and on its own page, the composer says "Message <name>" and sends his own message
    (the owner's pick of 30 Dec 2026). While he writes one the draft fades, its Send leaves and its row says "Sending
    yours removes this draft", at the same height; emptied, the draft is back as it was. A tap on a faded message
    still opens it to edit, his own words kept. From his tap on Send his message takes the
    draft's place: the draft leaves the chat and the chat list's row as his bubble rises, however slow the send, and its card and its
    row in Life's chat say "Your message takes its place", with no Send. When nothing went the draft is back at once, with its Send; when it may have gone it is not.
    The chat keeps the draft's room under his message until someone writes
    or he leaves. From the draft's page the chat opens on his message. A reaction, an edit of a sent message or a draft on
    another network stays. A mail draft's page keeps Life's field.
  - Pencil or sparkle turns that composer into the draft's editor: a dashed outline, what is being edited, ✕, and a tick or a
    sparkle in Send's place. Nothing typed or said there can go to the person. His own words wait and are back once it closes.
    A draft that changes meanwhile is followed; one sent, removed or replaced ends the edit: "This draft is gone" (or
    "changed"), "Your edit wasn’t sent.", with Copy.
  - Pencil, or a tap on a message: that one message is in the field, the draft stays where it is and follows his typing,
    the others a little dimmed. "Editing message 2 of 3" says which; a tap on another moves there and keeps what he
    wrote. The key is a tick: Done saves every message he changed to the card and sends nothing, then Send sends the
    draft as shown. ✕ brings the message back as it was. An emptied message can't be saved.
  - Sparkle, only where Life can change the draft: the field is empty and asks "What should Life change?". "Life changes the draft"
    and its quick edits as chips stand over it, on one line as high as the pencil's, so going from one to the other moves
    nothing; its key is the sparkle. It answers the draft's own card, never Ask Life. What he had written himself is
    saved first, so Life changes that. While Life rewrites it the words stay where they are, muted, a light running
    through them, and "Rewriting your draft…", then what the agent is doing, stands beside Stop in the row already
    there; the new words sweep in and nothing else moves.
  - Either opens straight from the other. Words he wrote and did not save are never dropped: leaving for another draft
    or page keeps them for when he writes in that draft again, and a save Life refuses gives them back with why. Only ✕
    and the trash let them go, once its Undo is over.
  While Life writes or changes one the row is Stop; one that didn't go
  says why and offers Try again. A Send goes when its words, files, recipient and time are as he saw them, whatever else
  moved on the card. When one of those changed first nothing goes: the new draft loads by itself, the line under the row
  says what changed ("The message changed. Check it, then send."), and Send sends that one. Away from his computer only Send is off ("Your computer is offline"), and a Send never
  waits in a queue. Later (one tap, with when it comes back) is on the card and matter page, "No reply needed" on the
  card. On the card page its matter is "Part of <matter> ↗" directly under the title; under the draft are only its buttons and what came of
  them, and nothing there moves from Send until the page goes back. His edit anywhere is the draft everywhere, and takes back the
  notification that showed the old words.
- When he opens the app, Life may say one thing first, once in his day. His day begins when he comes back after a rest
  (3 hours without opening Life or asking it anything, and never before 4:00 where he is), so a look at 3 in the morning
  leaves the morning's message for the morning. It can name a draft or decision that waits for his answer, never one he
  put off or deleted, one on a matter he snoozed or dismissed, one about someone or something he marked sensitive, nor
  one still waiting its turn.
- A matter's page says where the whole thing stands in one sentence, then what needs him (its open requests), then the
  pieces still open that no request covers, with a drawing only when seeing beats reading. Life writes the sentence and
  the pieces again minutes after something changes; the requests are always live. Once he answers one, the sentence and
  the drawing leave until they are written again, so the page never counts something he just settled. With nothing
  written yet it shows its name, its requests and its history. What Life did, and why, is one tap down in History.
- Where a draft shows follows one rule (`DRAFT_READERS`): the chat page hides a card he put off; its matter's page
  keeps it and says when it comes back, its matter's row still counts it, and his conversation keeps it as put off;
  its notification leaves his phone and none comes while it is put off. A card he deleted, or one on a step he
  deleted, shows nowhere, his conversation's history included. An open agent payment card whose cited message is gone
  (deleted by him or at its source) shows nowhere and can't be answered; once closed, it stays in his conversation's
  history with its bank details taken out. The gate's holds
  delay only a card's buzz: the card shows from the start.
- A draft he sends from a chat page is the same bubble throughout: written, waiting, sending, then solid in place as his
  message, so the page never jumps and no words show twice. From his tap on nothing moves: Send spins, then ticks, in
  its own place, each translation stays, and "Sent" then takes the place of the buttons, whose room stays. That room
  goes, and any date line comes, only as something new moves the chat anyway: a message, someone typing, a new draft
  (the owner, 31 Dec 2026). One that may have gone offers only "Check in <app>", never a
  second Send. A draft sent from another page or a notification still leaves the page once answered.
- A chat's composer is one row: the +, the words, the microphone, and a sparkle that drafts a reply and becomes Send
  once he writes. On a merged chat Send wears the small mark of the app it sends through on its lower right corner; a
  tap sends, a long press opens the others, picked by gliding the finger or with a tap (the owner, 23 Dec 2026). With a draft open the sparkle is in the draft's row alone.
  A draft he asks for never ends in "nothing to send" (the owner, 25 Dec 2026): when no message is clearly the one to
  write, the bubble Life worked in says so, asks "What should it be about?" and offers up to three messages drawn from
  that person and that chat. A tap writes that one in the same bubble; "Something else" takes his own words in the
  composer; the trash lets it go. On iPhone; Android shows the ideas in the Life tab only.
- What he types always goes, whoever writes meanwhile; so does a draft he edited, or Life's draft sent from its chat.
- A chat page has its composer and a failed send stays with its reason, Delete, and Try again when it can work. Long press lifts a message over
  the blurred page with its reaction bar and one menu, always whole on screen; swipe replies, and the menu offers Forward
  and Translate. Voice notes light their words as they play.
- Above the composer, “Pair again to send from Messaging” appears when this phone is not paired to send, with Pair again opening pairing in Settings.
- Outside its chat, a draft whose Send someone's new message stopped shows “<who> wrote in the meantime” and that message, with **Update draft** (Life changes it) and **Send anyway**.
- In a chat in a language he doesn't write, a translate switch sits beside the microphone (on by default; off, his words
  go as typed). While it is on, Send opens a review over the blurred chat before anything goes: his words, the message in
  the chat's language, what it says back in his, then “Says the same” or what a reader would take differently. Send there
  sends exactly that; Edit, or a tap outside, goes back to his words. Life's main model writes it as he writes in that
  chat; if it can't, his iPhone translates and the review says so. Words already in the chat's language go straight.
- “Unsend for everyone” appears in his own message’s long-press menu while its network supports it and its allowed time remains; tapping it asks for confirmation before removing the message for everyone in that chat.
- Settings → Automation → Agents and apps → Draft my replies (`messaging.agentReplies`) starts on in a fresh installation, at “Asks first”. When on, a reply matter opened when
  someone writes and a reply is owed goes to an agent on his default agent runtime (even while Only what I ask for is
  on) to draft a reply as a card shown on Home and in the chat; off, no drafts are made automatically. The agent can
  leave a conversation alone, use the current thread or check related conversations, memory and matters. Edit changes
  the shared draft, Later defers it, and only Send approves the displayed words for the named chat.
  When the reply needs something only he can say (coming or not, how it went), the card shows no draft: it asks that, with
  the two or three likeliest answers to tap, or his own words, and the draft follows from what he picked.
- The chat list, conversation and chat info offer Reconnect for each signed-out network the phone can sign in to.
  The notices stay above scrolling messages, including for a merged chat’s other networks and WhatsApp’s linked account.
  Reconnect opens that network directly. Done returns to the chat or list. If a sign-in is waiting for a PIN, **Show PIN** opens its existing card from Chats or Settings.
- Settings → Phone → Text and messaging → Messaging networks shows sign-in for each added network that needs it, even before its first chat
  (`canReconnectFromPhone`; disabled while out of reach). Tapping Reconnect walks through the bridge's own step on the
  phone (`reconnect_messaging_network`, phone token only): a linking code or QR (WhatsApp, Telegram), Telegram's 2FA
  password, LINE's saved form PIN or email and password, or a non-persistent web view (Instagram, Messenger, LinkedIn),
  with Copy on codes and PINs and a status refresh once connected. A sign-in fix card (`fix:signed-out/…`,
  `fix:not-linked/…`) opens from Home or a notification. "Sign in on this phone" opens the same page without answering the card. A pending PIN takes its place.
  When WhatsApp takes the linking code and hasn't linked a minute later, Life says so and offers the QR code, on the
  phone and the computer (`LINKING`, `host/bridges/network-sign-in.ts`).
  In the phone's setup a network not added yet is added on his tap (`canAddFromPhone`). Only Telegram’s keys (in a build without Life's registration) and, on this
  page, installing a bridge appear as computer setup, below the network controls.
  An optional network never marks the whole Messaging section as needing a computer.
- An agent's chat-draft card notifies as "Draft for Mai is ready" with its network's name ("WhatsApp"), every bubble whole in its body and its expanded view,
  never a chat strip, with its recipient's picture only when Life knows exactly who it goes to and the phone already
  holds it (never a guess or a group). None shows while that chat is in front of him. Its actions are Send, Edit… (opens the chat) and Later; no Send on a card that asks who it goes to or whose draft is being redone. On Android such a draft's Send waits in the app too: Check who opens that question, and his answer sends nothing. A guess nobody asks about (on no open matter, or one he doesn’t care about) is named on Send in its chat instead: "Send to ~ Kit". Send reads the draft again
  first and sends nothing if it changed ("That draft changed. Open the chat"); "Mai wrote since" stops it, and the card then offers Send anyway in the app alone. A tap opens on Messaging at once, under the chat's name with Life's spinner while the draft is read (never the last screen, no keyboard), then the chat page takes its place; a
  card with no chat draft opens the card. A draft already answered says "That draft was already handled" atop its chat
  page, or Messaging's list when the read names no chat. Out of reach, it shows the out-of-reach notice in the spinner's place and
  reads again once Life answers; a read that fails, or 15 s with no answer, ends on Messaging's list with "Couldn't open
  that draft: <reason>". Incoming messages notify per messaging app once turned on in Settings (`messaging.messageNotifications`, 28 Dec 2026, superseding D20): pushes carry opaque chat ids only, collapse per chat, and dismiss across devices when read or muted.
  Any other card on a matter shows the picture of the one person its matter is with, under the same rule; a payment, a
  sign-in and a question about who someone is show none.
- First loads look alike everywhere: what the phone already knows (a title, a face, a name, what it kept) draws at once and
  never moves; the rest waits under Life's own spinner, centred, once 0.3 s passed; then the spinner leaves and the
  sections come in from the top. Nothing made up is ever drawn in place of what is coming, and a read that can't run
  shows its notice, never a spinner. A quick read shows no spinner. Pull to refresh turns the same spinner.
- Dictating in a message field, his words show as he speaks once his computer is hearing him, at the field's own size; settled words stay put, and the final ones replace them when he stops. Heard on the phone alone, they come when he stops.
- Haptics: every microphone taps as the finger starts a dictation, and lighter as it stops (stopped within half a second, it
  closes at once, with nothing to transcribe). An ask he sends gives a light
  tap, and so does a new card's notification while the app is open, once for each card. With the thread in front, an answer to
  his ask, a "Hey Life" one included, gives one light tap as it starts to show (never per word, never for history), and an
  ask that fails gives the error tap. The scroll-to-bottom button and the catch-up pill tick; unlocking his computer with Touch ID or Face ID gives the
  success or error tap (none when he cancels), and a finished pairing the success tap. Settings → Phone → Haptics (`phone.haptics`, on by default, also
  `bun life settings set phone.haptics false --said "<his words>"`) turns off every haptic Life's app makes;
  notifications, the iPhone's own controls and the Watch keep theirs.
- Toasts are small capsules of the bars' clear glass floating at the top, right under the header of the page in front, however
  tall it is (a chat's name, a tab's title and filters), over every tab and every page pushed on them; on another page they glide to its header, and the screen never moves for one. A long step is cut on one line, so the capsule keeps its shape as the steps change. Its glass forms as it settles into place, with a light tap of the haptics (the success tap
  for good news), and dissolves as it lifts off. Several stack, newest on top, three at most (older ones wait for room). A new one
  about the same thing changes the words in place. A swipe up or sideways puts one away; one about something still true
  then stays quiet until that ends. News goes by itself, its time stopped while a finger holds it or its second line is open.
- Out of reach, one toast says so for the whole app,
  over every tab and every page pushed on them, the thread included ("You're offline" when the phone
  has no network, "Your computer isn't answering" when it has one but Life doesn't answer, with "since 5:00 PM"). A tap
  shows what that means where he is: on the Life tab that Life can't send messages while his computer is offline
  ("Life can't send messages while your computer is offline. You'll still choose what to send."), how many of his
  answers wait ("2 answers wait for your computer. If anything changed, Life shows it again before closing it.") and
  "Nothing is lost."; on Messaging
  that chat changes wait for the computer. Once Life answers it reads "Back online" (with "· 1 sent" when his waiting
  answers went, or "Back · caught up" when they were dropped) for 4 s, then goes. A sheet covers it, so a Messaging
  sheet (forward, chat info, edited versions, Messaging's settings) repeats the notice inline at its top. On Messaging
  the marks are off: rows
  don't swipe and every menu entry, Mute's included, is greyed, while the chats he holds stay at full contrast to read
  and open; a network signed out on his Mac keeps its Life-only marks.
- Tell now: when waiting for him to open Life would cost him something he can still act on, Life writes one short
  message in the chat and it buzzes like an answer, up to half an hour late, also when his agents work only when asked.
  Under Only what I ask, his `quiet`, a
  sensitive subject or a muted chat it waits in the chat instead; in a busy moment it waits, but not past 3 hours before the chance
  closes. Once per thing, until its deadline or steps change. It never takes the place of the day's first message.
- An agent's card is open at once; when it buzzes follows his choice (`minInterruptImpact`) and what its asker
  asked (`push`):

  | Asked | Only what I ask | Urgent only | Life decides (default) |
  | --- | --- | --- | --- |
  | `now` | never | buzzes | buzzes |
  | `good_moment` | never | only near its deadline | at a good moment |
  | `none` | never | never | never |

  Under Only what I ask a card waits quietly in Life, even at its deadline. What he asked for still reaches him at every
  choice: his "interrupt", the follow-up to what he just did, his main session's cards, and a card that answers an ask of
  his ("tell me when the plumber replies"), at a good moment. Its agent names the ask (`answersAsk`); code finds it, in
  his own words, on that very work and not finished (`answeredAskProblemOf`), or refuses the card. An agent's Face ID
  check waits too, unless it follows what he just did. An agent whose card will wait is told so, with the ask it could
  name.

  News he asked for reaches him once, at every choice: by the card that brings it, or by the result in his thread. Work
  that ends with its card still open, finished or stopped without a result, leaves the news to that card; if the card can't notify him any more
  (withdrawn, expired), the thread does. A question, a failure and
  a result are three pieces of news, each told once. Work of no matter that keeps failing but stays open says so at once in the
  thread, whatever cards are open, even when its agent never got to start on the ask, and again only for a new ask, or if it fails after he acted or after it had worked; its cards and its result still come. A card whose result his thread already gave him never buzzes. An agent he starts
  through Ask Life is one he asked, by a tapped answer ("Yes, tell me when it's live") too: its result comes back to him as a plain message in his thread, with its notification.
  A Start tapped on a card owes no news.

  While Life is answering him, nothing else of Life's lands in the thread: a result, a notice or an agent's new card shows,
  with its notification, once that answer is done, 10 minutes at most. His reminders, and what would close within 10
  minutes, still come at once.

  Life's own pushes follow Only what I ask too: the card about an import it paused and a paired app's card wait quietly
  in Life (his "interrupt" still lets them through), and "Added to your calendar" and "Life update ready" are not sent.
  Exact alerts, answers in his thread, his Live Activity and the phone's own pendant alerts have their own switches or
  follow his ask, so they stay.

  An agent's new card always says which; one asked without it (his main session's, Life's own, an older card) counts as `now` within 12 hours of the deadline (`CARD_MAX_HOLD_HOURS`), else `none`. A meeting, a Focus,
  a call or his `batch` time makes a buzz wait, 12 hours at most for a busy moment; 3 hours before the deadline
  (`cardDeadlineMarginHours`) it buzzes anyway. His `quiet` stops it, even at the deadline, and its end releases it; his
  "interrupt" buzzes it at any level. Changing his choice or his words acts on cards already waiting. A sensitive
  subject never buzzes, nor a matter he marked not useful unless his "interrupt" covers it. What follows up on what he
  just did buzzes at once, unless its asker chose `none`. The choice never slows Life's own work (`workLevelOf`).
- Settings → Interruptions → Alerts and wording → Notification wording lets the owner change each push title and body independently, on a drawn
  lock screen: a tap opens that notification in place with its fields, Insert usual text (at the caret), Usual once he has his own words, and Done; the
  others dim, and a tap on one, or leaving the page, keeps this one's words first. The words shown are the ones really sent.
  Include `{original}` to keep the usual text inside a custom line. Remove a field to restore its default.
  The paired iPhone applies the wording after reading settings. Requests keep their actual question or draft.
  A custom draft title follows the recipient’s name. Requests without previews have separate fallback wording. If iOS skips the extension, the generic Apple alert still appears.
- A notification plays its own sound (a card's, a reminder's or one answer's), else its chat's, person's, network's or kind's (`phone.notificationSounds`), else the device's
  default. The owner asks Life for one in words, or picks one in Settings → Interruptions → Sounds (each kind, each messaging app, then who has their own; a tap plays it)
  or on the Sound row of a chat's info. "New sound" there opens an ask in his words. A silent notification stays silent, and a sound the phone can't get within 4 seconds
  (2 on Android) gives way to the default.
- A spoken ask has one notification: "heard" at once, then the answer, or what went wrong, in its place (his "Replace with
  answer", 17 Dec 2026). A failure's title is its reason's first sentence. A false wake, or work that stopped because its
  matter was closed, notifies nothing: its line stands in the chat (25 Dec 2026). Held open, the answer is whole and drawn as in the chat: its Markdown, a place (a tap opens Apple
  Maps), a phrase, people's names, a visual as its words, a question. Cards, pictures and settings are one
  line that opens Life. An answer that asks shows the question as its banner. One question with one pick has its 2 to 4
  answers as buttons, then Reply… when there is room (four answers: a line says his own words are in Life); several questions
  or several picks are read and answered in Life. A tapped answer goes without opening Life, and the notification says
  what is true: "Life has your answer", "Not sent yet" (it is kept and sent later), "That question is closed",
  "Life couldn’t finish this" or "You already answered in Life".
  A very long answer is cut at a paragraph and says "The rest is in Life.", its question kept. Once answered or failed
  it offers Reply… and Open Life, never Stop, even when the phone couldn't read the answer in time. Deleting the exchange takes its
  notification off his phones, and those of the asks it answered too. A tap on an exact alert opens the message it
  matched. "Open in Calendar" on an appointment Life can't read says why and offers to open Calendar.
- A card's notification, held open, gives its buttons to its options first (the recommended one first), then Reply…, then
  Later. What got no button is named in one line under it ("In Life: …"), and a card with several picks says "Pick several
  in Life".
- What waits on him (the owner, 23 Dec 2026). No page lists it: each thing reaches him where it belongs, and "what's
  waiting on me?" always gives the whole list.

  | What | Where he finds it |
  | --- | --- |
  | Broken setup | one line at the top of the chat, and its notification |
  | An agent's draft or decision, a sign-in, Face ID or payment it needs | its notification, the chat or matter it belongs to, and one row in the chat with Life at the time it was asked, until he answers |
  | His own steps | no card: Life brings up the few that matter; "what's open?" gives the rest |
  | Whose voice, who is this | the person's page, and "Who is this?" on the voices page in Settings |
  | Undo and Rate | the matter, or by asking Life |
  | An update, setup left to finish, what only works with less | Settings |

  The app's badge counts agents' questions and broken setup, never his own steps.
- Broken setup (the owner, 23 Dec 2026): when the AI, Full Disk Access, voice, Life's checking, a messaging network, Google,
  a source, the to-do list, Remember the screen, last night's work or the backup worked and stopped, and Life's own repair did not bring it back within 10 minutes, he gets one
  notification ("WhatsApp is signed out"; the backup's only after a day; on his computer when no phone can be told) and one line at the top of the chat until it works.
  A tap opens the fix. Several are one line, "2 things need you", which opens Settings. Fixed, the line says so with a tick
  and goes. No Later. Only a clear "it is broken" raises it and only a clear "it works", or turning it off, clears it: a
  read that failed, or one made offline, changes nothing. Never set up is not broken; what worked before Life first looked
  is, by what it left in memory. Several networks signed out at once are one notification that names them. Voice and
  Life's checking are mended on the computer, and say so: "Open Life on your computer". It writes nothing in the chat, so
  it never uses up Life's first message. With voice stopped no push can leave: the line says it alone. Out of reach keeps its own toast.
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

Settings opens on how Life is ("All good", else a card with the one thing that needs him), his pendant, phone and computer, and six areas as pictures: Interruptions, Automation (one real small task showing what is left for him to do), AI usage, Preferences, Privacy and Security. Interruptions and Automation each hold one choice in a glass selector, a picture of what it does (yesterday's real notifications, or an example always labelled Example), then his exceptions or instructions in his own words. The rest of an area is one level down in a place named for what it holds, its name and contents on its door: Alerts and wording, Agents and apps, Accounts and models, People and services, Text and messaging, Voices and words, Connection and setup. There a setting or a page is a tile that draws how it is now, its switch on it, two across and the odd one as wide as both; anything with no picture is a row under them. Alerts and wording draws Notification wording, Pendant alerts, the time before a deadline and Emails; Agents and apps draws the agents by their AI's marks, the four parts of automation as switches, then Default apps (to-do list, calendars, reminder, payment apps); People and services draws its three pages. "Changed by you" closes it while he changed something in that area: what each setting is now, how Life came struck through, and "Put back". "Ask for any change" floats on every page, hidden while a field on the page itself has the on-screen keyboard: his words go to Ask Life with the page as what was on screen, and typing in the shared composer searches settings in place. Focus the empty field for examples and All settings A to Z. Orange or red memory and disk indicators offer a sparkle menu to investigate or ask for help freeing space. Cleanup requires approval. A section of settings this version of the app doesn't know is a row of Computer → Connection and setup, so nothing Life adds is ever out of reach. Developer shows under Computer once he turns it on; search finds it either way. A page led by a picture (`PicturePage`) shows its selector, the picture it changes, then its choices, in one column on every phone.

What stopped working and needs him is one card with a red "!", in place of the title, and a red "!" on the one pendant, phone or computer it is about (`SettingsAlert`): Life doesn't work now (out of reach, Memory AI, Full Disk Access), then something is being lost (Backup, a signed-out messaging app, a full pendant), then any other computer step that broke. What was never set up is never red: it is a step of "Finish your setup" (`SetupProgress`), a calm card of its own with a ring, what the next step gives him and Continue, straight to that step. The rest waits on one line under the card and opens "Waiting for you", each row straight to its fix; alone, the line is the fix. Every button lands where that very thing is solved (`SettingsFix`, one table, tested). "Try again" opens a sheet (`ReachSheet`) with the phone, the broken line and the computer drawn, four things to check there and, only when Life has no web address yet, a line saying it needs one away from home. It connects by itself, and says it is up to date once the settings were read again. While the computer is out of reach, its page, Connection and setup and Computer setup say over what it last said that it is the last known. The same card leads the page of the phone or computer it is about (`OwnAlertCard`). A fix he opened, that worked and then broke within 7 days of his tap, says "The last fix didn’t hold." first, there and on its sheet, which then offers Send a problem report (`SettingsRepairs`, kept on this phone). A fix never reads as a first setup, and never opens a page saying the thing is on: the list and the computer's own step read one fact (`shared-setup-facts.ts`), and Backup's page says what stopped the last copy and what to do there. A window left open on the computer is said, with Continue. A computer step opens as a sheet that follows it (`SetupStepSheet`), and "I don't need this", there or at the foot of the page that solves a step (the interview's is in Computer setup), stops the offer on every phone (`setupSkipped`), its window open on the computer or not, with an Undo of that step alone; one that worked and then broke is red whatever was skipped. The interview is asked at the end of the chat with Life, under his last words. The steps are Life's one list (`setupSteps`); the phone answers for its own (Apple Health, notifications, location, the interview). ✕ on either card asks when to be reminded: tomorrow (the next morning), in a week, or never, with an Undo of that one alone. It is kept on this phone (`SettingsReminders`), changes no setting and brings the next one up. Tomorrow and a week also end once a read says the thing works, or is off by his choice, never because a check failed; never stays until he taps "Remind me" on the thing's own page, which always shows it. With everything left put away the title is "Nothing to do now". "All good" needs every answer: with a step the computer couldn't read, or a source or messaging app he uses that is down, it is "Unknown right now", with their names.

An automation level sets four settings at once and says what moved, with Undo; Life refuses an Undo when his settings changed since, and says so. His own mix of the four reads Custom.

Settings → Pendant → Voices and words → Voice recognition draws his voice: one ray for each sample his computer holds, around a round key. A clip that may be him plays from the key, the rays moving and its words lit as they are said; "That's me" adds a ray once his computer counts it, "Not me" only puts the clip away. The key opens a sheet that records one: it shows the lines to read, the rays follow the microphone, he stops after 10 seconds or more (it stops by itself at 20), hears it back, and only "Only my voice, save it" sends it to his computer. What his computer hasn't said reads Unknown, never zero. Under it: Hey Life, Speech to text, recording with the pendant and practising "Hey Life", both on Hey Life's own page. With no sample it says "Read a few lines, and Life knows you". Still under Reduce Motion.

The Pendant's other pages and sheets: the light guide draws one light large, blinking as the real one does, over a grid of every light of his model (both models to choose from while none is known); Speaker names shows three example lines named as his choice would name them, with each of its three switches under "Each part"; Custom words shows the newest word Life spells his way, each word to take out, and a field; a full pendant syncs in a sheet whose ring is its storage, emptying as his phone reports it. With no pendant paired, the Pendant page offers to pair one.

An instruction opens on its whole current wording, with the words he said under it where they differ (“remove that part”), then how Life understands it. Save changes it, Remove deletes it. An edit of a line Life acts on by code (a quiet time, an alert) goes to Ask Life, which reads the new words. Automation → Agents and apps → Earlier instructions shows earlier wording and asks before replacing the current version. An expired one restored without an end date stays active.

Ask Life can amend a preference, combine related wording or end it. An exception can live in the same paragraph as the general preference. Independent requests stay separate. An edit that races another change leaves the draft visible and asks for a refresh.

Structured settings open as fields, lists or named values. Save writes the whole value once; Life validates it before keeping it. Mail alerts take the sender and recipient together. Unknown voice settings show Unavailable until the voice server answers. Completed setup steps can be opened again on the computer.

A completed Ask Life reply rereads settings even when it is a replay. Forget disconnects the chosen connection without deleting recordings. Replacing an unreachable pendant asks again before the phone forgets it.

Before a rule closes matching open matters, the phone asks for destructive confirmation. This includes defaults and restored rules that stop tracking a topic or close matching open matters. Removing items or named values from structured settings asks before Save.

Preferences has the "Developer mode" switch. With it on, the pendant page offers "Off" beside the light levels, and Preferences and Settings → Computer → Connection and setup lead to Developer, which holds what helps build and test Life, not everyday use: agent timing, voice overrides,
Screen capture in composer (Current screen in the field's +), Pendant light off (dark on an Omi; a Limitless pendant
may keep a faint glow, asked with "Are you sure?" since people nearby can no longer tell it records) and the component
gallery; a debug build adds the raw capture dump (his picks of 19 Dec 2026).

Settings → Privacy opens on a map: the sources Life reads, his computer in the middle where everything is kept, and each company that receives something now, an AI account by its company's name, whatever he calls it. An account on OpenCode or Pi, which pass data on to any company he set, or on an AI the app doesn't know, keeps his own name for it. A company opens on what it gets, what it never gets and how long it keeps it. Every app, AI and company Settings names shows its own mark in its own colour on one quiet tile, grey when off, dimmed with a closed eye when hidden; only one the app doesn't know shows a letter. Up to 8 sources share a row of the map; more sit in even rows, and each column sends one line into the computer, from its last source and in its colour. Data sources has a tile per source with its state: on, off, hidden or in need of a fix. A source he turned off stays there while Life holds anything of it, read from Life's own copies (its archive, else memory's items), never the app he turned off. A source's sheet draws a line from it to Life while Life reads it, says what Life holds and since when, and turns it on or off, hides it or shows it again, behind "Are you sure?"; a messaging app that is signed out has one main button, "Sign in to Telegram". History, a sheet, says how far back Life reads ("The last 7 days" until he picks, what each night reads) on a bar he drags, with ranges and any date under it; nothing changes before he says yes. Hidden, Life keeps reading and archiving it, and his days, search, people, facts and matters leave it out (summaries about people and projects may still mention it). About you reads like an introduction: his name, who he is, his goals, his languages and what Life may keep, each opening its editor and asking for itself while empty; then a made-up page as Life would write it, a line of it for each switch that is on. Usage and diagnostics quotes one thing each switch sends, struck through while it is off. People and services holds Read receipts and typing (the other person's phone in one app's own look, showing what they see of him; a switch the app can't take now says so, and another app's refused switch is said with its name), Usage and diagnostics, and Other services.

Settings → Privacy → Connected Lives holds the people whose Life can ask his. Each is drawn the same way everywhere: two faces and a line. His phone stands in the line while Life asks him first, the line passes over it once Life answers directly, and a gap means paused or not connected. A Life's page has Ask me first or Answer directly, Instructions (while it answers directly), History, Pause and Disconnect, which asks first; the same controls stand on that person's own page, which offers "Connect your Lives" until theirs is connected. He sees only what his own Life answers, never what the other person set. Connecting makes an invite they scan or paste, which works once, for 5 minutes, and the page notices when it is used; from their invite he checks who it is, then picks how his Life answers. A new Life starts on Ask me first. History shows every question with its exact words and how it ended. In the chat, an answer Life gave directly is one quiet line, "Answered Maya's Life", that opens in place to what was asked and what Life said. An answer waiting for him is a card with Send answer across it, and Don't share and Later under it. "Never shared, whatever you choose: passwords, codes and payment details."

Settings → Security holds who can use Life and what opens with his face: the Hey Life voice check card ("Me saying 'Hey Life'" vs "Only my voice, every word"), Unlock from iPhone, Your Vault, Connected apps, and Changed by you.

Settings → Computer draws his computer as it is, awake, locked, asleep or unknown. On a Mac or Windows computer that is awake and unlocked, with "Screen on your phone" on, its real screen is in the drawn laptop (`ComputerStill`; on Windows via `life-screen.exe still`): a small picture on arrival, then about every 5 seconds, only while this page is the one in front of him; each fades in over the last ("Tap to use it from here"; "Getting its screen" until the first). When the next doesn't come, or the link drops, the last stays, dimmed: "Last seen at 09:32. Trying again." A tap on the laptop opens See my computer, which Settings' search also finds. Locked it draws a lock and shows no picture, asleep a black screen ("Wake it at the computer."). While the switch is off its screen offers "See its screen", over "Tap to see it, and tap and type from here", which turns it on, and without the computer's permission "Finish setup", which opens that step there. Nothing of Life's shows on the computer for it. Between those keys and the rows, the computer's processor, memory and disk are drawn as the parts themselves, filling as they are used, each with its percent and a word or the space free; orange and red say it in words too ("Working hard" or "Overloaded", "Getting full" or "Almost full"), a reading it lacks is an empty part with "Unknown", and nothing shows while it is asleep. It is nothing to tap, sends no notification and raises no card. Under the picture are Unlock and Sleep now (`sleep_host`, his phone alone) behind "Put your computer to sleep?", since a sleeping computer wakes only where it is. Unlock is drawn in every state, with what it waits for under it ("Tap to turn on", "Type it again", "Needs Touch ID or Face ID", "Not tried yet", "When locked", "Finish setup"). Set up in its sheet, the password typed once is kept on the phone behind Touch ID or Face ID. On a locked computer a tap asks Touch ID or Face ID, then the key leaves the button for the drawn lock ("Unlocking…", "Still unlocking…"), which opens only on the computer's own answer; when it doesn't, the key comes home and one sentence with one way on stands in the two keys' place. "Your password may still be typed there" is a red card that stays until a try clears the field. With Reduce Motion nothing travels. See my computer covers the app with his computer's screen (`ComputerScreenPage`), its Close top right, Type (Done while typing) and the displays (when there are several) at the foot. A tap clicks at once, a second one double clicks, two fingers scroll or tap for the other click, a held finger drags, a pinch zooms his own view; with the keyboard up, a bar adds ⌘ ⌥ ⌃ ⇧ (held for the next key or click), esc, tab and the arrows. It stays lit while shown. Leaving the app ends it. While "Screen on your phone" is off it says "See my computer is off", with Turn it on. When it ended, one line says why with the one thing to do: Try again, and without the computer's screen permission Set up on your computer beside it; a locked one says "Unlock it at the computer to see its screen."; when the computer no longer knows this phone, Pair again opens Pair over it, and closing that comes back here; without Accessibility he sees the screen and a line says how to allow taps, with Set up, which opens that step, while the computer says it is still to do, else Try again. A Windows computer's bar has Ctrl, Alt, Shift and ⊞; while what is in front runs as administrator a line says Windows lets it be used only at the computer; one with no HEVC encoder says it needs graphics that can make HEVC video. It opens again by itself only when its token ran out. On the Mac, an iPhone sign with "Your iPhone is watching this computer" and Stop is in the menu bar for as long; on Windows an iPhone icon by the clock, announced once, and Windows' own border around the display. Computer sleep holds Keep awake and Keep awake while agents work; Backup and Updates open as sheets. Connection and setup is a page of picture tiles, each drawn from how it is now: Connection (its line broken while there is no link), Computer setup (a dot for each step that finishes at the computer, its permissions included, those left large), and the switches Unlock from iPhone, Screen on your phone and Open at login, each on its own tile; Developer once it is shown. Under them: a step a switch still waits for, the Unlock row with where it stands (`UnlockSetupRow`, which opens its sheet), any setting with no picture, and Defaults. Computer setup draws a ring with one tick per step, then what is left with its button, what he skipped, what Life can't read, and the done ones folded under their count. A switch that is on while its step at the computer isn't done says "Setup not finished", with that step under it, and Hey Life says when his voice isn't confirmed yet. New Macs sleep normally. From Keep Mac awake in the Mac menu or Computer sleep, plugged-in idle prevention needs no administrator. Only a laptop offers the separate closed-lid choice. Declining its administrator prompt leaves the earlier choice intact. Windows also leaves sleep unchanged on first run. Choose Keep awake later in Computer sleep.

Settings → Phone → Text and messaging is a page of picture tiles, each drawn from how it is now: Text size and spacing, Use Life from Siri, Permissions (what is missing, faint and in red words), Suggestions, Diagnostics, then under Messaging the networks and Chat filters. Text size and spacing changes an example answer drawn with his own text: he taps words or a gap in it, or picks one from a menu, and drags a slider; two fingers change the size. Each change shows at once and is sent when the finger lifts, and Undo takes back a whole one. Permissions says what each one gives him, what is missing first, asks for one iOS was never asked about in place, and sends him to iOS Settings only for what iOS changes there; what iOS won't tell, it says. In the Mac app it holds that Mac's own permissions, each opening its place in System Settings, and says the phone's are on the phone. Messaging networks lists what needs him first, each with its Sign in, then the ones he could add. Signing in is one stage (`NetworkSignIn`): a picture, one sentence, the steps and one button, whether it waits for him, for the network, failed or is done. Chat filters draws up to three chats each filter keeps out, struck through. Diagnostics draws the phone, the computer and the pendant with the line between them: whole, broken in red, or grey when the pendant is only resting or paused, which is no fault.

"Finish at your computer" (`FinishAtComputer`) is the one stage for what only the computer can finish: optional closed-lid wake, Backup and its screen. It draws the Life window to look for, with the words that window shows (`FinishWindow`, checked against the Mac app and Windows' setup page by `scripts/gates/finish-window.test.ts`): a Mac window, or on Windows the page in a browser, where only Backup ever waits. A computer that never said which it is gets a plain window with neither's marks. Under the window are the same three steps, in the same order whatever the computer does. A locked computer shows its lock, "Unlock your computer there"; one the phone can't reach shows a black screen and "No answer". "Open the window again" opens it there again. "Sleep as usual" picked in the Mac power window settles its stage at once: "It can sleep as usual". It reads again by itself while the window waits, up to an hour, and shows it done when the computer says so. Every "Finish on your computer" button opens it as a sheet, the window opening at once; Backup's sheet turns into it.

On either desktop, first setup offers screen access after the AI, and Settings later. Life asks one use at a time: "Find anything you saw" (its words, remembered), then "Use this computer from your phone". Each is one picture that shows it working (still under Reduce Motion), one sentence and one line on what stays private; its button turns that use on and asks only for the permission it still lacks. Not now turns off that use alone and goes to the next. What the system refused says what is lost in place of the privacy line, with Open again; on a Mac, Quit & Reopen comes back to the same use. A PC missing its language for reading text says so on the first use, with "Add French" (its own language), and setup goes on while Windows adds it. A computer set up before finds the step at Settings → Computer → Connection and setup → Computer setup.

"Remember the screen" is a switch of Settings → Computer on the phone and of this computer's panel in Life's window on it. Its line says how many windows Life read today, or what it still needs ("Needs Screen Recording", with Allow). A tap on it opens one level down, the same on each: his day as a line with a mark for each window; "Forget recent screen", where picking a time shrinks the marks that would go and lists their titles before one Forget button, with "You can't undo this."; and the apps Life reads, where a tap excludes one or reads it again. Under them is what is always skipped, and that Safari's private windows can slip through.

An agent's card that needs his hands on the computer can offer "See my computer", which opens the computer's screen over the card; closing it returns to the card, still open.

When the computer's Life is too old to show its screen, share its clipboard or fill a card, the viewer says so in place with Open Updates. On iPhone Updates opens over the viewer, which waits under it; when Settings is already open beneath, the viewer closes and Updates opens there. On Android Back opens the screen again. What he tapped is never repeated by itself.

On iPhone, when a clipboard or card tap in the viewer doesn't work, the reason stands above the keys until he dismisses it, a later tap's answer replaces it or the screen closes.

While a shop's page is in his hands there (a shopping browser), "Fill card" stands beside the keyboard's button, cream: his check, then his card is in the page and the key says "Filled". Several cards: he picks one. None: "Add a card" opens, but when the phone couldn't read its cards the viewer says so. His own cancel says nothing. The card's own answer ("I paid") stays quiet until then. When Life can't tell a field, one line asks him to tap an empty field on the page, with Number, Expiry, Code and Name under it (only what the card has); each goes into the field he tapped. A card kept without its code says "Type the security code yourself". He presses Pay himself. Not in the Mac app, which keeps no cards.

Settings → Security → Connected apps lists what is paired with Life, one row per name with when it was last used, each pairing revoked after "Are you sure?". Connect an app is one stage (`ConnectAppStage`): without a web address, the way to get one on the computer; then "Get a code" (`mint_pairing_code`, his phone's token only), a fresh one-use 5-minute code for an ordinary app shown large with Copy, over the address Claude, ChatGPT or any MCP app adds (the connector's `/mcp`) and a bar that shrinks to its end. It reads again while the code waits: "Connected" only once the computer says this very code was used, "The code ran out" at its end, "A newer code was made" when another replaced it, "Too many wrong tries" once five wrong codes ended it, each with a new code one tap away. A copied code leaves the clipboard at its end. Under Privacy, "Privacy policy" opens Life's published page (`hostedbyme.app/privacy`) in the browser.

Turning Agent service, Backup or Connector off pauses the service and keeps its configuration. Turning it back on restores the same settings and connector origin. Backup can also be turned off before it was ever set up: that is his choice to go without one. Open at login follows the next successful status read without restarting the app.

Automation's Agents lists who works for him, those at work first, each on the mark of the AI it runs on, ringed while it is not stopped, with what it is on now. One opens over the page: its AI, model and thinking effort, and Stop, which asks first, or Start again.

In Memory AI and Agent AI, OpenRouter models marked “May keep a copy” explain whether the host may keep
any message to check for abuse or the host makes no promise. Choosing the model accepts this for memory and agents. If the
promise changes, Life stops using it and offers “Keep using it” or “Choose another”. When Life cannot check, it
tries again. Ask Life keeps interrupted questions for Continue.

Settings → AI usage shows how much is left of each AI in use as a bar, a mark across it where an even use would be by now with "Ahead of pace", "On pace" or "Under pace" under it (nothing when the limit's length, use or reset is unknown; ahead, the stretch past what is left is tinted and its words are bold, never red), which account stops what when it is used up, and an account with room to switch to. Which AI runs Life shows each account as a tile, its mark straight on it, with what is left; OpenRouter is always one of them, offering "Turn on" (asked first) while its runtime is off: one tap moves everything to it (Ask Life, agents and projects, with Undo when nothing separate is dropped), with its real model and thinking effort in two rows under the tiles. Different AI for one thing holds Ask Life's own AI and AI by project; Memory AI and When it runs out are rows under it. Memory AI is its own page: sliding shows what the AI is handed, what it keeps and its price, and nothing changes until "Use". An unknown share, price or retention reads Unknown, never zero or full. Spending limit is one step below. Accounts and models draws the rest as tiles (AI accounts, Backup AI, Spending limit, Models and effort, AI by project, History AI, Search by meaning), with Limits as a row under them. Each limit is a bar he drags from where it stands, kept when he lets go; its name opens the exact number, what it means in money and Life's usual one. Backup AI shows who carries on with Ask Life when his usual AI is used up, says his other agents and memory never use it, and opens the computer to choose it. Models and effort shows each account with the model and effort it starts with. AI by project shows each area or project with an AI of its own as a room: the AIs that may see its work, the one that starts it ringed, those left out beside it; letting another AI in asks first. Account emails never appear, memory quota stays separate from agent limits, and memory never falls back automatically. AI accounts on Mac and Windows opens with the same overview in words. When Ask Life cannot start before calling a model, the thread shows fixed plain wording and one next action (AI usage, AI accounts on your computer, or Sign in on your computer); Continue is offered only for a usage limit or a temporary provider-check failure.

## Plugin chat

The model menu shows the enabled plugin’s name under **Change model**. Models appear by readable name with quiet build detail and variant choices rather than raw ids. A tap on the model’s name at the top opens it in place, as in the main thread: what is left with the plugin’s host, a bar that is full at the last top-up, and Change model. A host that doesn’t say what is left shows no bar. The first message fixes whether the chat includes recent exchanges, receives situation updates and can look things up in Life. Lookup includes situation updates. The owner can change models between replies, dictate, and attach up to 10 files (pictures on models that accept them, UTF-8 text files and readable PDFs, up to 10 MB each and 40 MB together, within 120,000 characters total). While a reply is under way before its words start, the thread shows the same step line as Ask Life. Try again on a failed message with files reuses its stored text and attachments without uploading them again. Back offers **Delete** or **Keep** when there are messages. Closing the app keeps the chat. A disabled or replaced plugin leaves the conversation readable and deletable. Deletion hides the words immediately and stays pending until the computer finishes purging the thread, sessions and attached files.
