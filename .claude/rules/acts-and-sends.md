---
paths:
  - "apps/server/src/memory/owner-requests/**"
  - "apps/server/src/memory/needs-owner/**"
  - "apps/server/src/sources/**"
  - "apps/server/src/voice-server/**"
  - "apps/server/src/phone-push/**"
  - "apps/server/src/todo-list/**"
  - "apps/server/src/host/acts/**"
  - "apps/server/src/host/owner-requests/**"
  - "apps/server/src/host/open-requests/**"
  - "apps/server/src/host/site-sign-in/**"
  - "apps/server/src/host/messaging/**"
  - "apps/server/src/host/bridges/**"
  - "apps/server/src/host/http/**"
  - "apps/server/src/host/artifacts/**"
  - "apps/server/src/host/connector/**"
  - "apps/server/src/host/outputs/**"
  - "apps/server/src/host/commands/chat-marks-command.ts"
  - "apps/server/src/host/commands/chat-sync-command.ts"
  - "apps/server/src/host/commands/computer-*.ts"
  - "apps/server/src/host/commands/grants-command.ts"
  - "apps/server/src/host/commands/imessage-automation-command.ts"
---

# What Life writes and sends, and the connector

`docs/tasks.md` ("The only sends", "The connector") and `docs/SECURITY.md` ("What leaves the Mac") are the reference;
`scripts/gates/imports.test.ts` checks the one send path and the one to-do writer.

## Only the owner writes `truth/`

Himself, or by his own words through one writer, `changeDirectoryEntry`, which runs `bun life validate`'s checks
first, one change at a time across processes (`oneAtATimeAcross`). Its doors:

- the connector's `change_directory_entry`, his app's taps included (a project's status, a picture: `said` is the
  tap's words or the line he tapped)
- his token's `answer_request_for_owner`: a new person or organization he names answering a request, when no one holds that name
  (`addDirectoryEntryByHisWord`, life#721), and his Yes on an at organization card
  (`addOrganizationPersonByHisWord`, life#874)
- the main session's `change_directory_entry` on an active owner turn (`hisWordsIn`), or a worker's on his words handed to its work (`toldWordsOf`)
- `bun life change-directory-entry '<json>'`, run by his own sessions on his words, never by another registered agent (a
  CLI and send-guard refusal via `OWNER_WRITES`).

It removes a goal, or a project nothing in `truth/` names and no open matter is filed under. His words are kept in
the commit and `owner-changes.jsonl`, never told-life: a directory change is no fact for the night to act on. The
main session's `said` is a verbatim quote (`hisWordsIn` `quote`), and each write leaves its write receipt (glossary).

A person's phone, WhatsApp number or mail such a change adds is saved in his Mac's Contacts too (`saveInContacts`,
`host/acts/save-in-contacts.ts`; his yes of 31 Dec 2026), never his own entry's or an organization's. The permissions
helper picks the card and only adds: nothing when a card holds it, else on the card holding another handle they already
had, else on the one card of their whole name (two words or more), else on a new card. No field or card is edited or
removed, it never holds or undoes the directory change, and the receipt says how it went.

Models return JSON that zod validates; every quote is checked against its source (`memory/units/quote-check.ts`).

## Life acts in one place

- One to-do list backend per install (the `todoList` setting), changed through `changeTodoItem` alone, on his clear
  request or the auto-add permission. A missing feature is a capability (`can`), never a branch on the backend's name.
- Asks are his words handed to the agent, never acted on by Life. The agent service is the one agent built in (`AGENT_SERVICE_ID`):
  it applies his asks that name a change (`after.agentChange`) in code (`docs/tasks.md`).
- His calendar: Life's own events only, the Past calendar and the appointments it reads
  (`docs/tasks.md`, "Appointments"). They are its reading, never an action on anyone's words: nothing is sent,
  accepted or booked; never guests or mail. One he deletes, or removes with `remove_or_restore_life_appointment` (his token, or the
  main session or a worker on his words), is never written again until his Undo. Its push carries an opaque id only.
  An event written from words he deletes is removed only when every message or fact it rests on went whole (never a
  cut), no other read of the meeting holds, and it reads exactly as Life would write it at the reading's own time
  (`readDeletedEvents`; his decision of 24 Dec 2026): edited, moved, confirmed or unsure, it stays. A plan clearly
  cancelled later in a chat (`memory-arrival-appointment.v4`, quote-checked against Life's upcoming `held` appointments;
  his go of 29 Dec 2026) removes only the event Life itself wrote (`lifeOutput=appointments` and `lifeAppointment`
  verified before writing `removed` and deleting), overridden by a newer owner Undo (`restored`).
- His reminders are Life's own (23 Dec 2026): set, changed, stopped and answered by the main session on his words (`change_reminder`),
  answered by his tap in either owner app (Undo included), rung by code (`agent-service.md`); one for an event or a good moment once a read-only turn judged it (a timed one may be skipped by one, on proof it is done) (`settle_reminder`, no other act). An item goes to Apple Reminders or Google Tasks
  only when he names that app or says "my list".
- An agent's calendar event: a card's one `event` need, written once when he picks its `adds` option
  alone (`answer_request_for_owner`, his token only: `addEventByHisWord`, `host/owner-requests/owner-request-event-calendar.ts`), never retried, marked
  `lifeOutput=decision` so no sync rewrites it. His Undo of that answer (his token only) removes it from the calendar its
  `added` line names, and nothing else (`removeEventByHisWord`). Only Life's own reading may add unasked (its sureness);
  an agent's event always asks.
- An agent's sign-in card: a card's one `signin` need with its one `signsIn` option, answered only by his card's own
  sign-in form or a matched 1Password login he tapped once the site shows him signed in (`signInByHisWord`, `signInWithOnePasswordByHisWord`, `host/site-sign-in/sign-in-by-his-word.ts`, Life's
  sign-in browser `signInOnSite`), never through `answer_request_for_owner`, and taking no words (no password in a `note`, Later's included); not asked until Life can sign in on this Mac
  (`canSignInNow`), and only by a worker on its own assignment (`SIGN_IN_IS_A_WORKERS`: the main session, his token and a paired agent are refused, since no one else is woken by his sign-in or can use it; his form and 1Password routes are refused too on a card no assignment asked). Matched 1Password logins (`POST /sign-in/matches`, `POST /sign-in/1password`) read the open card's exact HTTPS origin on the server, run his `op` CLI (>= 2.18) in a clean throwaway environment, check connection generation before the browser starts, when it returns, and after a code step (Disconnect or a new Connect closes every 1Password-started session), and write nothing to 1Password. When he turns on "Sign in without asking" (`POST /vault/1password/auto-sign-in`, owner apps only, off by default, never reachable by `change_setting` or any agent), Life may answer a worker's new read-only `signin` card automatically (`signInAutomatically`, `POST /sign-in/auto` on loopback only, `via: "auto"`): one attempt per card, one-time session (never "Stay signed in"), requiring a live in-process full-power turn with empty `steeredFacts` and every `turn_input` event passing `isHisOwn` (or no events on a `deadline` wake for work the owner opened), no `signInRefusalFor`, and exactly one 1Password login on that exact origin carrying its own username (matching `card.account` when named); `codeNeeded` and `captchaNeeded` wait on the card, `approvalNeeded` and failures leave the card open, and switching off bumps its own generation counter and closes in-progress automatic sessions without touching owner-tapped sign-ins. Signed in, the asking worker reads that site (`read_signed_in_site`: its pages by GET, one file at a time; a file it links or redirects to on another address by the name Life gives that link, never an address, and without his sign-in: his yes of 31 Dec 2026, `host/site-sign-in/file-elsewhere.ts`) and, only when the stored card's `signin` need explicitly granted `interactive: true` (the owner's ruling of 25 Dec 2026), runs bounded same-origin actions (`act_on_signed_in_site`: click, non-password type, select, Enter/Escape/Tab), within its own turn on that card's assignment at full power, for 30 minutes at most; his Undo closes it at any time. His decline (any other answer) refuses later sign-in cards to that site for that task, whoever
  asks (a worker, a paired agent, the main session), until his Undo (`signInRefusalFor`, `memory/owner-requests/sign-in-refusals.ts`).
  For a worker checking one HTTPS origin, `read_signed_in_site` with `checkKept` alone reports whether a session was saved. It does not visit the site or prove the session still works. Use `open` to read the page. Stop on a decline, lockout or account mismatch.
- Only the paired phone over the Mac link can answer `pays` (`POST /purchase`, `payByHisWord`). One full-power worker's own guest checkout, one current version, one durable answer and attempt before any card entry, at most one click. Bank checks stay with the owner. A hand-over records the seller without an amount before showing the window. Only the owner apps can settle an uncertain attempt on its assignment's `purchaseReport` options. See the approved purchases plan, sections 5–7.
- Encryption is the administrator runner’s second caller. Only the paired owner phone can start the move with `POST /storage/encryption`; it or this Mac’s window can delete the original. The phone checks the owner, then sends the password over the Mac link only. Under the admin lock Life checks it, adds the fixed fstab line for the verified volume and drops the password. On a Mac encrypted from its first launch (no approval: its folder was empty) the same tap only adds that line. Life’s one offer of each opens Settings. No answer or agent starts a move or deletes the original. Deletion needs a separate confirmed tap and the checks in `docs/SECURITY.md`.
- An admin command (the Vault plan's section 4, his yes of 23 Dec 2026): a card's one `admin` need with its one
  `runsAdmin` option, asked only by a worker on its own assignment at full power, on a Mac whose account is an
  administrator with a paired phone and no other step before sudo's password (`adminRunProblem`). Answered only by his
  phone's `POST /admin/run` over the Mac link (`runAdminByHisWord`), never `answer_request_for_owner`, and taking no
  words. The card, its deadline, assignment, command and the files it uses are checked again before the password's check
  and right before the run; it runs once, never retried, one at a time, and Life never kills it. How it ended is one
  `ran` line, which wakes the worker (not his answer); ten minutes with none reads "No result yet". Undo is refused once
  answered. `run-admin-command.ts` is the only place Life runs sudo with a password.
- An access card's "I'm at my Mac": his pick of its `looks` option (his token only: `lookAtMac`,
  `host/owner-requests/done-seen.ts`) shows the next step not done on his own Mac, its permission prompt or its System Settings pane,
  through the permissions helper; nothing leaves the Mac.
- His Undo of a sent draft (`undoAnswer`, his token only) deletes it only where the chat itself allows a
  delete for everyone (`deleteLineOf`, never a table of Life's).
- His chat marks (`change_local_chat_state`, his token only): Life-only state of a chat, person or network, and his
  chat filters (`filter`, a scope alone, his words), written by `changeLocalChatState` alone, never the
  network's own marks and never memory. Its four doors: his tap in his app (the
  connector), his words at Ask Life (the main session's agent tool server, `said`), a registered worker quoting his
  words handed from his thread (`toldWordsOf`, logged as `from: "agent"`, his
  ruling of 28 Dec 2026) and `bun life chat-marks '<change>' --said '…'` (`bun life chat-marks show` reads them;
  `host/commands/chat-marks-command.ts`, one of `OWNER_WRITES`: never a registered agent); each mark one action-log line naming the
  app or his words.
- Whose voice is his: setup's "That's me" on a clip he played (`confirmOwnerVoice`, `life voice owner-confirm`, one of
  `OWNER_WRITES`: never an agent, which could save another person's voice as his) or his iPhone app. Finding and
  playing clips save nothing. On a refused wake in the thread that answer goes as `ask_life` `confirmVoice` and also runs its request (30 Dec 2026).
- Unlocking his Mac (his yes of 23 Dec 2026; `plan/2026-12-23-unlock-options.md`, `plan/2026-12-25-unlock-daemon.md`): `POST /unlock/start` starts
  `life-unlock`, which checks the lock screen and answers with a key made for this try; Touch ID or Face ID on the phone opens the
  kept password, which goes sealed to that key in `POST /unlock/finish`; the helper types it, submits once and says how it
  ended. When `host.unlockFromPhone` is on, Life.app registers its embedded root `SMAppService.daemon` (`com.ericedouard.life.unlock`, `Contents/MacOS/Life --unlock-daemon`) to post `reveal` and `return` past Lock Screen Secure Event Input; the daemon never receives passwords and authenticates peer signature, active non-root console user and locked screen on every connection. One try at a time, never retried by code. Both routes take his paired phone app over the Mac link only
  (`isHisPhone`, `isOverMacLink`): an agent, the main session, a connected app and the web address are refused, and no
  tool, command or setting unlocks. Nothing of the password is stored or logged on the Mac; `host.unlockFromPhone` off
  only makes `start` refuse. `ask_owner_to_unlock_host` is a card that runs the same steps on his phone.
- Runtime approval continuation (`agentAccess: "ask"`, owner decision of 2 Jan 2027): `POST /requests/:id/continue` (`host/http/runtime-approval-routes.ts`, paired owner phone or Mac app only) and Windows local fallback `GET /approvals`, `POST /approvals/:id/answer`, `POST /approvals/:id/continue` (`host/windows/setup-server.ts`, loopback behind `localKey` + `isOwnOrigin`) answer or continue a `runtimeApproval` card. Continuation hops over loopback to `AGENT_TOOL_PORT` (`RUNTIME_APPROVAL_CONTINUE_PATH`) with `localKey()`, idempotently marks `runtime-approval-continued` on a lapsed or withdrawn `runtimeApproval` card, and resumes Ask Life or wakes the open worker assignment.
- A new phone's pairing code (his yes of 1 Jan 2027, "Build all of it"): `POST /phone/new-phone-code` (`host/http/new-phone-routes.ts`) gives
  his paired phone app the link its computer would show (`mintPhonePairLink`: one use, 5 minutes, in place of a live one), over the Mac link only.
  The phone asks Touch ID, Face ID or its passcode first, draws it, and never stores, logs or copies it; it goes as he leaves the app. An agent, the
  main session, the Mac app, a connected app and the web address are refused, and no tool makes one: `mint_pairing_code` stays ordinary apps only.
- His own hands on his computer (22 Dec 2026: "Full on, full disk access, full permission, screen recording,
  everything. They own their own machine."): what he taps and types on its screen from his phone is his act, a send he
  makes there included, never Life's. Only his phone's app (the `phone` claim) and only over the Mac link
  (`isOverMacLink`), into the one view it has open (`GET /computer-screen`, `POST /computer-screen/input`,
  `host/http/computer-screen-routes.ts`, `host/remote-control/computer-screen.ts`): each numbered batch once and in order, no
  view no input, every button let go at its end. Never an agent, the main session, a connector tool or another paired app;
  never while the computer is locked or his `host.screenOnPhone` is off. Nothing seen or typed is kept; each view is one
  `owner-changes.jsonl` line. An agent's card may offer it (`showsComputer`, 23 Dec 2026): his tap opens the view and
  answers nothing, so the card waits for his answer or its agent's withdrawal; a pick of it is refused. Settings → Computer
  shows a still of it (`GET /computer-screen/still`, same guards, no hands, no line), asked for only while that page is in front.
  "Fill card" on a handed-over browser turn (his picks of 31 Dec 2026 & 2 Jan 2027, `POST /browser-turn/card`, phone
  claim + Mac link alone, `platform/card-field.ts`) types his payment card into a headless browser of Life's an agent
  handed him (`life browser hand`, works even while the computer is locked), never one an agent still has: only fields
  the page names as a card's and he can see, or the one he tapped. Life never presses Pay, and no value comes back or is
  kept.
  Isolated in-app checkout handoff (`POST /browser-turn/handoff`, phone claim + Mac link alone, `owner-browser-turns.ts`
  and `browser-sessions.ts`) exports only the current public `https:` address and sanitized guest cookies (never a
  sign-in, CAPTCHA, `purchase`, or `checkoutUrl` card) of an open `mode: "page"` `inAppCheckout: true` browser into a
  non-persistent, zero-JS in-app WebView on his phone while keeping the computer browser held and locked out from agents.
- His read receipts and typing, only on networks he switched on (`messaging.readReceipts`, `messaging.typing`, off by
  default, each default in the settings schema alone), through his chat acts below.
- An option his app carries out itself (an app act: a plain answer to it is refused in `pickProblemOf`) joins `APP_ACTS` (`host/open-requests/card-for-app.ts`) and both apps' `carriesOut` lists in the PR that adds it, never `BEFORE_THE_LIST`. A read that hands his app an open card's options passes it through `cardForApp`, before its `version`. Its refusal says what to do next.

## His chat acts

`act_in_chat` (`actInChatByHisWord`, `host/messaging/chat-acts.ts`), content-free, on his tap only, from his paired phone or Mac app (`isOwnersApp`): never an agent, the main session, nor another client on his token.

- `unreact`: removes his own reaction of that key, only one not already removed.
- `unsend`: deletes one of his own messages for everyone, with `confirmed` (the phone's sheet named the window), within
  the chat's own window (`takes(chat).unsend`; iMessage's 2 minutes, `unsendLine`). His Undo of a sent card stays
  `undoAnswer`'s, refused on a reaction or edit card.
- `read`: moves Life's read point (`readInLifeThrough`) in the same call, and sends his receipt only while his switch for
  that network is on and the chat takes one (`takes(chat).readReceipts`).
- `typing`: his typing on or off, only while his switch is on and the chat takes it; a renewal is not an action-log
  line.
- Each act is one call of its send path (`unreact`, `unsend`, `markRead`, `typing`, `scripts/gates/imports.test.ts` pins the
  callers); `not done:` is refused, `may have happened:` unsure, never retried.
- His account's joins to bridged rooms take two paths through one function (`joinRoom`, `sources/matrix/matrix-homeserver.ts`):
  a card's send joins its one room, and `chat-sync` (`host/messaging/chat-sync.ts`) joins his other invited portals once
  `portal-joins.json` says the one-room join proof passed (`passedAt`, no `failedWhy`; `host/bridges/portal-joins.ts`). On a fresh
  install (`passedAt === null` and `failedWhy === null`), `chat-sync` runs the one-room join proof itself on the first invited
  claimed portal, recording pass or fail via `recordPortalJoinProof` and healing bridges (re-checking `portal-joins.json` before
  recording pass so a concurrent `--fail` always wins). A `--fail` or failed automatic proof closes the gate and turns double
  puppeting off everywhere until explicitly passed by hand (`bun life chat-sync join-proof` or `double-puppet`). Once open,
  portals join one at a time, 12 s apart (the homeserver refuses joins sent together), and a failed
  join by `chat-sync` is skipped by code for that room alone: not retried while it is still an invite (a restart tries it once
  more), the gate and double puppeting left as they are. `scripts/gates/imports.test.ts` pins both callers.
- Double puppeting is a join too, per network (`bridgeConfigOf`, `host/bridges/bridges.ts`): a bridge's config carries the
  one double-puppet registration's token (`SECRETS.doublePuppet`) only while that gate is open **and** lists the network
  in `doublePuppet` (LinkedIn first, then one network at a time by `bun life chat-sync double-puppet <network>`); else
  the next heal removes it, and with no network listed the registration leaves the homeserver. On a Mac the running
  Life applies a change made by hand within seconds (`applyPortalJoins`, `watch.bridges`), a `--fail` after a heal that stopped partway included; on Windows the
  command heals at once.

## Life sends only a card's draft

His decision: exactly as shown, on his answer to its outgoing option, into the one chat named, once.

- Through Life's own bridges (a new 1:1 WhatsApp chat by its number), Messages.app for iMessage (a new 1:1 chat by its full number or mail address, by iMessage alone, never SMS: his yes of 31 Dec 2026; reply, reaction, edit and
  unsend only through iMessage automation after its live test; never mention), or, for mail, `gog gmail send` from a Google address (`sources/mail/gmail-send.ts`) and Mail.app from any other account it has (his yes of 31 Dec 2026; `sources/mail/mail-app-send.ts`: plain text, read back before it goes, confirmed by the copy Mail files); never reply-all, a quote, a signature or tracking.
  GitHub left: no card's draft goes there.
- A draft is text, files (any number and size its network takes, sent in order; life#2215; a chat's limit is said before his phone uploads one, `readChatRefusal`) or a reaction, with its reply target and mentions (`memory/asks/draft.ts`): an `@name` is all he sees of who it notifies, so it is refused unless it starts the name of its `sender`, known by more than a guess, or is another of theirs, and is no part of the name of another writer there Life can place (`mentionProblemOf`). The chat is resolved
  when the card is asked (refused unless exactly one) and what he sees is stamped; the send reads only that stored
  line, and each file is copied to the send's own folder (`memory/owner-requests/send-files.ts`); that copy must hash to
  its digest or nothing goes, and it is what goes.
- A draft to copy (life#2088): when its send path is blocked when asked (its bridge isn't on this Mac), or holds no room for a chat named by its key, a text draft
  is still stored, its chat read from the archive alone, with `sendBlocked`; Life never sends it (`isSendable`) and its
  card has no outgoing option (`outgoingProblemOf`). He copies it and sends it himself.
- A bridged chat whose homeserver was made again is drafted into by the room it is in now, only on proof (`roomsNowOf`,
  `sources/bridges/bridged-rooms.ts`): someone else's message, same instant, sender and words, in a chat of the same name, and one room that fits. Never by name or person alone.
- What a chat takes comes from its bridge's room features (`com.beeper.room_features`), never a table of Life's or a
  branch on a network's name; checked when asked and again before the send.
- It sends only on his pick of that option alone through `answer_request_for_owner` with his app's token (never a paired agent, a
  session's command or the agent service), by `answerSubmittedRequest` alone, or on his explicit ask (below). Never on silence, never with his words added, never
  retried: `not sent:` opens the card again for his new answer, and its row and page say so with Try again on every device
  (`notSent`, `failedSend`); `may have gone:` stays answered.
- Send on his ask (his ruling of 21 Dec 2026, "let's make use judgment the default and ship it"): the main session alone
  (Ask Life, Hey Life, Siri), on an active owner turn, may ask its own card with `sendNow`, `said` quoting his words of
  that very turn (`hisWordsOfThisTurn`: no earlier ask, no fallback). The card is delivered silently and its one plain
  outgoing option answered at once through the same door (`sendCardOnHisAsk`, `host/owner-requests/send-on-his-ask.ts`,
  `answerWithResult` with `via: "ask"`), so every check below still holds. It stays open for his Send when the chat's person can't be told or is only guessed (`draftPersonOf`), it is a mail with `cc`, or his
  `ask-before-send` ("Always ask before sending") decides over his `send-on-ask` ("Send when I ask") on its person, chat,
  channel, matter or everything (`effectOf`). It stays open too when the "Hey Life" request it quotes closed because he
  turned to something else (`sendHoldOf`): a "don't" said after a close never reaches Life. Read until `send-started`, so a
  late mark still holds it. A request that ended on quiet, and a new ask of his to send it, go at once. With neither line the model judges (the default he chose).
  A full-power worker may also use `sendNow` (`sendCardOnStandingGrant`, `via: "standing"` with `grant: ins_…`, his ruling
  of 31 Dec 2026) only when all six hold in code (and again at `send-started` via `heldNow`): a live `send-on-schedule`
  instruction (set only by the main session on his typed or spoken words of that very turn, or his own app; `about` one
  `matter:<id>`, `into: {channel, chat}`, required `until` <= 365 days; in `SEND_CONTROLS` so workers cannot set, widen
  or renew it) matches its assignment's matter and exact resolved channel and chat; the turn's `cause` is `"deadline"`
  at full power with zero `event` rows in `turn_input` and zero sibling wakes steered in; nothing was already sent under
  that grant in that turn (read from stored lines); a plain new text message (no file, `cc`, edit, reaction, forward or
  mention); no `ask-before-send` in force on that person, chat, channel, matter or everything (evaluated on its own pair,
  independently of the grant); and everything `sendNowProblemOf` refuses (including someone writing since). Otherwise the
  card stays open for his Send with the reason. One such a grant covers has its push held a minute from its own append while it goes
  (`STANDING_SEND`; any other is asked like every worker's card), so one left open or `not sent:` reaches him by the gate, at Only what I ask and under his `quiet` too. Each sent one stays in his thread with Undo and is told once, a line and
  one quiet opaque `thread.answered` push, by the answers' poll from its stored outcome (`tellStandingSend`; `may have gone:` says so).
  Words that would hold a `sendNow` (`sendHoldOf`: unconfirmed, live voice, turned away, deleted since) set no permission. Readers, paired apps and the connector have no `sendNow`. Words he only tapped
  (a question's answer, an offer, a face) are Life's own: they carry no `sendNow`, no `delete_from_memory`, no published
  page and no update of Life, in that turn or a later one, tapped again, continued or answered on another phone
  (`isTapped`, `isQuestionAskKey`: the key says so for good). A deletion always quotes words he wrote or spoke (`consentIn`).
- Draft bubbles go one by one, 1 s apart, the chat of a checked send checked again (its archive freshened first) before each after the
  first (`sendBubbles`, `memory/owner-requests/draft-send-parts.ts`); each bubble its own send id. Stopped after some went, the card
  stays answered (`may have gone:`) and, when the rest surely did not go, `sendOnAnswer` asks a remainder card
  holding only the unsent bubbles; none when the next may have gone.
- Scheduled sends (`Ask.sendAt`, his ruling of 31 Dec 2026): a card with a future `sendAt` (at most 365 days ahead, only beside a `draft`, never with `replacesMessage`, `reviewFiles`, or `cc` under `sendNow`; part of `cardVersion`) is approved into state `scheduled` (`send-scheduled`, never `answered` early). Owner apps alone may cancel (`unschedule: true`, `send-unscheduled`) or send now (`sendAtOnce: true`); his hand edit keeps it scheduled on the edited draft. The agent service's code-only tick phase (`scheduled_sends`, `host/owner-requests/scheduled-sends.ts`, un-awaited) fires it once within `sendAt <= now < sendAt + 2 h` through `answerWithResult` with its approval's `via`, always chat-checked from approval (`isChatCheckedOf`), re-checking `draftVersion`, host takeover, and `ask-before-send` for `via: "ask"`. Past 2 h it appends one durable `not sent:` line and never retries; any failed scheduled send reopens the card and pushes once (opaque id only), even if silent, hand-edited, or previously pushed. Success is silent.
- His notification's Send (phone or Watch) is the same `answer_request_for_owner`; a card that asks who its recipient is has none. An open notification never changes card under him, and a tap iOS names for another card, or for other words, answers nothing and opens Life (`NotificationViewController`).
- His own words always send (his ruling, 27 Dec 2026). Whether a send checks that someone wrote in the chat since is
  `isChatCheckedOf`'s alone, for its first bubble and every later one. Unchecked: any edit of a sent message, a typed card,
  and from his paired phone alone a draft with bubbles in his words (`bubblesByOwner`) or one sent from its own chat
  (`_meta` `life/fromChat`, set at the tap; `sentFrom`). Checked: every other send (Home, a notification,
  the Watch, another client, `sendNow`), counted from the ask or the last message that stopped it.
- A Send, a Discard, his hand edit and his asked change stand when what he approves is unchanged (`isStaleVersion`: the first half of a
  draft card's `cardVersion`: words, files, destination, reply, `sendAt`, `blockedBy`, review files, the option's own marks), whatever else
  moved on the card; every other answer needs the whole. The version is always the stored card's (`agentQuestionVersionOf`), never the card as shown.
- A stopped card shows who wrote and what (`blockedBy`, part of its `cardVersion`): only a tap on the card that shows it
  sends ("Send anyway"), or Life changes it ("Update draft"). The Watch and notifications offer no Send on one.
- His own message in the chat withdraws the card (life#731); a reaction or edit, typed or an agent's, withdraws no
  other card and holds no chat (`isNewMessageDraft`).
- His typed card (glossary): what he types in a chat page is his own card, asked and answered only from an owner app (`isOwnersApp`) by the connector's `typed` part, delivered silent in the same append as its ask (never pushed, never
  among his open requests); a new-message typed card preempts an agent's pending card in that chat through the existing Send
  withdrawal, a reaction or edit never contests; it never waits on what the chat got since (`seenUpTo` is optional); one send per chat at a time (`oneAtATimePer`, the `send-started` line), until 5.5 minutes after the network took its
  last message (`TURN_AFTER_HANDED_MS`): a large file then waits for its own outcome while the next send goes. `bun life memory answer-request-for-owner`
  refuses a chat Send and any typed card.
- An edit of his own sent text (`replacesMessage`, within `takes(chat).edit`) requires his approval in an owner app every time. Agents may propose one, never send it directly. The original is shown and checked again at send. Only edits of that message compete.
- A forward (`forwards`, its text and files copied and stamped at ask) remains a typed card's draft.
- One draft per card: a batch card is not built (`docs/glossary.md`, "batch send"); a draft may be several bubbles into
  its one chat.
- Agents keep one open draft per chat between them (`memory/owner-requests/draft-contest.ts`, `docs/tasks.md`). No agent withdraws another's
  card (his own word does: his app, or the main session on his ask, `withdrawRequestForOwner`); a send his answer started holds its chat until it ends.
- Messages he asks for (22 Dec 2026, `plan/2026-12-22-asked-messages-and-standing-asks.md` A): a card of the main
  session's own tool caller (`mainSession`, never `asker === "owner"`: his other apps and the CLI keep the contest)
  waits on none, and withdraws every other asker's card into its chat in the same append, but one he edited or had
  changed (`isShapedByHim`, `contestOfMainSessionAsk`). Its own cards stay open side by side; `revises` replaces one. The same draft again in one
  turn is the first card and its outcome, never a second send (`askCardInTurn`). An agent's card never overtakes one he
  asked for before its deadline (`hisOpenCardsOf`), unless he shaped it, and a Send withdraws only what it replaces: of two
  messages of his, asked for or shaped, neither (`isReplacedBySendOf`).
- Life gives agents no send tool; their own tools are held to the card by instruction only (the send guard names no app or
  site). The main
  session's `sendNow` (above) is Life's own answer of its card, not a send tool. A session in his own app
  sends only this way too: it asks the card as `owner` and answers it once he approved the exact text in that chat,
  never by typing in another app.
- iMessage automation's live test (`proveAutomation`) sends only on his tap (the Mac's setup step, or the fix ask's
  "At my Mac" from an owner app, `isOwnersApp`), only into his note-to-self chat, a fixed text, every message unsent after (SECURITY.md S14), one test
  at a time on this Mac (a lock file); its rows leave memory by id (`testRows`, merged into the file as it is now, never
  dropped), and a test where nothing passed leaves the proof as it was.
- A file he approved leaves the Mac for its network (`docs/SECURITY.md`). Notifications go to him alone.
- Life's only other mail is the nightly report, from his own Google account to that same address (`mailNightlyReport`,
  `sources/mail/mail-nightly-report-send.ts`; his yes of 28 Dec 2026). `nightlyReportAccount` names an account, never a recipient; only his tap
  in a paired app sets it (`assertNightlyReportAccount`), anything else can only turn it off. The account is read afresh at each send,
  the report's day takes its one try on disk before Gmail has it (`reserveNightlyDelivery`), so no run, forced ones included, mails a day twice; an
  agent can't start a night (`OWNER_WRITES`). Its exact subject, from him to himself, keeps it out of
  memory (`isNightlyReportMail`).

## The connector

Never add a tool that sends or edits anything beyond this list (`docs/tasks.md`, "The connector"):

- reads; his corrections and fact-check answers; `save_owner_words_to_memory`; `submit_request_for_owner` (submitted directly with `shown`; an agent's mail draft warns first only when he recently emailed the recipients, overridden with `acknowledgeRecentMail: true`; refuses the internal `verifiesOwner` mark on both doors); `request_owner_face_id` (its write is one fixed confirmation card carrying `verifiesOwner`, 10-minute deadline, off by default and used only when he asked; waits up to ~50 s in a lock-free read loop; `verifiesOwner` is answered only from his paired phone app after Face ID, a fingerprint or the phone's own lock with `ownerVerified: true`); `ask_owner_to_unlock_host` (the owner's "go ahead, build it" of 21 Dec 2026: the same machinery, `requestOwnerFaceId` with its own fixed card, "Unlock your computer", whose Unlock option also carries the internal `unlocksHost` mark, refused on `submit_request_for_owner` like `verifiesOwner`; an agent, the main session or a connected app may ask; only his Touch ID or Face ID tap on his phone unlocks: his phone answers it only after its own biometrically authorized unlock, never inline in Ask Life; its result reads the lock screen again once he answered, or says why it couldn't be asked)
- `answer_request_for_owner`, his token only, through each kind's own writer: a draft's send, Hand over on a your move card (asks the
  agent service), `adds` (`addEventByHisWord`), an access card's `looks` (`lookAtMac`), `ends` and his Mark step done or Drop on a your move
  card (`endByHisWord`) and his Undo of it (`undoMoveEnd`: exactly what its `move-ended` line closed, while nothing moved since), a new directory entry, his hand edit of a draft (`editDraftByHand`: his
  words on the same card, every bubble he changed in one call, sent only on his later pick), his "Change something…" on a draft card (`askRevision`: his words to its asker,
  which may then ask a card that `revises` it, in its place)
- **A worker has the main session's shared writes** (his yes of 28 Dec 2026: no permission tiers between his agents),
  `revoke_paired_app` aside: it takes words typed in the current message, which a worker never holds. Each rests on `said`, a
  verbatim quote of an ask handed from his thread to that assignment (`toldWordsOf`): never `assignment.said`, another
  assignment's, a deleted ask's, tapped words for a deletion (`consent`), nor a pendant-press standing order for `consent` or
  `quote`. Each write (and public web page writes) waits until the worker read his newest words
  (`ACTS_ON_HIS_WORDS`). A worker never changes itself, the main session, a send control or his Approvals preference (`refuseSendControl`, including
  cascading deletions via `onPlanned`), and a `start` it asks never lands on itself (`startedBy`). A `reads` turn lists none of
  them. Sends are unchanged.
- `change_registered_agent`: his word, as an ask of the agent service
- `change_todo_item`; `correct_memory` with `matter`, his token only: `correctMatter` ticks its to-do items, removes
  them on Drop, unticks them on `matter-reopened`
- `remove_or_restore_life_appointment` (his token: Remove, Undo); `change_setting` (any setting on `SETTING_DEFINITIONS`, or `automationLevel` for its four at once, through
  the gate's one writer, `changeSetting` (`host/settings/settings-gate.ts`), which refuses a key off the list, a `typed` one on
  spoken words or through an agent and a `confirm` or `leaves`-widening one without his "Are you sure?"; his token, the
  main session, or a registered worker quoting the words he gave its assignment, never a paired agent app or an agent's shell, recorded in `owner-changes.jsonl` and undoable; his phone's own
  settings (`phone.*`) the same way, carried out by his phone from its next read). No phone setting gates a send
- `ask_life` (his token, over the door's loopback, keeping nothing but the files he attached, uploaded first by `POST /files`; with `stop: true` and `handed: { entry, kind }`, stops that entry's open handed work of that kind and returns `{ done, outcome, why }`; with `matter`, his words told by code to
  that matter's worker; with `wakeStart`, a "Hey Life" wake's words his phone sent, verbatim: the live words by his tap in its bubble, or by itself at his
  speech end only the words the paired computer verified as his (`POST /dictation/hey-life/verified`, the owner's rulings of 21 Dec 2026), asked once per wake, his phone only: the pendant's asks of
  what he said from that wake to that send then open no entry, and what he said after it is asked on its own; with `press`, his phone only, a pendant press's id, time and turns under its key `press:<id>`, beside `screen` alone); with `opened` alone, his phone only, his app opened on the thread (a cold launch or back from the background, his field and thread at rest: `LifeThread.opened`): writes at most one entry in his day (`ownerDayAt`: from his first opening or ask after a rest, not midnight),
  Life's first message (`speakFirstOnOpen`), prepared by a call with no tools (`prepareFirstMessage`), its records re-read
  first and refused when closed, deleted or changed since; no turn, no push, no act; with `reminder` alone, either owner app for Done,
  Later, Stop and Undo on one (`{id, revision, ring, answer}`, Later with `at` or `minutes`, an hour without; Undo with the `answeredAt` it saw, a newer answer never taken back), once, safe to repeat, no turn,
  answered with the reminder as it now stands; with `due` (a ring his phone sounded itself) it is first rung here if it
  was not; with `confirmVoice: { entry, start, end }` alone, his phone app only (`isHisPhone`): "That was me" on that refused wake, which teaches his voice and records its request once (`confirmRefusedWake`), answered `{ state, reason }`; with `ringing` alone, his phone only: which rings it holds and its push token, kept in `reminder-phones.json`, answered with the next ones to set (`reminder-ringing.ts`); no memory write, no turn, no send
- `change_directory_entry`; `delete_from_memory` (his own phone or Mac app, or the main session or a worker through the agent tool server on his words: preview, then the write on its digest; a connected assistant may preview, while its confirm submits a plain confirmation card answered only in his own phone or Mac app; an instruction by its `ins_…`; a saved line on his phone's token only). Plugin install/enable approvals and plugin action cards are answered only in his own phone or Mac app (`isOwnersApp`), never by a connected assistant or agent.
- `apply_owner_instruction` (his token, his screen's tap included, `via: "tap"`; or the main session or a worker through the agent tool server on his
  words), through `applyInstruction` alone, the one way in for every door (`bun life instructions` too)
- Messaging's reads, `read_chat_list`, `read_messaging_chat_page`, `read_message_versions`, `search_chat_messages`,
  `adapt_message_to_chat_language` and `read_voice_note_transcript` (his token:
  any of his apps, a model's connector included, never a paired agent; `docs/SECURITY.md`, "What leaves the Mac"; his registered
  agents have `search_chat_messages` and budgeted, redacted `read_chat_list` (never their `includeHidden`, excluded from
  narrow roles) and `read_calendar`), and
  `change_local_chat_state`, a write of Life-only state (`changeLocalChatState`, `host/messaging/chat-marks.ts`), his token, the main
  session or a registered worker through the agent tool server on his words (`bun life chat-marks` too), never a network; each mark one line in the action log
  naming the app that set it or his words
- `sleep_host` (his yes of 21 Dec 2026, "we should be able to put to sleep"): an owner app (`isOwnersApp`)
  with `confirmed`, never an agent, the main session or another paired app; lifts never sleep and puts his computer to
  sleep (`sleepHostNow`, `host/platform/never-sleep.ts`), one `owner-changes.jsonl` line; nothing else of the host
- `change_ai_account` (his yes of 22 Dec 2026, asking "Are you sure?" each time): an owner app (`isOwnersApp`) with `confirmed`, never an agent, the main session or another paired app; on the one account its `instanceId`
  names, uses one saved limit reset or lets the embedded T3 read its usage (`runAccountAct`, `t3-provider-setup.ts`,
  through `callProviderSetup`), or turns on T3's OpenRouter instance `pi` and no other (his ask of 24 Dec 2026; it runs on
  the key his computer's Pi holds, never Life's memory key), asked once and never retried: a lost answer is `unsure`, never a failure; a second tap is
  refused while one runs or once the count he saw changed; one `owner-changes.jsonl` line
- `act_in_chat` (his chat acts, above), `reconnect_messaging_network` (his decisions of 17, 19 & 23 Dec 2026: signs in to a messaging network that needs it, adding its bridge first where it isn't yet, through `reconnectMessagingNetwork`, `host/bridges/network-sign-in.ts`; phone-code, QR, 2FA password, LINE email/password + PIN, and non-persistent WebView cookie steps for Instagram, Messenger and LinkedIn; never accepts app keys, and installs nothing for a network that waits for them; never swaps a working login), `remove_messaging_network` (his yes of 29 Dec 2026: owner app only with `confirmed: true`, removes a bridged network's bridge files and config while keeping saved messages in the archive), `mint_pairing_code` (his yes of 17 Dec 2026: mints one fresh 5-minute, one-use
  ordinary-app pairing code via `mintPairingCode` in `host/connector/oauth.ts`, never phone authority, never an agent or another
  paired app), and `manage_connected_life` (Connected Lives invite, join, trust/instructions, pause/resume, and confirmed disconnect, `host/http/tools/peer-connector-tools.ts`), an owner app (`isOwnersApp`)
- `open_mac_setup_step` (his token, or the main session or a worker through the agent tool server on his words): opens one Mac step's pane on his Mac
  (`openMacSetupStep`, `host/setup/mac-steps.ts`) and changes nothing itself. What the step shows is his to see from afar: an agent he asks
  shows him a picture of that window in his own thread, the pairing QR code included ("You can get me the QR code and show it to me here", 1 Jan 2027),
  never opening the picture itself, using the code or showing it to anyone else; minting stays his app's alone. `revoke_paired_app` (his token after his "Are you
  sure?" tap, or the main session on his typed words): one paired app's tokens end at once (`revokePairedApp`,
  `host/connector/oauth-store.ts`); `change_design` (his token, or the main session or a worker on his words): a thread design basic
  (`designCatalogAt().change`). All three his yes of 9 Dec 2026, each also `bun life` (`settings mac-step`, `pair revoke`)
- An instruction claiming `via: "tap"` requires an owner app; his required `said` still names the words of the tap.
- Connector settings, design and Mac-step writes require his words unless an owner app proves a tap; only that token may confirm. Connector paired-app revocation requires confirmation from an owner app.
- **Keys, passwords and browser sign-ins are Mac steps only**: never taken from Ask Life's words, a connector argument or a phone field;
  they are entered on the Mac, where setup's helper verbs keep them (only `reconnect_messaging_network`, above, signs in to a messaging network from an owner app).
  Signing in to an AI account or Google from an owner app (his "Yes, to all" of 23 Dec 2026, `host/http/computer-sign-in-routes.ts`): either owner app, over the Mac link alone. The computer starts the sign-in (T3's own for an AI account, gog's two-step for Google) and gives the page's URL (`GET /computer-sign-in`, `POST /computer-sign-in/start`); the page opens on the phone, whose loopback listener takes one matching redirect (`SignInListener`, Kit) and sends it back (`POST /computer-sign-in/finish`, `/cancel`). One flow at a time, 10 minutes, used once, checked against the flow's own redirect and `state`; the address and its code are never logged or kept. No password crosses: he types it on the provider's page. Never a connector tool, never an agent.
  His Google accounts (his pick of 31 Dec 2026): either owner app, over the Mac link alone, lists them and removes one after its warning: its sign-in on this computer, then the settings kept on it (`host/setup/google-accounts.ts`). Never a connector tool, never an agent.
  GET and POST `/code-saves` serve encrypted explicit copies and their deletion IDs only to the paired phone and Mac apps. No tool or agent access.
  Backup from the phone (his "Yes, to all" of 23 Dec 2026, `host/http/backup-routes.ts`): his phone's app alone, over the Mac link alone, starts the backup in a cloud folder the computer offers and is told its key until it says it kept it (`GET /backup`, `POST /backup/start`, `POST /backup/key-saved`); never a connector tool, never an agent. Each phone he pairs is also told the recovery key by itself, over the same link, until that phone says it keeps it (`POST /recovery-key`).
  One exception (his ruling D1 of 17 Dec 2026): a sign-in card's own form in an owner app sends his login to `POST /sign-in` and a code he types to `POST /sign-in/code`. Life hands them to its sign-in browser for that card's site alone and keeps no password. When he explicitly opts into `staySignedIn: true`, the resulting browser profile is retained in an opaque per-account directory under `LIFE_STATE_DIR/browser-profiles/` (listed via `GET /sign-in/sessions` and wiped via `POST /sign-in/sessions/revoke`, owner apps only, or by his Undo of the card that created it), while each live browser task lease still closes after 30 minutes at most. Any full-power worker then reads that origin again with no card (`readKeptSite`: GETs and one file a call, never an act), checked before the browser opens and before anything is returned (`refuseKeptUse`).
  A site's CAPTCHA during that sign-in is his to solve (his "Allow, on the card" of 31 Dec 2026): `POST /browser-turn` (`handleBrowserTurn`, `host/site-sign-in/owner-browser-turns.ts`, owner apps only) gives his app the CAPTCHA's clipped picture and takes his hit-tested press or drag (`host/platform/browser-view.ts`); no agent, tool or model presses it or gets that picture. A public page's CAPTCHA goes through the same shared route and lifecycle, on a worker's card with one `captcha` need: the gateway holds that browser from its agent (`life browser captcha`), and a solved one closes the card with no answer of his.
  His ruling D4 of 18 Dec 2026: `POST /vault/1password/connect` (`host/http/vault-connect-route.ts`, owner apps only) accepts his read-only 1Password service account token once over the Mac link, verifies one vault with `op vault list`, and keeps `{token, vaultId, vaultName}` in `SECRETS.onePassword` (0600).
  Only his paired app can confirm a matching 1Password code for the active challenge (`POST /sign-in/code/1password`) or approve one redirect or uncertain account handoff (`POST /sign-in/approve`). Approval never changes where Life may fill a credential.
  Local credentials remain behind the device check. Paired owner apps alone read encrypted logins and cards with `GET /vault/items` and submit the expected and replacement snapshots to `POST /vault/items/replace`. On conflict, compare again. The recovery key stays with the owner. Only an approved sign-in or card fill hands an individual plaintext secret to the computer. No Vault listing, recovery key, or synced record is an agent tool result.

Its message poll first hears voice notes with no line (`hearVoiceNotes`): reading, not an act.

## Updating the paired computer

On his instruction of 20 Dec 2026, either still-paired owner app can read the host's current offer
and answer Update or Later for that one release. This is a direct authenticated control, never a tool,
agent decision, memory item or outgoing draft. The host chooses the package, checks compatibility and
arms independent recovery before replacement. Unverified installations stay desktop-only.

On his request of 20 Dec 2026 the main session alone may queue a local check via `request_host_update`.
It can reopen a deferred desktop prompt. It cannot answer it or the paired-phone decision.

## Life serves no page but a public web page

Only `/mcp`, its OAuth, the paired Mac app's overview door (`GET /status/overview`, `/status/overview/activity`, `/status/overview/words`, `/overview/screen`; `POST /overview/screen/forget`, `/overview/satellite/collect`, `/overview/satellite/disconnect`, and `/overview/press` for `turn_on` and `choose` alone; `appKindOfAuth === "macApp"`, `http/mac-overview-routes.ts`), the owner apps’ `GET /host-update` and `POST /host-update`, private web page preview reads (`GET /artifacts/:artifactId/revisions/:revisionId/manifest` and `/preview`, owner apps only, immutable SHA-256 verified offline snapshot delivered as an `application/octet-stream` attachment with `nosniff`, never as a web page; `http/artifact-routes.ts`), the web pages he asked to publish (`GET /p/<token>`, public by an unguessable link, sandboxed by its headers; written only by `publish_web_page` and `take_down_web_page`, which refuse without his own words), Ask Life's files (`/files`, his app's token only, never an agent's: an upload of any size, streamed to disk (also a typed card's files, stamped into `draft-files/` by `host/owner-requests/draft-files.ts`), a download of a file his thread still shows, and of a card's draft file as stamped when asked, while his deletion hides neither; `http/ask-files-routes.ts`), a chat message's files (`/chat-files/<token>`, his app's token only, a sealed chat file token the only key; `http/chat-files-routes.ts`), the phone's web address proof (`POST /web-address/proof`, his app's token only: the relay's challenge out, the App Attest proof in; `http/web-address.ts`), his card's sign-in routes (`POST /sign-in`, `POST /sign-in/code`, `POST /sign-in/matches`, `POST /sign-in/1password`, `POST /sign-in/code/1password`, `POST /sign-in/approve`, `GET /sign-in/sessions`, `POST /sign-in/sessions/revoke`, owner apps only; `http/sign-in-routes.ts`), his browser-turn routes (`POST /browser-turn` and the page's read `GET /browser-turn/stream`, owner apps only, and `POST /browser-turn/card`, phone claim over the Mac link only; `http/browser-turn-routes.ts`), a guest purchase (`POST /purchase`, phone only over the Mac link), an admin command he approves (`POST /admin/run`, his phone's app only: the `phone` claim, over the Mac link only; `http/admin-routes.ts`), Vault sync (`GET /vault/items`, `POST /vault/items/replace`, owner apps only, `http/code-save-routes.ts`), Vault 1Password routes (`GET /vault/1password`, `POST /vault/1password/disconnect` in `http/vault-routes.ts`, and `POST /vault/1password/connect` in `http/vault-connect-route.ts` under his ruling D4, owner apps only), his computer's screen and his hands on it (`GET /computer-screen`, `GET /computer-screen/still`, `POST /computer-screen/input`, his phone's app only: the `phone` claim, over the Mac link only; `http/computer-screen-routes.ts`), his phone's onboarding and pendant pairing steps for developer reporting (`POST /reporting/phone`, his phone's app only, fixed enums alone; `http/phone-reporting-route.ts`), proposing a 1-tap plugin annotation action as an approval card (`POST /plugins/propose-action`, owner apps only, verifies the plugin is enabled and declares `"actions"`, calls `propose(params)` with a bounded timeout and submits via `PluginCardSubmitter`, never executes directly without his card approval; `http/plugin-action-route.ts`), backup over the Mac link only (`GET /backup` for either owner app, `POST /backup/start` and `POST /backup/key-saved`, `POST /recovery-key` for the phone only; `http/backup-routes.ts`), signing in to an AI account or Google from an owner app (`GET /computer-sign-in`, `POST /computer-sign-in/start`, `/finish`, `/cancel`, owner apps only, over the Mac link only; `http/computer-sign-in-routes.ts`), his Google accounts, listed and removed (`GET /google-accounts`, `POST /google-accounts/remove`, owner apps only, over the Mac link only; `http/google-accounts-routes.ts`), a notification sound's audio (`GET /notification-sounds/<id>`, owner apps only, by its content id; `http/notification-sound-routes.ts`), setup's one test notification with fixed words (`POST /notifications-test`, his phone's app only; `http/prove-notifications-route.ts`), the voice server's routes under `/voice` (current phone grant, also a paired Mac app for exactly queryless `GET /voice/status/live` (pendant only) and `GET /voice/turns/latest` (without speaker match scores), bearer replaced by the host-only proxy token on managed loopback, never its map page;
`voice-forward.ts`), the status reads, local messaging sign-in (`POST /network/sign-in`), setup's web address asks (`/web-address`), a worker's guest checkout inspection (`POST /browser/checkout`), the agent service's reads of the running matters, his situation and his latest chat messages (`GET /running-matters`, `GET /owner-situation`, `POST /latest-messages`) and the agent tool server's use of a card's signed-in browser (`POST /sign-in/use`, `readSignedInSite`; a kept sign-in’s availability, `checkKeptSite`, or its page, `readKeptSite`) and `life browser`'s of an isolated one it keeps open (`POST /browser/use`, `runBrowserUse`; no sign-in in it; a browser handed to the owner takes no agent's use again but its close) behind the local key (loopback `Host`, no `Origin`), and the agent tool server on loopback (`/mcp`, `/reads`, `/spending` under each live turn's revocable grant,
`trn_…`; `/main-session`, `/live-voice-exchange` (what a voice answered him by itself: kept as data, never his words to Life), `/t3-pair` and setup's agent accounts `/t3-providers` behind the local key). Never take the
local key on the public port (`docs/architecture.md`, "Pages").

One exception, on Windows: setup's page (`host/windows/setup-server.ts`, its files under `setup/`) on 127.0.0.1, on a port
of the system's choosing, behind the local key, with its own `Host` and the page's own origin checked. It serves setup's
own files and reads, and runs setup's commands and nothing else (`isSetupCommand`). Never a page for anything but him.
Life's window (`/overview`, `overview/`) is a page of the same server, under the same checks: it passes on the gateway's
three overview reads, runs only what an `OverviewAction` names (`overview-actions.ts`: setup's commands, setup's pages,
starting a stopped part again, `life settings choose` with `--confirmed` only on his yes in the page) and imports an export he gives it. It never sends, deletes or shows a word as markup, and
no action of it is an agent's.

Life's window on both computers saves a panel's control (`bun life settings choose`, `host/status/overview-controls.ts`)
as his tap, through `changeSetting`, a choice that asks first only with his yes, and disconnects the paired apps of one
name (`revokePairedApp` for each connected under it at the press), never a proven phone or an agent. No agent may run it (`OWNER_WRITES`).

## Life signs its own tokens

`oauth.ts` is the one source of the issuer's address and the owner's subject; an app is approved by a pairing code from
the Mac (or, for an ordinary app alone, minted by his phone's app via `mint_pairing_code`, never granting phone authority; a new phone's, shown on his paired phone by `POST /phone/new-phone-code`). The voice server signs nothing for Life.

## The ledger is the truth

The actions backend is an interface: what is read back can take authority away or reorder, never add it. What is open
is derived (`matterOf`), never stored (`docs/tasks.md`).

`read_design_catalog` is a conditional read of the live design basics catalog; the local `life design` CLI also reads them (`list`, `show`). `change_design` changes a basic: his token (his tap), or the main session on his words of the current ask (`host/design/design-catalog-store.ts`, `host/design/design-basics.ts`).

The owner apps alone reach `/plugin-chat`. Its lookup door excludes plugin tools and proposals, other computers, shell commands and all writes. Never arm the agent service door for this role.
