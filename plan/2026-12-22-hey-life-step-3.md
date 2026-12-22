# Hey Life step 3: why Life starts slowly, and the fix [change 1 landed in #4750; change 2 re-checked, its one blocker answered below, being built]

Created: 2026-12-22. Step 3 of `2026-12-22-hey-life-tandem.md` (branch `docs/hey-life-tandem`).
Goal: once a request ends, the main session starts at once, and a Stop acts at once. Counts and times only. All times UTC.

## The cause

**The agent service freezes.** It is one process with one thread, and it re-reads the matter index hundreds of times in a
row, each read writing to disk. While that runs, nothing else in it moves: no ask, no Stop, no news from T3.

The request of 22 Dec, 20:13. **The two waits marked "frozen" are inferred, not proven**: nobody was watching the process
then. The times are read from the stores; that a freeze filled them is concluded from late timers (point 4 below) and
from freezes seen live later that evening.

| Part | Seconds | Where |
| --- | --- | --- |
| Ask received to turn opened | 0.2 | Life |
| Turn opened to T3 called | **8.5** | Life, frozen (inferred). The step's own longest wait is 0.25 to 1 s |
| Instructions and tools given to T3 | 0.3 | T3, 0.02 s of work |
| T3 ready to the message sent | **9.7** | Life, frozen (inferred). T3 did nothing for it in that time |
| T3 taking the message | 0.2 | T3 |
| Claude session opened | 0.4 | T3, cold |
| Life's tools connected | 1.0 | Claude and Life's tool server |
| First model output | 2.8 | Model |
| **Total** | **23.1** | 18.2 frozen (inferred) |

The Stop, 23.0 s, its freezes inferred the same way: 8.5 s frozen before T3 heard it, 0.4 s for T3 to stop the run and close it, 14.1 s frozen before Life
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

**What makes the 1,700 reads**, from the code and one count of the live cursor, not from a trace: `routeMatterWakes`
(`wakes/arrival-route.ts`). At each 30 s poll it routes every kept watch wake again: 554 of them, on 35 matters. Each costs up to 3 reads, so
at most 1,662. #4619 added one of them, for a wake whose matter has a worker. The small freeze every 5 s fits `wakeDue`. With change 1 a poll's reads
cost about 0.1 s in all. A few lines could later spare one read per wake with no worker, by passing `matterNow` to
`isMatterPausedOnStoppedAgent`. Three slow starts on 20 and 21 Dec (5.9, 6.0 and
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

### 1. A matter read stops writing (landed, #4750; saves about 18 s of the 23, and 22 of the Stop's 23, if the inference holds)

Branch `hey-life/matter-reads-do-not-write`. When the index already covers the log and the deletions, `syncAndRead` reads it
on a read-only connection, with no lock and no write. Otherwise, today's locked path, unchanged.

- "Covers" means: the same schema version, the log's stored cursor matches the file, and the `deletions` stamp equals the
  one computed now. The check and the rows are read in one transaction; the log is checked again after it, as before.
- A missing, busy, corrupt, older or newer index takes the locked path. Each is tested.
- Cost of a read, stamp included: 0.035 ms with no deletion and 0.062 ms with 90 (medians, made-up data, a busy Mac). His store holds about 90
  deleted refs. The 0.02 ms given here before did not say how many deletions it covered.
- Windows deletes no file any process holds open, so there each read opens and closes its own connection (0.1 ms, measured on the Mac). A
  test has one process rebuild a corrupt index while another that has read it lives on and reads again.
- `syncIndex` writes the stamp only when it changed. The tick logs any phase over 1 s by name, with how late a timer came.
- Live proof: the port check above for 5 minutes with no answer slower than 0.5 s, then the next real asks and one Stop.

If a phase still shows over 1 s after this, give the tick one shared matter read. Not before: it touches many callers.

### 2. On Claude, no listening connection to Life's tools (saves about 1.4 s when it keeps a session warm)

Codex is out of this step. Patch 0015 and its guard stay as they are.

**The change.** Life's two tool servers say their tool list never changes: `capabilities: { tools: { listChanged: false } }`
in `agent-tool-mcp.ts` (about line 172, `tools: {}` today) and `host/http/mcp.ts` (about line 97, no capabilities today).
It is true: both are built again for each request and never send a list change. Confirmed in the installed SDK: the first
tool registered sets `listChanged` to `true` unless the server said otherwise. Neither server registers resources or prompts,
which have the same default. `host/http/mcp.ts` is also the public connector: his other apps (Claude, ChatGPT) get the same true statement.

**Not proven:** that Claude then opens no listening connection. The reviewer read it in Claude's log text only. So the
first test decides whether the rest is worth building.

**Live gate, before the PR lands. Written down, not run:** not on this Mac before the relief ends (about 13:00 local, 23 Dec).
The pinned T3 with real Claude, a made-up Life, one run:

1. Control, the servers as on main: one main session turn that calls one tool on each server. A
   `subscriptions/listen` request must arrive. Without it the gate proves nothing.
2. The same turn with the change. Pass (a): no `subscriptions/listen` in the turn or the 10 s after, `inFlightAtDisarm` 0,
   `hadStrayWhileDisarmed` false, nothing refused.
3. In that same session, ask Claude to list its tools. Pass (b): no `CronCreate` and no `/loop`. Note whether `ScheduleWakeup` is there.
4. If (a) fails, change 2 stops here. The PR holds the exact commands.

**Also needed: nothing left running before a session is kept.** Checked in the code, and the gap is real. `canKeepWarm`
(`t3-turn.ts`, about line 681) takes `stopOk`, which only says T3 accepted `thread.stop`. In the pinned T3 that command
queues the interrupt of pending background work and returns; an interrupt that fails is only a warning in its log. So after the
stop, Life reads the thread again and keeps the session only when T3 lists no pending background task, no running item and no running
subagent. A read that fails, a row Life cannot read, or work still listed unloads as today. It does not wait for the work to end. The read stays at
the end of the turn: at the next one's start it would not protect against a process that will not close.

**Also needed: Claude must not wake itself.** Claude has two clocks of its own, and T3 lists neither as pending work
(`ClaudeAdapter.ts`, `sessionCronNativeThreads` and `scheduledWakeupsByNativeThread`). A kept session could run on its own clock, or inside the
next turn with that turn's access, and T3 would not unload it at 2 minutes.

- **Scheduled jobs (`CronCreate`, `/loop`): `CLAUDE_CODE_DISABLE_CRON=1`** in the environment Life starts T3 with (`t3LaunchOf`, beside the other
  features kept off by launch). Unloading alone would not do: Claude's documentation says a resumed session restores
  these jobs. It also says the variable stops jobs already scheduled.
- By reading: T3 hands its own environment to Claude (`makeClaudeEnvironment`, then `claudeQueryEnvironment`).
- **Who else gets it:** every Claude agent on Life's embedded T3: workers, `reads` turns and delegated tasks. It cannot be limited to the main
  session: there is one T3 server with one environment, an instance's own environment is shared by all its agents, and T3 takes none per
  thread. A limit would need a new T3 patch.
- What they lose: a job that fires only while its session is idle. A worker's session is unloaded when its turn ends, and
  Life's own waits are what wakes it (`set_assignment_wake_conditions`). No doc or prompt of Life's gives an agent these jobs. A
  delegated task could loop inside its parent's turn; it no longer can. The owner's personal T3 is another server and keeps them.
- **`ScheduleWakeup`** is another tool, and the documentation does not say the variable removes it. It is not restored on resume, so a turn that
  called it, or `CronCreate` all the same, unloads.
- Limit: Claude Code ranks the `env` of the user's own settings file above the process's. Someone who sets the variable to 0 there gets the jobs back.

**Tests:**

- A second turn reaches both servers on the same process, with a new turn key.
- A background agent started in turn 1 cannot call a tool in turn 2.
- Full, then `reads`, then full: the `reads` turn has the reader's tools only, and no native tool such as Bash.
- A main session turn leaves no scheduled job behind: the variable is set, and a turn that called either tool unloads.
- A late `tools/call` is refused and forces an unload.
- Background work still listed after the stop, a failed read of it, or a row Life cannot read, unloads.
- A worker, a failed turn and a stopped turn still unload.

**Live proof:** two asks a minute apart, the second with no session opening in T3's trace.

**The limit: T3 unloads an idle Claude session after 2 minutes** (`DEFAULT_IDLE_TIMEOUT_MS`, `ProviderSessionManager.ts`).
This change does not touch that. `agent-service.md` forbids an idle rule of Life's, so a longer window is the owner's decision.
How soon a main session turn followed the end of the one before, counted read-only from the stored turns:

| Within | 2 min | 5 min | 10 min | 20 min |
| --- | --- | --- | --- | --- |
| Since 20 Dec (182 turns) | 59 (32%) | 97 (53%) | 118 (65%) | 146 (80%) |
| Since 16 Dec (225) | 69 (31%) | 110 (49%) | 134 (60%) | 168 (75%) |
| Since 21 Nov (431) | 171 (40%) | 231 (54%) | 263 (61%) | 308 (71%) |

These are the most a window could help, typed asks and both providers included. An ask that joined a running turn opened none and is not counted. A turn
after a stopped or failed one starts cold whatever the window.

### Not in this step

- **The voice check while he speaks.** It took 0.4 to 2.1 s on 12 of 17 tries and lives in files #4722, #4723 and #4729 are changing. Plan it
  on what they leave. The check itself is not loosened.
- **A separate process for asks**, a queue or a second runtime. Change 1 removes the freeze they would work around.
- **Shorter stop waits.** They were not reached.

## The main number after these land

**Speech end to ask, split by path: hands-free or recording.** It is the largest part of the wait today (median 22 s, p90
140 s), and neither change above touches it. #4722 and its neighbours do.

- Hands-free: the thread entry has a `wake_start` and no ledger ask from the watcher. Five opened a turn since 20 Dec, too few to
  split yet.
- Recording: the ask came through the ledger from the watcher.
- Give the median, the p90 and the count of each, and say how many asks could not be matched to a speech end.
- To check first: the store must hold a speech end for a hands-free ask. `wake_start` is where he began.

## What to expect

With change 1, the request of 20:13 would have shown its first output about 5 s after the ask instead of 23, and the Stop
would have taken about 0.5 s. Change 2 would take about 1.4 s more off an ask on Claude within 2 minutes of the last turn; the first
ask after a longer pause stays cold. These are sums of the parts above, not a test, and they rest on the inferred
freezes. The model's own 2 to 4 s remains. Change 1 does little for an ask that met no freeze.

No current behavior is lost: same turns, same steering, same Stop, same tools, same send guard and same voice check.
Everything here is plumbing in code; no judgement moves out of the model.
