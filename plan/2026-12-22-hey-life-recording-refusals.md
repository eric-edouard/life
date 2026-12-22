# Hey Life 1d: the recording stops refusing his whole request for talk after it

Created: 2026-12-22. Status: for independent plan review, nothing built. Part of the Hey Life tandem plan
(`docs/hey-life-tandem`, step 1d). Owner of the code: `apps/server/src/host/watcher/hear-wake-words.ts`.

## Today

`spanFrom` takes his turns and the unnamed ones after a wake, up to a 15 s pause. `verified` then refuses the whole
span when any of them is still unnamed 40 s after it arrived (`NAMING_MS`), wherever it sits. A turn the voice server
gave to another person is already left out.

## Measured, read-only, 22 Dec 2026 (counts only)

The 6 stored refusals that kept their turns:

| Refusals | Why | With this plan |
| --- | --- | --- |
| 3 | the wake's own turn is not verified | still refused, rightly |
| 1 | he paused over 2 s, then one-word unnamed turns among his later words | the request runs, the rest is judged alone |
| 1 | a one-word unnamed turn inside his sentence | still refused: that word could be "not" |
| 1 | an unsure voice within a second of his request, then more talk, some of it his | still refused |

So this plan frees 1 of 6. No unnamed turn in these 6 was clearly someone else's: each was unsure or too short to
score. The last row is the case that started 1d: only meaning tells that his request was over. That is step 2's
listener (`over`), not a voice rule.

## Change

1. **The request ends at his silence.** In a span with an unverified turn past `NAMING_MS`, find the first pause of at
   least 2 s after one of his verified turns, measured from that turn's end to the next turn in the span. Turns left
   out as another person's do not shorten it: he was silent through them. If every turn before that pause is verified,
   ask those turns alone. The phone already ends a request at 1.6 s of quiet, so this is no new meaning of "ended".
2. **What follows is a follow-up.** `uncoveredTailOf` already asks the rest as a continuation, with its own check. An
   unsure turn there refuses only the follow-up, and the thread says so. His words in it are never sent without it.
3. **Before the pause nothing changes.** An unsure or too short turn there still refuses everything. So does an
   unverified wake turn, and a turn that is his only by an owner answer (`basis === "owner"`).
4. A follow-up holding no verified turn of his writes no "speaker not identified" entry: it is other people talking.
5. A span whose turns are all verified is asked whole, as today. A span still waiting for a name waits, as today.

Not in it: a "clearly someone else" mark on unnamed turns. The feed carries no voice score, so it would need a new feed
field, a stored column and a contract change, and would have freed none of the 6. Add it if real refusals show the need.

## Risk to weigh in review

He says "send it", pauses 2 s, then says "don't" in a turn nobody can verify. Today nothing runs. With this plan "send
it" runs and the follow-up is refused. The phone's own path has the same limit: it sends after 1.6 s of quiet. If that is
too loose for the recording, keep the refusal when an unsure turn starts within 5 s of his last word; the freed case
above would then stay refused, and 1d is not worth building before step 2.

## Regression cases, made-up words, failing first (`hear-wake-naming.test.ts`)

| Turns after "Hey Life, water the plants" (his, 4 s) | Outcome after 40 s |
| --- | --- |
| 2 s of silence, then an unnamed voice | his request runs; no second entry |
| 0.8 s, then an unnamed voice | refused |
| a named guest at once, then an unnamed voice 3 s after his last word | his request runs, no guest words |
| 3 s, his "and the roses", then an unnamed voice at once | the request runs; the follow-up is refused, with an entry |
| an unnamed one-word turn inside his sentence | refused |
| 3 s, then a turn that is his only by an owner answer | the request runs; the follow-up is refused |
| the wake turn itself unnamed | refused |
| any of these before 40 s | nothing asked yet |
| the unnamed voice is named as his at 20 s | one request, all his words, as today |
| heard again after a restart | no second request |

Docs in the same change: `SECURITY.md` "Agents", `docs/tasks.md`, `docs/operations.md` (the 40 s line).

## Proof

The cases above, the existing `hear-wake-*` suites, then the 6 stored refusals again: 1 freed, 5 refused, and no words
in it from a turn not verified as his.
