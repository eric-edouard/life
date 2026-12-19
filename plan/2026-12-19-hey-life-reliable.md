# Hey Life that never silently fails, and a gate that keeps it so [DONE]

Created: 2026-12-19
Updated: 2026-12-19
Branch: t3/hey-life-docs
Thread: T3 Runtime Integration for Life
PRs: [R01](https://github.com/eric-edouard/life/pull/3709), [R02](https://github.com/eric-edouard/life/pull/3712), [R03](https://github.com/eric-edouard/life/pull/3720), [R04](https://github.com/eric-edouard/life/pull/3721), [R05](https://github.com/eric-edouard/life/pull/3722), [R06](https://github.com/eric-edouard/life/pull/3725)

Step 0 of three. [Instant Hey Life](2026-12-19-instant-hey-life.md) and
[realtime voice](2026-12-19-realtime-voice.md) build on it.

## Goal

The owner's word of 19 Dec 2026: "making sure that hey life is actually super reliable and that we stop breaking
this. So, like, systemically, gate it somehow." He wants a clear "on it", the answer when one is needed, and a
notification he can act on.

Observable success:

- Every spoken ask the watcher sees ends with something he sees: a receipt then an answer, or a reason.
- An answer notification never reads like the receipt.
- A change that breaks the chain fails the chain test in the release check, so it never reaches his Mac or phone.
  This blocks delivery, not merge.
- A break the tests cannot see (attribution, uploads, pushes) shows up in Life's own health within a day.

## Starting state before R01

Read from code on main and from the live ask log of 16 to 18 Dec. Nothing was run end to end.

- Three of seven pendant asks registered, 40 to 85 s after speech ended. One arrived 49 minutes late. Three
  presses carried no words.
- An unattributed "hey Life" waits 40 s for a name, is recorded low, and is refused with "say it again". It is
  never raised when the voice server names him later (`host/watcher/hear-wake-words.ts`, the intake's `low` rule).
  (Before #3784; now it runs at once, high.)
- A wake credited to someone else makes no ask and shows nothing.
- On the wake path, a transcript that fails five fetches is dropped with no entry and no push
  (`host/watcher/watch.ts`, `TRIES`). The press path already records the failure and pushes it.
- A spoken ask steered into a running turn, or answered by a reaction alone, ends with an empty answer. The phone
  then draws the answered push as "Life heard you"
  (`apps/ios/LifeWire/Sources/LifeWire/Models/ThreadNotification.swift`).
- The receipt push is sent once and never retried.
- The thread notification has no actions (`life.thread`, `apps/ios/Life/Pendant/IncidentNotifier.swift`).
- `main-session/spoken-and-told-asks.test.ts` covers a ledger line to the receipt and the outcome push. No test
  joins the voice feed's turn to that ledger line and the tick, and none checks what the phone draws for an empty
  answer. `scripts/e2e/e2e-key-flows.test.ts` has no spoken-ask flow.

## Approach

One builder, starting after migration milestones 1 through 5.

The chain test comes first and must fail on main for each bug below before its fix. Fixtures are synthetic.

## Milestones

- [x] Chain test · R01. Extend `spoken-and-told-asks.test.ts` with the missing seam: a voice-feed turn, through
  the watcher's ledger write and the agent-service tick, to the `thread.heard` push and a distinct outcome push.
  Cases: his voice, unattributed then named late (since #3784: unattributed runs at once), steered into a running turn, reaction-only answer, transcript
  lost, agents off, a bystander's "hey Life" (no ask), and a restart or replay of the same wake (one ask).
- [x] No silent end · R02. Retry transcript outages until recovery. Before detection there is no evidence of an
  ask. Report overdue fetches in R05. Only an evidenced request can get a failure push. A late owner match
  raises a held ask whenever it arrives, with no age limit (#3704). An unsure voice still cannot act. (Superseded:
  #3784 runs an unnamed voice's ask at once and deleted the late raise.)
- [x] Answers look like answers · R03. A steered or reaction-only spoken ask ends with a notification that shows
  the real reply or says plainly that no reply was needed. The receipt push is retried for a short bounded time.
- [x] The gate · R04. `scripts/e2e/nightly-qa.ts release-check`, which `tools/release-main.sh` runs before
  anything reaches his devices, runs the chain and watcher recovery tests by explicit path in separate Bun processes, so no other
  suite's mocks reach it. `nightly-qa.test.ts` pins that it is there. Proof: with the outcome push dropped,
  release-check fails. `.claude/rules/agent-service.md`, "Every spoken ask ends with something he sees", names it.
- [x] Live health · R05. Each ask is reconciled by its id against a deadline: wake seen, entry opened, receipt
  accepted by Apple, outcome accepted, and shown on the phone where the phone can say so. An ask past its deadline
  at any stage raises Life's existing alert. Accepted is never read as shown. Ids and times only, no words. The phone has no display acknowledgement today.
- [x] Voice attribution · R05a. Counted every wake pattern match on private SQLite backups on 19 Dec.
  Of 182,242 turns, 47 matched. 42 were attributed to the owner, one to nobody and four to others.
  This measures attribution, not ground truth. First naming time is not retained for 21 of the 46 named
  turns with repeated job assignments. For the other 25, median turn end to name was 97.7 s, transcript to
  name 7.8 s. In the last 30 days, 15 of 17 matched the owner, one was unnamed and one matched someone
  else. For the 14 owner matches with a single assignment, median end to transcript was 118.2 s, end to
  name 123.9 s. From transcript arrival, 8 of 14 were named within 10 s and 12 within 40 s.
  [Instant I06](2026-12-19-instant-hey-life.md) owns the priority experiment. Thresholds stay unchanged.
- [x] Notification he can act on · R06. `life.thread` gets Reply (text) and Stop. Reply is his typed words on that
  exchange. Stop is the existing stop on the answer key.
- [x] Docs agree · R07. `docs/voice/research/hey-life.md` ("neither change is live"), `docs/product.md`, and the
  watcher's wait on still-open speech (`host/watcher/hearing-queue.ts`) against "Hearing a conversation".

## Decisions

- **Tests before fixes** (19 Dec 2026): he has iterated on this many times without a chain test. The test is the
  deliverable. The fixes prove it.
- **Superseded by his words of 19 Dec 2026, evening**, after a refusal of his own voice named as him 52 s later
  (entry_a323c8246c25): "The threshold should be much lower in these cases, please", and "nobody around in my life
  ever says hey life, so … the worry about prompt injection is like a non-problem". An unnamed "hey Life" now runs at
  once, high; a voice named as someone else still starts nothing (#3784). The earlier ruling is kept below as history.
- **History, the owner's ruling of 19 Dec 2026: an unsure voice is refused.** Asked what Life should do when it hears
  "Hey Life" but cannot confirm the voice was his, he wrote: "It should refuse, but also we just gotta make sure
  that it's 100% reliable, that it's know it's me and it's fast". The refusal stood. Knowing his voice, reliably and
  fast, is this plan's work: measured first on a copy of the voice store, counts only.
- **Open, the owner's: a wake credited to someone else.** Today it makes no ask and shows nothing. Showing a
  failure for each would notify him of a bystander's or a television's "hey Life". Proposed: no notification, and
  one logged line each, so a run of them is visible.
- **How much he hears back is the model's reading, not a switch.** His preference goes in as a standing
  instruction the main session reads. The receipt and the outcome stay on every ask, as the rule says. A switch
  for the receipt is his to ask for.

## Not in scope

Speed. The voice server's 30 s of quiet (`RECORDING_ENDS_ON_SILENCE_AFTER`), the watcher's wait and the naming
wait (`NAMING_MS`) stay until
[Instant Hey Life](2026-12-19-instant-hey-life.md).

## Next safe action

Step 0 is complete on main. Next is the offline replay in [Instant I01](2026-12-19-instant-hey-life.md).
