# T3 sessions woken by Life's events

**Proof of concept: not part of Life, owner-only. His working system until he says otherwise (his ruling of 4 Dec
2026):** he uses it for a few days so we see how he uses it and where he steps in, then what we learn goes into Life.
Life.app never ships it, never depends on it, and nothing in `apps/` imports it. At run time it talks to Life only through
the connector, like any outside agent (#2044); it imports Life's own answer rules (`records/answer-blocks.ts`), so its
asks read the same rules as the main session's.

## What it is

- **Main session** (one T3 thread, `briefs/main.md`): reads his life through the Life connector and opens or reuses
  one T3 session per outcome worth following.
- **Outcome sessions** (`briefs/outcome.md`): work one outcome; anything sent in his name goes only as a
  `request_decision` card he taps. Before ending each turn a session saves its wait: Life's event filters, the
  matters it owns, an optional deadline.
- **Steer, never queue** (his ruling of 4 Dec 2026): every send into a session (a wake, an ask, `poc.ts send`) goes
  through `t3-send.ts`: T3's `t3_thread_send` with `mode: "auto"` steers a running turn and starts an idle thread.
  `t3 thread send` only queues, so the watcher signs in once as a full-access T3 MCP client (T3's OAuth on this Mac,
  approved by a 2-minute `t3 auth session issue`; the token in `t3-mcp.json`, 0600, renewed before its 30 days end).
  `wakes.jsonl` logs each wake's `delivery`: a thread T3 is still preparing can come back `queued`, the one case it
  can't steer.
- **Watcher** (`poc.ts watch`, no model, a LaunchAgent): holds the connector's `events/poll` (`wait`) on each stream
  it reads (its cards' answers, arrivals, each wait's messages) until one has news, a wait is saved, a deadline or the
  minute comes (at least 15 s apart; a hold that ends empty holds again), then reads past its cursor only each stream
  whose hold brought news (`held-polls.ts`; every stream every 10 minutes, what it finds where no hold named news logged as `trigger.missed` counts; a newly refused wait is news, so its session hears it at once) and wakes the session on a match (`t3-send.ts`, facts only: who, where, when, event id); wakes
  a session once when its deadline passes (a filter on a chat or person also polls `call.ended`, one on `payments` or
  `places` alone `payment.booked` or `stay.arrived`, once a minute: `event-routes.ts`); routes his answers to the cards this POC asked back to the session that
  asked. Matters are Life's desk's (his word of 5 Dec 2026): the watcher hands none to the main session.
- **Ask Life** (`asks.ts`): with Life's `desk.asksAnsweredBy` set to `t3-life-poc`, his asks from the phone come here
  instead of Life's main session. The watcher holds a poll of `ask.received` until an ask newer than the last it took waits (unheld, every second, while one it was refused waits), picks each ask up (`answer_ask`), runs
  it in the main thread (`t3-send.ts`, his words, the talk and the cards before) and streams the turn's reply
  text back as it grows (`answer_ask` with `text` and `partial`, read every 300 ms from T3's store, read-only: the CLI
  streams nothing), then whole when the turn completes: it shows in his Ask thread as T3 writes it. Each tool the turn
  calls (T3's turn items) goes as a `step` meanwhile, a bare name Life shows as its own line ("Reading your chats"). Each ask runs on its own; a busy
  main thread takes it inside its running turn: the session answers it by `poc.ts answer <entry>` (that turn's text goes
  on to its other work), and the watcher streams only its steps from then on. `asks.jsonl` logs each ask's wait, its first step's and first words' times, its steps and its whole time.
  Work T3 starts from an ask (a thread, a delegate) ends by `poc.ts follow-up <entry>` (Markdown on stdin): its result,
  any question for him included, shown under his ask (`answer_ask` with `follows`), never left in a thread he doesn't read.
- **Life down** (an update, a restart): the watcher sees it at its next tick, logs it and wakes no session, deadlines
  included, until Life answers again. Waits live here, not in Life, so none is lost: once Life is back each one is
  polled again past its cursor (what came meanwhile is caught up), and a wait Life now refuses wakes its session to set
  a new one. A refusal is only Life's own (`INVALID_PARAMS`); an outage is never told as one. An ask Life went down
  during is kept: its words are tried again until Life is back, then T3 gets one more turn to answer it whole (asks
  polled every 5 s while Life is down); a turn ended with no text counts as Life down. Life gives every ask still
  waiting on each poll; the watcher runs each once, or again when Life refused its pick-up (not waiting yet).
- **Usage log**: every wake goes to `wakes.jsonl`; `poc.ts summary` prints wakes per day, session and cause, with
  the time from the event to the wake.
- **Where he steps in** (`step-ins.jsonl`, also in `poc.ts summary`): his own messages in the sessions (`typed`: T3's
  `createdBy` user, read-only from T3's store as Life's T3 seat does; the first run logs the ones before it), every
  card event (`decision.answered`, `.lapsed`, `.withdrawn`; `thread` when this POC asked it), and his "I'm handling
  it" on a matter a session owns (`took`, `handed_back`, from `read_matters`' `ownerHoldsSince`, one read every 5 minutes).

Everything it keeps (token, cursors, waits, logs) is in `~/Library/Application Support/t3-life-poc/`
(`T3_LIFE_POC_DIR` to move it), outside the repo.

## Life's own agents

Since 5 Dec 2026 Life's own agents run beside this (his word): the desk owns matters and arrivals, and T3 sessions
keep only the waits they save. Overlap on one chat is accepted.

## Start

```sh
P="bun tools/t3-life-poc/poc.ts"
LIFE_STATE_DIR="$HOME/Library/Application Support/Life/state" bun life pair t3-life-poc   # prints a code
$P pair <code>                  # once; the token lands in the state dir
$P install                      # the watcher, kept running by launchd
$P main <T3 project id or path> # the main session; it opens the outcome sessions itself
```

Ask Life answered here: `"asksAnsweredBy": "t3-life-poc"` in `desk` of Life's `settings.json` (read per ask, no restart).
Remove it to give Ask Life back to Life's main session.

If `bun life pair` refuses (a checkout newer than Life.app sees a migration only the app runs), mint the same code
with `LIFE_STATE_DIR=… bun -e 'import {pair} from "./apps/server/src/host/http/oauth"; console.log(pair("t3-life-poc"))'`.

`$P summary` for usage; `tail -f ~/Library/Application\ Support/t3-life-poc/watcher.log` for errors.

## Stop and remove

- Stop: `$P uninstall` (the sessions stay in T3, asleep: nothing wakes them).
- Remove entirely: `$P uninstall --all` (also deletes the state dir and its token), archive the `Life:` threads in
  T3, then delete this folder and its lines in `tsconfig.json`, `.fallowrc.json` and `scripts/check.ts`.

## Known limits

- A new filter starts at the moment the watcher first polls it: a message landing between a session's last read and
  its wait being saved is missed.
- Cards asked through Life's own connector (not `poc.ts call`) are the owner's, not this POC's: their answers wake
  nothing. Sessions are briefed to ask through `poc.ts call --thread`.
