# Product: The phone — feedback, toasts, and notifications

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
  On Android, Backup shows the loss of connection below **Show backup key**. The connection toast waits until
  the owner leaves Backup, keeping that notice clear of the key and **Copy**.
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
