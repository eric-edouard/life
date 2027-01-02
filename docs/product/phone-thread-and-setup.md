# Product: The phone — thread, widgets, unlock, and setup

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
- The Home Screen widget (small, medium, large; `apps/ios/Widgets/HomeWidget.swift` on iPhone and `apps/android/app/src/main/kotlin/com/ericedouard/life/home/HomeWidget.kt` on Android, [design](../design/2026-12-23-widgets/README.md))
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
  his computer; on a weak connection it falls back to a fresh picture about every second, and nothing says so.
  When Life found the page's own address and it opens as well with nothing of Life's (`checkoutUrl`), "Open checkout"
  opens it in his own browser instead (his yes of 2 Jan 2027): on iPhone the system's Safari sheet over the card, on
  Android a browser sheet over most of the screen, on a Mac his browser. Closing it answers nothing. When guest cookies
  alone rebuild the basket (`inAppCheckout`), "Open checkout" on his phone opens a clean, isolated in-app checkout view
  seeded with those guest cookies over the Mac link (with "Open in Safari" / "Open in Chrome", 3-D Secure popup support,
  and "I paid"), while the Mac app opens the computer's page directly. Under both, a quiet "Open on computer instead"
  opens the page on his computer.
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
- See the [onboarding grid](../onboarding.md) for the order, platform differences, skipped paths and gaps.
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
