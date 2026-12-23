# Messages he asks for, standing asks and the call card [DONE]

Created: 2026-12-22
Updated: 2026-12-22
PRs: A messages #4617 (landed), C call card #4621 (landed), B standing asks #4619 (landed); follow-ups landed: silent failure notice #4643, prompt trims #4642, two unloaded iPhone views #4645

## Goal

What the owner asks for happens in that same reply, and a standing "get on it" starts work. His words (22 Dec 2026):
"make plan for all, neon review, full send".

Three real incidents that day, told here with made-up roles:

1. **Independent update refused.** He asked the main session to forward a travel update to a relative. Its own unsent
   card (a file) held that chat, so `sendNow` was refused before eligibility was looked at (`heldChatOf`). Merging the
   two with `revises` was refused too: `revisedOf` needs a `revision` line, which `isRevisableOf` never allows on a
   card asked by `owner`. Nothing resumed when he sent the file card 87 s later.
2. **No card at all.** He asked for a call recap to a parent, to approve. A worker's older draft held that chat. The
   main session wrote the text, handed the ask to the worker as a `redraft`, pasted its text in the chat and said it
   was "pending your approval". No card existed. The worker asked one two minutes later, after he had copied the text
   and sent it himself.
3. **A request to him went quiet.** The parent wrote "remember to call the lawyer". Life drafted the reply. The call
   itself became a matter with `delivery: private` and no worker: requests-only mode (`requestedWorkSince`) admits
   only reply matters, though he had saved "whenever this parent asks me for something, get on it" a day earlier, as
   words with no code effect. The worker drafting the reply saw the call matter and ended at the reply. The observer
   also opened a second matter beside the open, high impact one the call serves. No card can carry a phone call.

## A. Messages he asks for

**Rule:** a card the main session asks on his words belongs to him, so no other card holds it back.

1. A narrow submit option from the main session's tool caller (`isMainSession`), never `asker === owner`: his other
   apps' sessions and the CLI ask as `owner` too and keep today's rules. With it, `contestOfAskIn`:
   - contests nothing and never waits. Only a running send into that chat refuses it, as today;
   - withdraws, in the same append, every other asker's card into that chat that is open, waiting or held by the gate,
     with its own reason and `replacedBy`, so its worker hears it. One he edited by hand is left alone;
   - leaves the main session's own other card open, and names it in the result (`alsoOpen`: id, first words), so the
     model judges whether the new one replaces it.
   `refuseChangedSince` covers exactly the cards being withdrawn or replaced, no independent sibling.
2. `revises: <id>` is how the main session replaces its own open card, with no `revision` line, on a typed, spoken or
   tapped ask (`isRedraftOf`). The new card counts "someone wrote since" from now, since the chat was just read. The
   redraft mark alone still works with exactly one card of its own there, and is refused with several. Refusals say
   what to do next.
3. A retry is no second message. Card submits of one main-session turn go one after the other, and the turn remembers
   each by its resolved draft (`draftVersionOf`, chat and mail alike):
   - the same draft again returns the first card and its outcome, `not sent:` included, never a blind second send;
   - the first was only asked and the second says `sendNow`: that same open card is sent (`sendCardOnHisAsk`);
   - `revises` naming that card is a deliberate replacement and always goes through.
   This lands with the rule above, never after it, because today's contest is what hides a double send.
4. A worker's card never overtakes his: while any `owner` card is open in the chat and not past its deadline, a card
   waiting there stays waiting, whichever of his cards it was linked to. The ten minutes apply between workers only.
   `waitsOf`'s `until` and the chat list's transitions follow the cards' deadlines.
5. Send withdraws only what it replaces: `isReplacedBySendOf(sent, other)`, used by `preemptedOf` and the `newer`
   check. A main-session card's Send leaves its sibling open unless either is his typed card. While one send into the
   chat runs, the other is still refused. Two mails on one thread keep today's rule.
6. `withdrawDraftsAnsweredInChat` keeps every message of his it matched, by id. In its turn it reads the cards again,
   skips one whose chat has a running send and leaves out the messages that are by then Life's own (`ownIdsOf`).
7. `prompts/main-session` v23 and the tools' help:
   - he asks for a message: write it and ask its card in this turn. Never hand a message you can write to a worker; a
     worker's older draft in that chat is replaced by your card;
   - never paste a message as text to copy unless its card came back `sendBlocked`;
   - say it waits for him only with the card's id in hand, and link that card;
   - `redraft` only when he comments on that worker's own draft. Its receipt says that no new card exists yet.

Kept on purpose: Always ask, a guessed or unclear recipient, mail with `cc`, his words of this very turn for
`sendNow`, one send at a time per chat, nothing sent after someone wrote, workers' contests among themselves.

## B. Standing asks

**Rule:** his `direct` instruction ("Start work on new messages immediately") is a request. No new effect: `direct`
already makes its matters `offer` and `high-impact`, its cards `interrupt` and its wakes immediate. Only
requests-only mode ignores it.

1. One predicate, `isStandingAskOf(matter, wake)`, true only when all of these hold:
   - the wake is observer news (`why: "news"`): the observer judged that this message serves this matter. The person
     triggers `direct` adds to every open watch never count, so one message can't start every old matter;
   - the sender of the waking message itself is known, and `direct` holds for that sender, that chat or that matter. The
     model's list of people never counts;
   - the message is at or after both the deciding instruction's time (`directSinceOf`) and `requestedWorkSince`.
2. Code reads that sender once, where the news is routed (`pollMatterWakes`, async, with people): one helper gives
   `{ sender, chat }` from the stored message, or from the voice store for a turn whose speaker is settled. A guessed
   speaker gives none, so it stays asleep. They are stamped on `MatterWake.source` as facts, never words. Every later gate
   is then a synchronous read of the stamp against his instructions as they stand, so a revocation holds at once.
3. The gates: `pollMatterWakes`' filter and its early return, `isAuthorizedForClaim`, `isListeningFor`, `requestedWakeOf`
   (first wake and later ones), and the trust checks that look only at the matter's people (`isRefusedOnItsMatter`,
   `readAssignmentPower`): a known sender he said `direct` about counts there as the known person. `SECURITY.md` says so.
   Reply matters stay with Draft my replies alone.
   Unchanged: his hold, `no-direct`, spending limits, sends only through a card. A stranger's later message on the same
   matter is no standing ask: it neither wakes nor steers the worker, and never raises its power.
4. `apply_owner_instruction`'s help: "get on it whenever X asks", in any wording or language, is `direct` on X. His
   existing line is amended after release by the designated writer (`replaces`, his own words kept), never by hand.
5. Observer prompt v17, prospective only, no archive rerun, sharpening its existing paragraphs:
   - a message that asks him to do something is two needs: the reply, and the thing asked. The thing asked revises the
     open matter it serves (look with a `matter` read); a new matter only when none does;
   - judge urgency from that matter's facts (an unanswered mail, a date, office hours), not from how short the message is.
6. Worker brief v19: what only he can do is still prepared for him. Find who, the number or link, why now and what to
   say, and ask one card he can act on. An ended reply does not end the thing asked.

## C. The call card

1. `needs.ts`: `{ kind: "call", name, number, role?, source }`. `number` is strict E.164 (`^\+[1-9]\d{6,14}$`), so no
   short, emergency or service code. `source` is a short visible label of where it was found, with a `ref` when Life has
   one. No lookup of the number: he sees it and confirms the call. `line`: "Call <name>, <number>", which older phones draw.
2. Its own part on the card (a sibling of the amount and event boxes): the name large, the number under it, one round
   liquid glass phone button of at least 44 pt. The phone checks the same pattern and builds `tel:` itself; it never opens a URL from the wire.
   The notification preview shows the same box without a live button, since it can't open `tel:`.
3. A tap proves nothing: the step ends on his "I called" (`ends: "step"`) or when a source shows it. Automatic closing
   on the phone's call log is out of scope.
4. The design catalog gets the row in light, dark, large text and Reduce Transparency. He sees one screenshot of it.

## Out of scope

Auto-close from the call log, a list of numbers to choose from, new settings, a new instruction effect, changing who may
send, and the transcript reads that failed during incident 2 (filed separately with their evidence).

## Input classes

| Input | A: result |
| --- | --- |
| Main session, `sendNow`, its own other card open | Sent; the other stays open and sendable |
| Main session, to approve, a worker's draft open | Card at once; worker's draft withdrawn, worker told |
| Same, the worker's draft hand edited by him | Both open |
| Always ask, guessed recipient, mail with `cc` | Card waits for his Send |
| A send into that chat running | Refused, says to try after it ends |
| Someone wrote since the card | Send refused, card open |
| Replacement (`revises` its own card) | One card, the old one withdrawn |
| Same draft retried in one turn, chat or mail | One card and one send (the retry returns the first card) |
| Asked to approve, then "send it" in the same turn | The same card is sent |
| Retry after `not sent:` | The same outcome, no second attempt; `revises` replaces it |
| Worker or paired app, his other apps, the CLI | As today |
| Worker asks again while his card is open | Waits until his card settles or passes its deadline |
| Worker's draft held by the gate | Withdrawn with the rest |
| His typed card | As today |

| Input | B: result under requests-only |
| --- | --- |
| New request from a person with `direct` | A worker starts, its card interrupts |
| Event older than the instruction | Asleep |
| `no-direct`, "stay out" or a narrower refusal later | Asleep |
| Stranger writing "that person asked me to tell you" | Asleep: the sender decides |
| That person's unrelated message, old open matters naming them | Those matters stay asleep |
| Second message on a matter already started | Reaches its worker |
| The thing asked serves a matter naming only an unconfirmed person | Starts: the known sender decides |
| Settled speaker in a recorded talk | Starts |
| Guessed or unknown speaker | Asleep |
| Instruction withdrawn while a wake is queued | Asleep |
| Matter he holds | Asleep |
| Anyone else, no instruction | Asleep |
| Draft my replies off, `direct` on | Direct matter starts; other replies stay asleep |

## Proof

- Each row above is a regression case through its real door (the tool caller for A, `pollMatterWakes` then the claim's
  recheck for B), with made-up people. The three incidents are replayed end to end, sends stubbed.
- Prompt changes are measured on a small set in English and French, spoken and typed: asks for a message (card, no pasted
  text), a comment on a worker's draft (`redraft`), a question about a message (no card); for the observer: a request
  serving an open matter, a request serving none, a trivial errand, thanks. Same cases before and after.
- C: unit tests for refused numbers and links, a build, and simulator screenshots.
- Live, after release: no test message to a real person. His next real ask is the live proof, read from the logs.

## Risks

- `direct` is broad: every matter naming that person interrupts. That is what the label says; `no-direct` or "quiet"
  narrows it.

## Review

Neon, on e17fb45281: reshape, ten blockers (duplicate send on retry, `owner` wider than the main session, a worker's card
overtaking his after ten minutes, gate-held drafts, the watcher race, a stranger starting full-power work, dropped second
wakes, old matters woken by fan-out, missing instruction time, short codes). All ten are folded in above.

Neon, on b40102b555: eight resolved, four gaps in how A.3, B.1 and B.2 are wired (retry key, voice and chat facts, an async
read in a sync gate, two trust checks). Its own fixes are adopted as written, with its builder notes. No decision it has
not seen was added, so no third pass; each PR gets its own independent review.

## Milestones

- [x] Plan cleared by an independent review · P01
- [x] Messages he asks for landed · A01
- [x] Standing asks landed · B01
- [x] Call card landed · C01
- [x] His existing instruction amended and live behavior read · L01
  - Amended to `direct` on 22 Dec 2026, 20:11, on the released build; a read-only run of `isStandingAskOf` over the stored messages starts work for that person's (chat and voice) and nobody else's. Read live on 23 Dec 2026: that person's real chat messages started agents that checked the facts and put a draft on a card he then reworked; each message he asked for became a card or was sent in the same reply. One fault found and fixed, #5183: a draft he had changed in words was withdrawn when he asked for another message to the same person. Not seen live: #5183 itself, a failed standing ask's notice, the call card in use
