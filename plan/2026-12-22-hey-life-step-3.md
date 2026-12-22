# Hey Life step 3: why Life starts slowly, and the fix [FOR REVIEW]

Created: 2026-12-22. Step 3 of `2026-12-22-hey-life-tandem.md` (branch `docs/hey-life-tandem`).
Goal: once a request ends, the main session starts at once, and a Stop acts at once. Counts and times only. All times UTC.

## The cause

**The agent service freezes.** It is one process with one thread, and it re-reads the matter index hundreds of times in a
row, each read writing to disk. While that runs, nothing else in it moves: no ask, no Stop, no news from T3.

The request of 22 Dec, 20:13:

| Part | Seconds | Where |
| --- | --- | --- |
| Ask received to turn opened | 0.2 | Life |
| Turn opened to T3 called | **8.5** | Life, frozen. The step's own longest wait is 0.25 to 1 s |
| Instructions and tools given to T3 | 0.3 | T3, 0.02 s of work |
| T3 ready to the message sent | **9.7** | Life, frozen. T3 did nothing for it in that time |
| T3 taking the message | 0.2 | T3 |
| Claude session opened | 0.4 | T3, cold |
| Life's tools connected | 1.0 | Claude and Life's tool server |
| First model output | 2.8 | Model |
| **Total** | **23.1** | 18.2 frozen |

The Stop, 23.0 s: 8.5 s frozen before T3 heard it, 0.4 s for T3 to stop the run and close it, 14.1 s frozen before Life
read that it had. The 10 s stop waits in `main-turn-end.ts` are not the cause.

It is not the Mac's load. The one-minute load was 6.7 on 12 cores at that ask. (It reached 580 only minutes later.) Over 177 turns of the three days, load
and time to first output do not move together (rank correlation 0.0).

### How it was shown

1. Seen live at 22:51: the agent service's port, asked every 0.25 s, answered in 1 ms, then not for 13.7 s, then not for
   8.4 s. A stack sample over 40 s: about 21 s busy, of which about 17 s inside SQLite and 10 s of that waiting for the
   disk to confirm a write. Under 2 s was Life's own code.
2. Seen live at 22:53: one freeze of 8.8 s. In those same seconds `matter-index.sqlite` was rewritten about 1,700 times.
   Outside it, about 60 rewrites on each 5 s tick.
3. In code: every read of a matter goes through `syncAndRead` (`memory/matters/matter-index.ts`). It takes a file lock,
   opens the store to write, writes the `deletions` stamp even when nothing changed, and closes, which copies the log back
   into the file and waits for the disk. One read cost 1.4 to 7 ms (medians of two runs, p90 7 to 28 ms).
4. The freezes at 20:13 are inferred from the same signs: the timer due every 5 s came 8.7, 9.7, 17.6 and 14.6 s apart,
   in the same process that was sampled later.

### When it began

The app installed at 19:09 on 22 Dec. After it, all 3 main session turns waited 8 s or more before T3 was called; before it, 1 of
174 did. The likely change is #4619 (standing asks), in that build and not the one before: `isStandingAskEvent` makes two index
reads for each queued event, for each of 42 open assignments, on every tick. #4619 made an old cost visible; the cost is
in the read.

**Not known:** which part of the tick makes the 1,700 reads. The small freeze every 5 s fits `wakeDue`; the long one fits
the 30 s poll. Change 1 does not depend on it and also logs it. Three slow starts on 20 and 21 Dec (5.9, 6.0 and
10.4 s) have no trace left. Neither do the slowest
starts of 21 Dec (36 s on Claude, 47 and 50 s on Codex): the first part was quick, and what held the rest is unknown.

## The second cause: the conversation is never warm on Claude

The owner's ruling of 21 Dec keeps a healthy session loaded between turns. In practice it is thrown away:

- **Claude:** all 7 turns traced since the switch at 17:16 started cold. Claude keeps one listening connection open to
  Life's tools. T3 patch 0015 counts it as work still running when the turn ends, so Life unloads the session. It was
  open at the end of 6 of the 7; the seventh was stopped.
- **Codex:** 29 of 43 turns started cold. Right after a turn, its reply suggestion connects to Life's tools again, is
  refused, and patch 0015 marks the session unsafe. This followed 38 of 60 ended turns, workers' included.

Codex, warm against cold: 4.3 s against 8.1 s to first output (medians). Claude has no warm turn to compare; the parts that
warm would remove took 1.4 s at 20:13.

## The three days

Spoken asks that opened a turn: Hey Life and the pendant's press, which the ledger does not tell apart. An ask that
joined a running turn, was refused or was cancelled has none and is left out. "Speech end" is the end of speech in the recording's block, so talk by
others can move it later. 56 of the 80 could be matched to one.

| Seconds: median / p90 | 20 Dec | 21 Dec | 22 Dec | All |
| --- | --- | --- | --- | --- |
| Speech end to ask | 62 / 170 (23) | 18 / 39 (22) | 37 / 89 (11) | 22 / 140 (56) |
| Ask to first output | 5.8 / 9.9 (40) | 10.4 / 13.9 (27) | 9.7 / 22.3 (13) | 6.3 / 13.6 (80) |
| Speech end to first output | 68 / 175 (23) | 27 / 42 (22) | 49 / 94 (11) | 35 / 157 (56) |

- Ask to turn opened: 0.2 s, nearly always.
- Cold or warm can be told only from 09:00 on 22 Dec, when T3's traces begin: of the 13 spoken asks, 11 cold and 2 warm.
- By provider, all asks: Claude 5.5 s (p90 12.1, 87 turns), Codex 9.5 s (p90 14.5, 90 turns).
- Stops: 11 calls. 8 returned within 0.1 s; most had nothing running. The other three took 1.9, 4.3 and 23.0 s.
- The wait before the ask is still the largest part. That is #4722's, not this step's.
- Load does slow the voice check: 12 of 17 took 2.1 s or less, one took 5.7 s, and 4
  took 12 to 40 s, at loads of 606 and 124.

## What to build, in order

### 1. A matter read stops writing (saves about 18 s of the 23, and 22 of the Stop's 23)

In `syncAndRead`: when the index already covers the log and the deletions, read it on the kept read-only connection
(`readOnlyKept`), with no lock and no write. Otherwise, today's path, unchanged. The check exists (`isFileSyncNeeded`), and
memory's other index already works this way. Measured on a copy of the real index: 0.02 ms a read.

- "Covers" means: the same schema version, the log's stored cursor matches the file, and the `deletions` stamp equals the
  one computed now. A log that is missing or empty still answers `null`.
- `syncIndex` writes the stamp only when it changed.
- The tick logs the name and time of any phase that takes over 1 s (`runPhases`). A phase that also waits for the network
  can show there without freezing anything; the log says so by also giving how late a timer came.
- Risk: a read that misses a new line or a deletion. The check runs on every read, so a read is never older than today's,
  which also misses what is appended after it. Second risk: on Windows an open connection stops a corrupt index from
  being deleted. Close the kept one before a rebuild, and test two processes on Windows.
- Deletes: the write on every read. The rule in `memory.md` that each connection holds the lock changes to each
  connection that writes.
- Tests, failing first: 100 reads of an unchanged log leave the index file untouched and take no lock; a line appended by
  another process is in the next read; a deletion hides its matter in the next read; an old version, a corrupt file and a
  missing log behave as today; a phase over 1 s is logged once by name.
- Live proof: the port check above for 5 minutes with no answer slower than 0.5 s, then the next real asks and one Stop.

If a phase still shows over 1 s after this, give the tick one shared matter read. Not before: it touches many callers.

### 2. The conversation really stays warm (saves about 4 s on Codex, about 1.4 s on Claude)

Patch 0015 only. At the end of a turn:

- The listening connection (`subscriptions/listen`) carries notices and can run no tool. Close it and do not count it as
  running work.
- A refused connection or tool listing (`isDiscovery`, or `subscriptions/listen`) after the turn does not mark the session unsafe. It is
  still refused.
- A tool call still running, or one tried after the turn, unloads the session exactly as today.
- Risk: this touches the guard that keeps one turn's tools from the next. Hence only these named methods, and an
  independent security review. **Not known:** whether Claude reconnects to Life's tools by itself in the next turn after
  being refused. Test that first, alone, on the pinned T3. If it does not, this change does not land for Claude.
- Deletes: the unload and reload after nearly every turn.
- Tests: a turn ended with only a listening connection reports nothing running, and the next turn calls a tool on the same
  session; a late `tools/call` is refused and forces an unload; an old request never runs under the next turn's key; a
  worker, a `reads` turn, a failed turn and a stopped turn still unload.
- Live proof: two asks a minute apart, the second with no session opening in T3's trace.

A stopped turn keeps unloading. That is the rule today, and it costs the next ask about 1.4 s on Claude.

### 3. Load the conversation at the wake (saves about 1.4 s on the first ask after a long pause)

At the wake the phone already calls `keepMainSession`, which only checks the provider. It would also open the main
session, so the opening happens while he speaks. T3 has no command to open a session without a message, so this needs a
new T3 patch.

Decide after 1 and 2 are live. What it saves depends on how long T3 keeps an idle session, which is not known: every Codex turn after
more than 10 minutes was cold. If built: no message, no tool access and no turn before the ask; a wake that ends with no
request leaves only a loaded session; two wakes open one. Risk: memory held for false wakes.

### Not in this step

- **The voice check while he speaks.** It took 0.4 to 2.1 s on 12 of 17 tries and lives in files #4722, #4723 and #4729 are changing. Plan it
  on what they leave. The check itself is not loosened.
- **A separate process for asks**, a queue or a second runtime. Change 1 removes the freeze they would work around.
- **Shorter stop waits.** They were not reached.

## What to expect

With 1 and 2, the request of 20:13 would have shown its first output about 3.5 s after the ask instead of 23 (5 s with 1 alone), and the
Stop would have taken about 0.5 s. These are sums of the parts measured above, not a test. The model's own 2 to 4 s remains.
Change 1 ends the freezes. It does little for an ask that met none, where the cold start and the model are the wait.

No current behavior is lost: same turns, same steering, same Stop, same tools, same send guard and same voice check.
Everything here is plumbing in code; no judgement moves out of the model.
