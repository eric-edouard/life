# Status reads

Developer reference for the connector's JSON status reads. Most people never need it: Life.app's menu bar shows each
integration's state.

Four read-only tools on Life's connector (`/mcp`) let a private page show whether Life works, what it ran, every
change to the memory and the evidence behind an observation. The CLI has the same reads, from the same code: `bun life status` and `bun life memory
runs | changes | observation`. Code: `apps/server/src/host/status/life.ts` (status), `apps/server/src/memory/runs/run-log.ts` (runs) and `apps/server/src/memory/reads/changes.ts` (changes,
observation). They run no model, write nothing, log nothing and send nothing (a test checks the code; the connector logs each
call as `mcp.call`), and read no source except, for `read_observation`, the cited unit's chat-day or mail thread-day, read again
the way `fetch` reads it (to show who sent the line), and, for `read_life_status`, the voice server's `/status/live` (its REST contract, cached 30 s with the snapshot's). Every answer is JSON, sent once as text content (no
`structuredContent`: the model would read it twice), and carries `observedAt`, the server's time.

Auth is the connector's, unchanged: a JWT for `<your connector origin>/mcp` from Life's own issuer, `life:read`, `sub` =
the owner. Without it: 401; another user: 403. The
four tools are annotated read-only.

## status

Is Life working, how fresh is its memory, what runs next. The tool answers only what needs a look (`full: true` for
the whole, which `bun life status` and the snapshot always read): `jobs` is `needLook` (those running, stuck or
failing, their records whole), the names of those `off` and `unknown` (no record, never healthy; a source's own jobs
count only when this install keeps the source) and a count of `ok` (the last run succeeded). `full` adds each job's
earlier failures and every step. A run omits its `children` (`read_processing_runs` lists every step). Four clocks, kept apart:

| Field | Clock | From |
|---|---|---|
| `capture.voiceOkAt` | the watcher folds the voice server in as it arrives | `derived/watch/health.json` |
| `capture.archive.{whatsapp,line,instagram,messenger,linkedin,telegram,github,notes}` | last copy into Life's archive (a new message or note version), not a health check | each store's newest `seenAt` (`lastCopied`) |
| `capture.lastTriage` | the last run that judged units (the episodes step since 18 Oct, its counts per source under `sources`; the key keeps its name) | derived/log |
| `extraction` | nightly | derived/log, `memory.extract` |
| `consolidation` | pages: nightly (or a hand run) | derived/log, `memory.pages` |
| `capture.phones` | each phone's newest heartbeat, as the voice server holds it | voice server `/status/live` |
| `indexBuiltAt` | last written: by the watcher on any voice server change (its units' rows) or newer input (the whole index), and by each processing run: **not new memory** | index file time |

- `watcher.state`: `ok` (a good poll in the last 15 min), `not-polling`, `off` (no voice source), or `unknown` (no
  health file).
- `extraction`, `consolidation`, `nightly` each give `latest`, `lastOk`, `lastFailed` (whole run records, see
  `read_processing_runs`) within the last `lookbackDays` (7) of logs; null means none recorded in that time, not success.
- `capture.phones`, newest first, each phone heard from in the last day (none: the last one there is): `model`, `observedAt` (when it reported), `backlog.pages` (Pendant pages the phone still holds) and
  `uploads`, why speech may be late, as the phone counted it: `unsentSeconds` (kept speech the server doesn't have),
  `failing` and `lastErrorStatus` (the server's HTTP status; absent when the phone itself failed), `heardThrough` against
  `storedThrough` (how far analysis reaches in the audio stored on the phone), `failedJobs` (analysis given up until the
  app's next launch) and `heavyWorkAllowed` (false while Low Power Mode or heat holds analysis and uploads). Passed on
  as data, judged by the reader. Empty before any heartbeat; `{error}` when the voice server can't be read or isn't set up.
- `processing`: `running` while a run holds the lock (`since`, the `processingRun` and the step in progress as `processingStep`), else
  `idle`.
- `nightly.state`: the guard's record (`date` in the Mac's current zone, `status`, `attempts` of `maxAttempts`, `okAt`).
- `nightly.next`: `{earliest, latest, why}`. The nightly tick runs every 30 min, so a run is expected
  between the two if the Mac is awake and the lock is free; `why` says "retry 2 of 3 after a failure", "3 failures
  today: no more tries until tomorrow" or "today's night succeeded". Not a countdown.
- `backup`: the backup record, or null. `okAt` is snapshot success; only `verifiedAt` and `verifiedSnapshot` prove verification. `verifyError` retains a failed check. A newer unverified snapshot never replaces the verified timestamp.
- `jobs` (the whole answer): one latest record per named background operation: cadence (`every`), status timeout (`timeout`), `pid`, pending `startedAt`, independent `lastOkAt`/`lastFailedAt`/`lastError`, and consecutive failures. Read-time `state` is `off`, `running`, `stuck`, `failed` or `ok`; no record means unknown, never success. Detailed diagnostics stay on the developer read; status cards show plain approved words.
- `timeZone`: the Mac's, read at each call (`systemZone`), shared by the job dates and the nightly forecast.

## runs

Processing history, newest first: `{items, count, cursor, observedAt}`; pass `cursor` back for the next page until it is
null. `limit` 1-500 (default 50). `steps` picks other kinds (default: the processing runs `memory.nightly`,
`memory.backfill` and the steps `memory.repos|files|episodes|extract|closeness|pages` (`memory.triage` and `memory.infer`
until 18 Oct, `memory.details` 6–8 Nov 2026)).

A run: `id` (`<step>/<run>`, the run id being its start instant with `:` written `-`), `step`, `startedAt`, `endedAt`,
`outcome`, `input` (what it started with: `from` and `to`, the local days it read (runs before 21 Oct: `days`), `force`,
`prompt`, `model`), `window` (`{from, to}`, the local days its sources were read for), `result` (the step's counters as
it logged them: `calls`, `failed`, `cached`, `reused`, `added`, `read` per source, `agreement`…; a nightly's `listed`:
the observation ids its report held, sent or not), `errors`, and for a processing run `processingSteps`: the steps it entered, in order
(its steps among them; `run.entered` lines, since 21 Oct), the last one while it runs being `read_life_status`'s `processing.processingStep`.
A processing run lists its steps in `children`; a step names its `processingRun`. Since 21 Oct a run that made model calls has `use`,
what it spent of the owner's Codex plan, derived from the log (`useOf`): the `tokens` (`input`, cached included,
`cached`, `output`) of its model calls (each `model.run` line's) and its steps'; a metered run (a processing run, the eval
`eval`: `metered`, run.ts) also has the `quota` it read as it started and ended
(`before`, `after`: whole percents of the fuller window; null when unread, e.g. on the claude engine, and `after` while
it runs). The nightly email has a line per processing run of the last 24 h.

`outcome`: `ok`; `failed` (it ended with failures, or a processing run's `outcome: failed` with `failedAt`, the step that
stopped it); `running` (no end yet, and it started after the lock was taken); `unfinished` (no end and nothing holds
the lock: interrupted, or killed). Old errors with no run id are their own entries (`startedAt` null), or join the
processing run they fell in.

Each run in the list is whole; what a step wrote is `read_memory_changes` with its `run` (its `id` as given, or the bare run id). A
processing run writes nothing itself: open its `children`.

```json
{"id":"memory.extract/2026-10-16T11-12-49.565Z","step":"memory.extract","outcome":"ok",
 "startedAt":"2026-10-16T11:12:49.565Z","endedAt":"2026-10-16T11:13:16.894Z","window":{"from":"2026-10-16","to":"2026-10-16"},
 "input":{"days":1,"prompt":"memory-extract.v2"},"result":{"calls":1,"failed":0,"read":3,"cached":0,"added":7},"errors":[]}
```

## Hey Life readiness

`read_hey_life_readiness`, his token only (an agent's is refused; the tokenless server has none): deterministic Hey Life
readiness and missed-wake recovery refs for his phone (`readHeyLifeReadiness`, `host/status/hey-life-readiness.ts`).
No model call, no telemetry, nothing leaves the computer; IDs, counts and times only, never words:

- `observedAt`: server time (UTC ISO).
- `wakes`: `{verified, refusedForVoice, windowDays}` over the last 7 days from ledger watch asks (deduplicated by
  `wakeStart`; continuations, presses, `notYou`, `noRequest`, `wordsFailed` and superseded silent ends excluded).
- `provider`: `{lastAnswerAt, lastFailureAt}` from main-session run ends in `agent-service.sqlite` (`thread_entry`:
  real provider answers with `turn_id`, and `PROVIDER_FAILURE` / structured `StoredFailure` failures; ignores empty
  presses, Stop, voice refusals and local stream/host errors).
- `voiceServerReachable`: whether the local voice server answered `/status/live` (30 s cache shared with `read_life_status`).
- `missedWakeTurns`: `{jobId, turnIndex, at}[]` over the last 30 days from voice-refused ledger asks (exact `turnRefs`
  on new refusals, explicit `wakeTurnRef` on silent `voiceUnknown` ends, first-turn `parseTurnRef` recovery from
  `span.ref` on historical ordinary refusals; historical marked ends without `wakeTurnRef` contribute only when
  authoritative speaker data shows one unidentified turn overlapping `wakeStart`, never the whole recording;
  deduplicated by wake start and turn; continuations and superseded ends dropped).


## Where a Hey Life request ends

`read_hey_life_request_end`, his phone's Life app only (an agent's, another app's and the main session's are refused):
`lines`, the live words since the wake (1 to 200 lines, none blank, 6,000 characters in all), to `{intent, last}`:
`intent` is `"request"` (with `last`, the number of the last line still said to Life), `"cancelled"` (spoken cancel),
`"no_request"` (accidental wake), or null on no answer. One call on the `instant` tier, at most 3 seconds, never asked
again, nothing kept (`readHeyLifeRequestEnd`, `host/status/hey-life-request-end.ts`; `SECURITY.md`, "What leaves the Mac"). The same reader also screens initial
wake-word asks on the live and batch paths before running a main-session turn.

## today's screen

`read_screen_words_today`, his token only (an agent's is refused; the tokenless server has none): the windows Life read on his
computer's screen today, for Settings → Computer → Remember the screen, never the words (`readScreenWordsToday`,
`host/status/screen-words-today.ts`; the computer's own window prints it with `life computer-screen today`).
`from` is when his day began, `count` the windows, `marks` each one newest first (`at`, `app`, `appName`, `title`), and
`apps` those seen today or left out (`app`, `name`, `excludedAs`: the `screen.excludedApps` entry that leaves it out, or null).

## resource samples

`read_system_resource_samples`, his token only (an agent's is refused; the tokenless server has none): what loads the computer Life runs on,
`{hour, latest, observedAt, computer}`. `hour` is the last hour's samples, one a minute, oldest first; `latest` the newest. Each
is the watcher's `resource.sample` line (`sampleResources`, `host/watcher/resource-sample.ts`), his own Life only:

| Field | What |
|---|---|
| `time` | when it was taken (UTC) |
| `procs` | per group of Life's processes, `[cpu %, rss MB]`, the CPU % of one core over the time since the sample before (none is taken in a start's first minute; before 24 Dec 2026 it was `ps`'s momentary figure, too high for `life.watch`): `life.<command>`, `voice.<helper>`, `embedder`, `describer`, `foundation`, `homeserver`, `bridge.<network>`, `agents` (the agent service's embedded T3 server, by its bundled `bin/node` (`node.exe`): every registered agent's runtime and every tool it runs, all agents together). A process is known by the program at the start of its command line (a bridge by `LIFE_BRIDGE`, set at launch), never by words in its arguments, and counts under its nearest named ancestor; anything else is left out. The environment is read only for the bridges (a second, targeted `ps -E`). Windows reads only the tree under Life's supervisor, a bridge told by its folder, and `rss` is the working set |
| `footprintMb` | the same groups' physical footprint in MB (`proc_pid_rusage`): what each really costs, compressed and swapped pages included, which RSS leaves out. Absent on older samples; a group none of whose processes could be read is left out. On Windows, private memory (`PrivateUsage`), paged out or not |
| `cpuPct` | the whole computer's processor use (%) since the sample before: the change in `os.cpus()` times, never load average |
| `load` | 1, 5 and 15 minute load |
| `memFree`, `swapMb` | free memory (%), swap used |
| `memPressure` | macOS's own memory pressure level (`kern.memorystatus_vm_pressure_level`: 1 fine, 2 tight, 4 critical); Windows has none |
| `diskFreeGb`, `diskTotalGb` | free and whole size of the disk (`df -k /`; a Windows PC: the drive Life is installed on) |
| `battery`, `power` | battery %, `ac` or `battery` |
| `thermal` | `nominal`, or the warning level |

A field is null when its tool failed (or, for `battery`, there is none); never a made-up 0. Windows reads its sample in the watcher itself (`host/platform/resource-windows.ts`, kernel32 and ntdll, no child process); `load`, `swapMb`, `memPressure` and `thermal` are null there.

`computer` is what the phone's Computer page draws (`computerLoadOf`, `host/status/computer-load.ts`; levels are worked
out there alone): `cpu`, `memory` and `disk`, each `{percent, level}` (percent used; level `fine`, `orange` or `red`),
the disk with `freeGb`; a part is null when the newest sample is over 3 minutes old or lacks its reading.

| | `orange` | `red` |
|---|---|---|
| `cpu` | above 80% in every sample for 5 minutes | above 95% for 15 minutes |
| `memory` | pressure 2; with no pressure level (Windows), above 85% used | pressure 4; above 95% used |
| `disk` | under 10% free | under 5% free |

It reads back from the end of today's log file (and yesterday's across midnight) until a line older than the hour,
never a whole day. A local model's run is its own line, `model.local` (`describer`, `foundation`: duration, requests,
whether the model ran for every request: Apple's from its replies, a refusal counted as run).

## model spending

`read_model_spending {month?}`, his token only (an agent's is refused; the tokenless server has none): what Life costs in one
month (default his current one), decision 83's wire. Two bases, never added: `meteredUsageCost` (a provider's dollars; the Mac's
models at $0) and `estimatedListPriceCost` (his Claude and Codex plans' tokens at list price, `core/prices.ts`). An amount is
`{amount, currency: "USD", basis}`. `today` and `month` are metered; `days` each day held (the current month: the 1st to
today, read live until the night rolls a day up into `LIFE_STATE_DIR/spending/<day>.json`; a past month: its day files
only); `byProvider` (`meteredUsageCost` or `estimatedListPriceCost`, `tokens`, `hasCompleteCostData`: false when one of its spends came without its
amount, what was reported still counting); `byKind` (`night`, `daytime`, `agents` (their models), `web_search` (their searches, its own row), `voice`; the agents in `tokens` and `estimatedListPriceCost`, the rest `meteredUsageCost`); `topMatters`, at most 5 by tokens, with `tokens` and `estimatedListPriceCost` (a turn's matter is its assignment's);
`openRouter` when anything of his runs on it: `creditLeft` (only with OpenRouter as his engine: the check `read_integrations`
makes), `memoryAndVoice` (metered, with `monthEnd` after four closed days: their pace, from the month's first day with any, carried to its end) and `agents`
(at list price: the embedded T3 reports no charge, so it is never added to metered dollars). Reads at
most one month: its day files, live days and the agent service's turns ended in it (`turn_by_ended`). `read_registered_agents`
gives each agent its current session's `spending` (`since`, `tokens`, `estimatedListPriceCost`, `provider`), `read_matter` its
agents' turns' (`tokens`, `estimatedListPriceCost`).

## agent work

`read_agent_work`, his token only, versioned (`ifNot`): the phone's overview of agents' work (`agentWorkOf`,
`host/agents/agent-work.ts`). `running`, every worker's open turn (never the main session's: his Life tab is its
conversation), and `finished`, workers' turns ended in the last 10 minutes. Each: its `title` (its matter's, else his words
for it, else its quiet line), `doing` (its task list's running step, else its quiet line), `steps` (`{done, total}` from the
turn's own task list, `turn_plan`; null when it wrote none this turn), `eta`, `since`, `isStarting`, `isSilent`, `matter`,
and for finished turns `endedAt` and `outcome`. Each also carries `runsOn`: the T3 provider kind (`driver`), its catalog label and the model, as T3 names them, so the phone draws the provider's mark. Also returns `pillBlocks` (up to 3 in-memory declarative status blocks published by approved `pill` plugins via `host.setPillBlock`, rechecked against installation authority on read). A slim read of the agent service's
store for a poll: no people, matter book or spending.

## integrations

`read_integrations`, his token only on the connector (an agent's is refused; the tokenless server has none), on `/reads` for the main session and a worker's full turn, and `/status/integrations`
on the local port: what he can turn on and where each stands, for setup and onboarding (`integrationsNow`,
`host/integrations/integrations.ts`). One row each for the AI, voice, the pendant, every source on this system and every messaging
network: its `requirements` in the order he meets them, each with `done` read now (his credits' `isUnread` when the balance couldn't be read), and its `state` (`off`,
`waiting_on_user`, `connecting`, `working`, `broken`) with `why` in plain words, both `integrationHealthOf`'s, the same
judgement the menu bar's dots show. A source also carries `holds` (what it holds, one line: "48,000
messages since 2014") and `backfill` (the year it reads and its hours left, or "Import paused: ..."); the AI carries
`howFarBack` (`choices`: three ranges, each its `from` day, `label`, `tokens`, `hours` and `usd` when billed, and `picked`,
the day he chose, written with `change_setting`'s `backfillFrom`). A row setup never offers (Gmail, Apple Health, Payments,
an export not imported) carries `isHiddenInSetup`, so no setup keeps its own list. A confirmed need can include a settings link (`fixAt`) or a computer step (`openStep`). Each agent turn reads connections alongside the screen and permissions for at most a second. A timeout gives no advice. Agent reads bypass the app caches for bridge, engine, voice and local setup checks. The apps cache these reads (newest 3 s, bridges
15 s, the engine check 1 minute, voice 15 s, holding and a source's lines 1 hour).

At the start of a turn, Google account and grant checks use the same consent revision as the apps. An agent’s explicit
`read_integrations` call checks Google again if Life uses it, including changes made outside Life. It allows two seconds
per command and leaves the app caches alone. A failed check or consent change during the read gives no sign-in advice.

## changes

Every change to the memory, past a cursor: `{items, count, remaining, cursor, observedAt}`. `count` is the items
returned; `remaining` the matching items past the new cursor (same filters). Keep the last cursor to refresh: a
refresh from it returns only what was appended since (about 40 ms).

Every item: `id` (stable: `observations/2026-10#1234`, `corrections#24`, `page:<sha>:<path>`), `type`, `record` (the
ledger line as written; a page change: its `sha`, `path`, `subject`), `recordedAt` (when Life recorded it; for an
observation, the start of the run that wrote it), `happenedAt` (when it happened in the owner's life: the cited line,
the owner's request; null for Life's own acts), `run` and `about`. By type:

| `type` | One item per | Also |
|---|---|---|
| `observation.extracted` | line of `observations/*.jsonl` | `status` |
| `observation.superseded` | supersession | `record.why` null when either observation was deleted (written from his deleted words) |
| `correction.<kind>` | owner correction | `reflected` |
| `inferred_person` | `people-inferred.jsonl` line | `used` (confidence ≥ 0.5), `current` (latest for one of its names and handles); an evidence item from a unit a deletion reached (deleted whole, read under a hash it changed, or a voice unit or chapter holding a turn he deleted or cut) is `{unit, deleted: true}`, no quote |
| `ledger.ok` / `ledger.failed` / `ledger.duplicate` | `ledger.jsonl` line: Life's act, or the owner's own change in his to-do list (`record.via` `todo_list`); intents and imports are not in the feed | (`record.error` starting `partial:` on an ok add or edit that lost a field) |
| `ledger.ask` | an ask for the agent in `ledger.jsonl` | `record.after.confidence` (`high`, `low`), `record.after.conversation` and `turns` for speech; `about` `task:<its id>` |
| `ledger.update` / `ledger.reply` (and until 20 Oct `ledger.nudge` / `ledger.steer`) | an old agent line in `ledger.jsonl`, none written since 2 Nov 2026 (`record.target`: the ask, or `chat` for a reply on none) | `record.after` (`docs/SCHEMA.md`); `about` `task:<the task>` |
| `fact_check_answer.true` / `.false` / `.partly` / `.outdated` / `.skip` / `.undone` | `fact-check-answers.jsonl` line (the owner's answer to a fact check; a false or partly hides its observation, an outdated retires it) | |
| `page.changed` | committed change of one page file | `added`, `removed`: the page's text lines, the owner's plain lines included (frontmatter left out; a commit that changed only frontmatter has both empty) |

Filters: `types` (types or prefixes: `observation`, `correction`, `ledger.failed`…), `about` (`person:<id>`,
`area:<id>`, `project:<id>`, `task:<id>`: one ask and, before 2 Nov 2026, its agent's updates and replies), `run`, `since` (recorded at or after). A
filter narrows the items, never the cursor's reach: every match is still returned, page by page.

- **Status** of an observation: `hidden` (the owner said wrong or not important: `correction`, `note`), `gone` (its unit
  no longer exists, a conversation regrouped, or a code rule drops it now), `replaced` (its unit was read again; the
  newer extraction counts), `retired` (superseded: `by`, `why`, null when `by` was deleted; `by` itself when the owner said it is outdated (a fact-check answer or a correction); still
  indexed, still cited on its page, never new there), or `active`. Retired and active carry `hiddenOn`: pages it is
  hidden on (pages carry importance 2+ only). It is the rule the index and the pages go by (`observationStatusOf`,
  `apps/server/src/memory/observations/observation-status.ts`), so it says what they show. An observation only a frozen section cites (its add-on is off: `isCitedOnlyByFrozen`) keeps its status: the feed leaves its items out and `read_observation` refuses it. An observation is a model's reading of the source with its quote
  checked against it: `active` is not "verified", and `confidence` is the model's own.
- **Reflected**, for a correction: has it reached the index and the pages yet? Exact for `wrong` and `not-important`
  (the observations are gone from the index and from the pages) and `keep-mine` (the line is on its page). `null`: does
  not apply, no index, or a correction of a person's name or handle (not tracked). A correction is recorded at once; it shows after the
  next index (within the minute: the watcher rebuilds it when a correction is newer than it) and the next pages run (the night).

**Cursor.** Opaque; it counts the complete lines read from each source (corrections, supersessions, inferred, actions,
fact-check-answers, each month of observations, then page commits). The ledgers are append-only, so a line never moves: a page ends
exactly where it stopped, a line appended to any source meanwhile is picked up, none twice, and a line still being
written waits for the next read. Items come source by source; sort by `recordedAt` to show them. A cursor past the end
of a ledger (one shrank, which the rules forbid) is an error, never a silent restart. Page changes are counted in `git
log` order of the data repo (`OWNER_DATA_DIR`): amending or rebasing a commit that touched `memory/pages` would shift them
silently.

## observation

One observation with its evidence: `observation` (the version that counts: the latest extraction, else the last line),
`status`, `versions` (every line of it in the ledger, with run and status), `unit` (id, source, conversation or chat
key, title), `read` (how to open the source with the existing readers: `{tool: "fetch", id}`, and for a chat
`{tool: "chats", chat, from, to}`; these redact secrets), `speaker` (`filed` at extraction with its readable `name`;
`handle`, the cited message's sender read again from its chat-day, as `fetch` and extraction see it; `now`, who that
is with today's directory and corrections, so a mapping corrected since shows here),
`subjects` (as resolved today, each `filed` or not, an inferred person with its `confidence`), `corrections` (that hide
it, or about its speaker's handle), `replaces` (the observations it retired; if it was retired, `status` says by
what), `pages` (the page lines citing it now) and `index` (`holds`, `supersededBy`).

## What is not covered

- Processing runs before 16 Oct 2026 logged only their failures: no start, steps or result. Step runs (triage, now episodes,
  extract, infer, pages) are complete from 14 Oct. derived/log is never rotated.
- No record of each index rebuild (only the file's time). The archive's failures are in derived/log (`archive.<store>`:
  `run.error` when one starts, `run.end` when it ends), not in `read_life_status`.
- `about` matches the refs an item carries: an observation's filed subjects, speaker and area; a supersession's page
  (none when extraction retired it); a correction's page or people; an ask's and its old agent lines' `task:<id>`. Not the
  subjects of the observations a correction or supersession names.
- Page changes appear once committed (the nightly commits them); an uncommitted hand run of `pages` does not show.
- Units are not in the feed (they are rewritten, not appended): read them with `read_day`, `search`, `fetch`.

## ChatGPT Sites

Checked 16 Oct 2026 against learn.chatgpt.com (Data and connections, Publish and share, the enterprise page); the Help
Center articles on supported connections returned 403. What is stated: a Site reads connected data with **each
visitor's own connection and permissions**; plugin use must be enabled in the workspace, and the Site private to it;
when a connector returns a cursor, Sites fetches the next page with a "Load more" action; Sites manages caching. What is
**not** stated: whether a custom MCP connector added by URL (like Life's) is eligible, which plans allow it, size
limits, or whether structured output is used. So end-to-end compatibility is unverified: it needs a test in the
owner's workspace.

What holds either way: only the owner's token passes, so other workspace members get 403 even if the Site is shared,
and nothing is copied into a shared cache by Life. Live reads need the Mac online; a Site that keeps a last-known
snapshot must date it and mark it stale, and where it is stored is a separate decision.

# The menu bar and the setup window

Life.app's menu bar and setup window (`apps/mac/Sources/LifeApp/`), native SwiftUI, read the integrations
(`/status/integrations`), read and change settings (`GET /status/settings` from `setup/settings-view.ts`,
`POST /status/settings` through `settings-gate.ts` with `from: "tap"` and optional `confirmed: true`), read and toggle on-demand semantic search model download progress (`GET /status/embedder`,
`POST /status/embedder` through `settings-gate.ts` with `by: "tap"`, status derived purely from disk state in
`host/processes/embedder-model.ts`), watch and acknowledge computer handoffs (`/status/handoffs`,
`POST /status/handoffs/ack`, `POST /status/handoffs/open`, `POST /status/handoffs/dismiss`), read the [host activity](#host-activity), run local messaging bridge sign-ins
(`POST /network/sign-in` on `LOCAL_PORT`, gated by loopback `Host`, no `Origin`, and `local.key`), wait on owner events (`POST /events/wait` on `LOCAL_PORT`, read-only, `wait: 0` for an initial cursor or held until news/disconnect, capped at 32 concurrent holds), and act through the
helper's commands (`init`, `ai`, `settings set`, `backup start`, `pair`, `connect-google`).

- **Code.** `apps/server/src/host/status/snapshot.ts` reads each part that can break (sources, capture, truth, outputs, the
  agent service) into cards (`snapshot`, what the nightly reads for its alerts); a source's card is its descriptor's (`SOURCES`:
  `label`, `silentAfter`, `newest`, each read by the source's own module), the archive's and the watcher's probes are
  `apps/server/src/host/status/mac.ts`. `apps/server/src/host/http/status-reads.ts` serves the integrations as JSON on
  the local port only (`/status/integrations`), behind the local key, in the gateway (`host/gateway.ts`).
- **Health.** Broken vs quiet (`toneOf`, `host/integrations/integration-health.ts`): red only when Life can't read or run a part; silence is grey, amber past its
  source's `silentAfter` (Pendant 6 h between 08:00 and 01:00, WhatsApp and iMessage 24 h, Mail 12 h, LINE, Instagram, Messenger,
  LinkedIn, Telegram and Git 3 d, Notes 7 d). A source's state is `integrationHealthOf`'s (`host/integrations/integration-health.ts`): a
  requirement not met (a permission, its keys, signing in), then `missing()` (set up?), then its real read, `newest()` (its own
  store read now), and its bridge's check; a failed read is red with its error.
- **The menu.** Each enabled integration has a dot and a status line, with problems first. Click the row for help or, when
  the permission check fails, to open Full Disk Access. Sign-in remains a separate button. A failed refresh hides stale rows.
  A missing Photos library has its own explanation. While WhatsApp awaits its first local copy, the menu and snapshot
  show it waiting unless a permission, archive incident or bridge failure needs attention. Life’s L flags broken integrations. Open Life, a Voice submenu (export recordings), Set up Life…, Pair an app… (the pairing QR
  and the pairing code for any app), Teach Life your voice… (once Life is set up), Quit Life.
- **Setup.** Opens when a person opens Life while it is not started, before setup's last page was reached, or while a backup key waits to be saved; each step is skipped when its answer is known
  (`docs/design/2026-11-28-onboarding/`). The owner picks or keeps the web address before pairing the phone
  (`backup -> address -> pair`, shared with Windows), then scans the pairing QR to finish setup; when reopened after
  pairing, the web address step's Done closes the window.
- **Look.** Life's brand (`docs/brand.md`, DM Sans bundled from `assets/fonts`), dark only.

# Host activity

Everything this host takes in, works out and does, at three levels (`host/status/host-activity.ts`). Nothing is stored for it: it is read from the log, the sources and the action log. The raw `/status/activity*` routes stay local (`LOCAL_PORT`, loopback `Host`, no `Origin`, `local.key`); the worded overview routes (`/status/overview/activity`, `/status/overview/words`) also reach the owner's paired Mac app (`appKindOfAuth === "macApp"`, `host/http/mac-overview-routes.ts`). No agent, phone or ordinary paired app reads them.

| Route | Answers |
|---|---|
| `GET /status/activity?day=2026-12-22` | One local day (today by default) by hour, layer (`capture`, `memory`, `agents`, `host`) and source: `items` that came in, `units` of memory written, log `lines` and `failures`. `unreadable` names the sources that could not be read, so a missing count is never a quiet day. |
| `GET /status/activity/events?cursor=&limit=&layer=&source=&id=` | Every log line, newest first, whole under `line`, with what Life did on his word between them (`kind: "act"`). `id` keeps the lines that name a unit, matter or run. A page may be short or empty: read on until `cursor` is null. No words of a message or an act; a failed line has its error as the log keeps it, which can name an account or a path. |
| `GET /status/activity/content?id=&from=` | The words behind a unit id a line names (as `fetch` reads it, a page at a time from `from`) or an act's event id. |

- Items are counted by their own date with his deletions applied and hidden sources left out. An edit, a regrouped conversation or old mail fetched today is not new today, and an imported export is its import's run, not its messages' old dates.
- A source that fails is in `unreadable`, never logged by this read: a refresh would fill the log it shows.
- A line about deleted or hidden words stays, since it holds none of them. Its words do not open.

# Life's window

What Life's own window shows, on a Mac, on Windows, and in the Overview pane of Settings in the owner's paired Mac app (`wire/overview.ts`, `host/status/read-overview.ts`; the plans are `plan/2026-12-22-computer-overview.md`, `plan/2026-12-28-mac-original-overview.md`, and `plan/2026-12-28-mac-one-settings.md`). The host decides every word, state and button, the apps only draw. On `LOCAL_PORT` it uses local admission; on the connector (`host/http/mac-overview-routes.ts`) it requires the paired Mac app's token (`appKindOfAuth === "macApp"`), rewrites computer references to the paired computer's name, and allows only `turn_on` and `choose` on `/overview/press` (leaving `key-unsaved`, exports, imports, `continue_import`, `pair-link`, and local-screen actions local-only). Nothing is stored.

| Route | Answers |
|---|---|
| `GET /status/overview` | `Overview`: the headline and every node, each with its words, health, facts and one button. 503 while what is connected is still being read, 15 s at most: ask again. |
| `GET /status/overview/activity?layer=&cursor=` | `ActivityPage`: the log in plain words, newest first. Upkeep is left out, and the same thing again is one line with `times`. `layer` is one of the four, or `full`: every line. Read on while `cursor` is set, even when a page is short. |
| `GET /status/overview/words?id=&from=` | `ActivityText`: one saved conversation for reading, names in place of ids. `more` is where to read on `from`. |

- Each fact has its own read, kept a few seconds to minutes and bounded in time (`fact-within.ts`). One that fails or hangs is "Unknown" or left out, and never an answer of 0 or "stopped".
- Every `LogKind` has words or is marked `NOT_SHOWN` in `activity-words.ts`: a new one does not compile until someone decided.
- A task, a question or a person is named as it may be shown now, through the readers that leave out what he deleted and hid. `words` and `detail` never hold an address, a number, a path, an id or an error's own words; `raw` is the log's line as written.
- On Windows, the window is a page and can't call this port (no `Origin` passes): the setup server passes `/status/overview`, `/status/overview/activity` and `/status/overview/words` on to it, and nothing else (`host/windows/overview/overview-page.ts`).
- On Windows a messaging network shows as on a Mac, by its bridge.
