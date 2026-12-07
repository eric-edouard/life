# T3 usage review, 3–7 Dec 2026

Explanation: what the owner's T3 working system (`tools/t3-life-poc`) did over its first days of real use, where he
stepped in, and which lessons belong in the desk (`apps/server/src/desk/`).

Sources: `poc.ts summary`, the POC's `wakes.jsonl`, `step-ins.jsonl`, `decisions.jsonl`, `asks.jsonl` and
`watcher.log` (3 Dec 14:11 to 7 Dec 03:00 UTC), and the turns of the 11 `Life:` threads read from T3's store. A wake is
one send into a session by the watcher; a step-in is his own message in a session or his answer to a card.

## The numbers

| What | Count |
|---|---|
| Wakes | 277: 217 message, 19 refused wait, 17 card event, 12 matters, 11 deadline, 1 arrival |
| Wakes on one session (the house works) | 203, of them 171 from one family chat |
| His typed messages in sessions | 104, 83 of them in the house session |
| Card events on the POC's cards | 15: 8 answered, 4 withdrawn, 3 lapsed |
| Asks from the phone answered here (4–5 Dec) | 19, 18 answered, median 26 s, longest 71 s |
| "I'm handling it" holds on a session's matter | 0 |

## Matters it worked on

The main session opened nine outcome sessions and two code threads, and folded later matters into existing sessions
rather than opening new ones (six times on 3–4 Dec).

- House works, one session that grew to hold the electrician's payment (`matter_7ec8921716a4`), the builder
  settlement (`matter_c9fa5eced38a`, first its own session, stopped on 3 Dec), two supplier quotes and the utilities
  date. 2,460 items, still running.
- A client's sales-report rework and access invites (`matter_9f3c2a7b1d4e`, `matter_0fc945edef7a`), closed 5 Dec.
- Business receipts for the accounting tool (`matter_e6084454880f` and three more), blocked on a browser connection.
- A monthly tax return question for the accountant (`matter_9649d94d8a27`), two cards lapsed while he was away.
- A business directory account to keep alive, one card lapsed and re-asked.
- Unblocking a tax office letter (a reply mail sent, a mailbox name question), done 4 Dec.
- Event pass pre-registration (`matter_66fb8c50bc02`), done 4 Dec.
- A craft-supplies pickup (`matter_405d760b8c1f`) and an errand reminder on arrival in a city (`entry_dd0959c5a8bb`),
  which fired once on the arrival.
- Two code threads the main session opened on his ask: matter ranking fixes and Ask Life's answer layout.

## Useful wakes and noise

Wakes on a person's reply to something the session was waiting for were the useful ones: the client confirming a
report (3 Dec 15:01 and 15:17), a contractor's corrected quote that led to card `dec_e1919718f12c` (sent 4 Dec 05:17),
the arrival that fired the errand reminder (5 Dec 09:31), and every card answer routed back (17 of 17 handled).

The noise came from bursts. In the house session, 70 of 190 gaps between message wakes were under a minute (31 wakes
between 09:00 and 10:00 UTC on 4 Dec). Of its 201 wake turns, 43 ended with no text because they were steered into a
turn already running, and 25 said "nothing new" or "already covered" (for example eight wakes in a row at 4 Dec 09:22,
and 09:45 "just Life marking the end of that same call"). Most of the remaining 133 were summaries of a relative's
messages that needed nothing from him; he had asked for exactly that coverage, so they are wanted, but at one turn per
message.

Other noise, smaller:

- 19 refused waits: 12 were Life restarting (193 short outages in `watcher.log`, 178 under a minute), 5 a filter
  channel Life stopped accepting on 4 Dec, 2 person names Life could not resolve. These are POC-only: the desk's waits
  live inside Life.
- 3 false alarms from `text_matches` on mail: a review, a bank notice and a newsletter matching a short word.
- 2 call-end events arrived 21 hours late (5 Dec 06:43, lag 77,169 s).

## Where he stepped in

He mostly typed in a session; cards were the minority.

- Typed, 104 times. In the house session he co-worked: drafting a message together and asking for "easy copy paste
  for WhatsApp" (4 Dec 10:22, 5 Dec 04:36), fact-checking numbers against his payments records, and twice asking for a
  direct send of a document to a relative's mail with no card ("No need to approve, send it directly", 4 Dec 08:43;
  "no life ask, direct", 5 Dec 04:25). He asked for a call's transcript 8 times, once answering the session's "not in
  Life yet" with "That is false. Please get the transcript" (4 Dec 11:03).
- Widened the scope by hand: "listen to [his relative]'s messages fully" (4 Dec 05:49), "you gotta watch [his relative]'s thread
  fully that's your job" (5 Dec 05:00), "the same thread should take care of everything" (4 Dec 10:33), and asked one
  session to take over another agent's work (4 Dec 05:08).
- Answered cards, 8: 5 sends, 1 "I'll do it myself", 2 notes ("Done", someone else is on it).
- Beat the card, 4: he replied in the chat first and Life withdrew the card (`dec_0af7cc5a2a4f`, `dec_7305c9611c25`,
  `dec_ba9fbad5dde6`, `dec_43eadf0f92ae`).
- Let cards lapse, 3, while away for the weekend.
- Took over with "I'm handling it": never.

## What the desk should learn

1. Settle a burst before waking. Wake a worker on a chat once its sender has paused (about 90 s since the chat's last
   message, a call's end folded in), and skip a wake whose events the running turn already read. Evidence: 43 empty
   steered turns and 25 "nothing new" turns out of 201 in one session, 70 sub-minute gaps. The desk already steers
   (`steerRunningTurns`); this adds the pause in the event queue.
2. Let him put an agent on a whole chat. His standing words ("watch the whole thread, that's your job") should become
   one assignment the agent holds until he lifts it, not a wait it must re-save each turn and can narrow by mistake.
   Evidence: he restated it on 4 Dec and 5 Dec, and the main session routed six matter changes into the session
   already following those people.
3. Hear call transcripts as their own wake, promptly. A call with someone an agent waits on should wake it when the
   transcript is readable, with the transcript's state in the facts, so the agent never polls or tells him it is
   missing. Evidence: 8 asks for a transcript in three days, two call ends 21 hours late, and one wrong "not in Life
   yet".
4. Give every draft card a copy of its text, and bring the direct-send question to him. He drafts in the thread and
   sends by hand (4 withdrawn cards, two copy-paste asks), and twice told a session to send mail to a relative with no
   card. The second part changes the sends invariant, so it needs his ruling, not code.

## Decisions (7 Dec)

His rulings on the four lessons, built in the desk (`apps/server/src/desk/`):

1. Burst wait: not one fixed value. His preference `wakeSettleSeconds` (through `change_setting`) replaces the desk's
   fixed settle; an agent may set another on a filter of its wait (`settle_seconds`, up to 20 minutes) for one chatty
   person or matter, so nobody else waits for it. The default is 60 s (his later word of 7 Dec, told the 5-minute
   reason: his own reply lands before the agent drafts); the desk still keeps 10 minutes after an agent's last turn.
2. Standing watch: a filter an agent marks `standing` on his "watch this whole chat" stays in its wait across later
   `set_wait` calls until he lifts it (`end_standing`) or the work ends. An agent watching a person also hears that
   person's calls on any app by default.
3. Call transcripts: the desk already wakes on `call.ended` only once the call's words are in, and again if a recording
   lands late; the agent is now told what an empty `recordings` means, so it never says a transcript is missing.
4. No copy button for drafts and no direct send: sends still go only as a card's draft he answers; the send guard is
   unchanged.
5. Handle someone directly, in his words (his later word of 7 Dec): "start answering this person's messages
   directly", to Ask Life or to his agent (which asks the main session), is one instruction, `direct`, on that person,
   matter, chat or project (`record_instruction`). Where it holds, each of their messages wakes the agent at once (no
   settle, no 10-minute gap), their matter's watch hears every message of its people, their matters are offered as high
   impact and their cards delivered at once. "Slow down" or "stop" replaces the line; "not this matter" under a broader
   one is `no-direct` there. Directly means no delay, never no approval: a send is still a card's draft he answers.
