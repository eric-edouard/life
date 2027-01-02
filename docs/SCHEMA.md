# memory/ (in the data repo, `OWNER_DATA_DIR`): what the files are

Reference: every file in `memory/`.

Life's long-term memory, written for a future system that has never seen this code. The enforced copy of every record below is its zod schema in `apps/server/src/records/` (truth, ledger, sources, units,
episodes, observations, fact checks), with source names in `core/source-name.ts` and fixed identity labels in `core/life-names.ts`.
Everything is plain text: JSON Lines (one JSON object per line), UTF-8. Times are ISO 8601 with a zone; dates
(`YYYY-MM-DD`) and local times are where the owner was at that instant (`zones.jsonl`), whatever zone the Mac is in
when they are read again. Every record has `schemaVersion`; a record a model judged says
which model and which prompt version (`prompts/<name>.md` in the code repo) did it.

Each schema's file in `apps/server/src/records/` (`scripts/gates/layer-homes.test.ts` keeps this list whole; shapes that
cross a boundary and are never stored live in `apps/server/src/wire/`):

| File                                                                                                                                                                                                                    | What it holds                                                                                      |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `records/unit.ts`                                                                                                                                                                                                       | units (`memory/units/`), with their thresholds                                                     |
| `records/verdict.ts`, `records/file-entry.ts`, `records/zone.ts`, `records/memory-label.ts`                                                                                                                             | a unit's verdict, a source file's entry, his zones (`zones.jsonl`), his labels (`labels.jsonl`)    |
| `records/episode.ts`, `records/observation.ts`, `records/situation.ts`, `records/persona.ts`, `records/history.ts`                                                                                                      | episodes, observations, situations, personas, histories                                            |
| `records/communication-style.ts`, `records/plugin-source.ts`, `records/publication.ts`, `records/model-analysis-result.ts`                                                                                              | communication styles, plugin sources, publications, stored read replies                            |
| `records/appointment.ts`, `records/ledger-entry.ts`, `records/owner-change.ts`                                                                                                                                          | appointments, the actions ledger, the owner changes                                                |
| `records/fact-check.ts`, `records/eval-score.ts`                                                                                                                                                                        | fact checks and his answers, the eval's scores                                                     |
| `records/matter.ts`, `records/matter-event.ts`                                                                                                                                                                          | matters (the matters rebuild owns them)                                                            |
| `records/registered-agent.ts`, `records/chat-mark.ts`, `records/source.ts`, `records/people-file.ts`, `records/organizations.ts`, `records/chats.ts`, `records/areas.ts`, `records/project.ts`, `records/owner-text.ts` | the agent service's agents, chat marks, source events, truth/                                      |
| `records/extracted.ts`, `records/unresolved.ts`, `records/supersession.ts`                                                                                                                                              | extraction runs, unresolved mentions and superseding observations (`memory/`)                      |
| `records/correction.ts`, `records/inferred-person.ts`, `records/contact-person.ts`, `records/imported.ts`, `records/closeness-line.ts`                                                                                  | correction, inferred-person, Contacts, assistant-import and closeness append histories (`memory/`) |
| `records/appointment-event.ts`, `records/fact-check-answer.ts`, `records/chat-read-through.ts`, `records/chat-filter-reading.ts`                                                                                                                          | appointment events, fact-check answers the derived chat read-through file and the chat filter readings                      |
| `records/fields.ts`, `records/icon-pick.ts`, `records/learned-skill.ts`                                                                                                                                                 | parts the records share (field shapes); Life's icon picks (`icon-picks.jsonl`); learned skills (`learned-skills.jsonl`) |
| `wire/agent-status.ts`                                                                                                                                                                                                  | never stored: an agent’s activity projected from its stored lifecycle                              |
| `wire/answer-icon.ts`, `wire/life-icons.ts`, `wire/matter-id.ts`, `wire/main-session-wire.ts`                                                                                                                           | never stored: the answer icons, Life's icon set, a matter's id shape, the main session's wire      |

A measured copy’s attempted writes and wake/session pointers use `core/replay-intent.ts` and `core/replay-wake.ts` in its `state/replay/`, never the live memory. Their pure schemas remain below the copy guard and writer.

The raw material stays in its own app (the voice server, Messages, Mail). These files hold ids, refs, hashes,
metadata, the voice server's own chapter summaries (on the chapter units stored before conversation-days), short model verdicts and, in observations, short verbatim quotes; never
whole transcripts or message bodies (but an ask's words, `ledger.jsonl`).

## Words used below

- **Type**, what a unit or observation is. One of: `to_do` (To-do), `promise` (Promise: the owner
  promised someone to do it), `waiting_on_someone` (Waiting on: someone owes the owner something), `choice` (Choice), `about_a_person` (About someone: who they
  are, how they're doing, gift ideas), `preference` (Preference: what someone likes or dislikes, the owner included),
  `idea` (Idea), `news` (News: something changed in an area: status, problem, progress), `nothing` (Nothing).
- **When**, a date or deadline (`YYYY-MM-DD`) any type can carry, or null.
- **Area**, one of the owner's life areas: an `id` (slug) from `truth/areas.yaml`, or null when none fits.
- **Importance** 0-3: 0 nothing to keep; 1 keep searchable only; 2 worth a line on a person or area page; 3 the owner must
  act or must not forget. An open to-do or promise of his is listed at any importance.
- **Entity refs**: `person:<slug>` (`truth/people.yaml`, or an organization of `truth/organizations.yaml`: one id
  space), `project:<slug>` (`truth/projects/`), `area:<slug>` (`truth/areas.yaml`).
- **Organization** (`truth/organizations.yaml`, optional): `id`, `name`, `aliases`, `relation`, `handles` (as a
  person's), `domains` (host names: an address in `handles.email` is it, another at a domain stays a person), `people`
  (`[{ id, role, until? }]`, `until` a year or a `YYYY-MM-DD` once they left; none: there now) and `projects`.
- **Project** (`truth/projects/<id>.md`, frontmatter then his notes): `id`, `name`, `area`, `status` (`active`, `waiting`,
  `parked`, `done`, `dropped`), `people`, `chats`, `repos`, `deadlines`, and `goal` on a one-off project only: his ask,
  word for word (within the `said` that wrote it). `done`: its goal reached; `dropped`: not, the reason in its notes.
- **Picture pick**: a person or an organization may carry `pictureFrom`, the source whose picture shows (`contacts`, a
  source's name, or `none`: no picture); unset, or a source no longer showing one: the first they show. Only someone
  of his directory has a pick; his app's picture sheet writes it through `change_directory_entry`.
- **Birthday**: a person in `truth/people.yaml` may carry `birthday`, `--MM-DD` or `YYYY-MM-DD` when the year is
  known.
- **Called**: the owner may carry `called`, what Life calls them in every prompt and in what it writes, when it isn't
  their name's first word (`readOwnerName`); no one else's is read.
- **Languages**: a person may carry `languages`, the BCP 47 codes of what they read, in order (`["en", "fr"]`),
  written only through `changeDirectoryEntry`. On the owner's entry, what is never translated for him; absent, nothing
  is translated. An old `language:` key fails validation.

## units/YYYY-MM-DD.jsonl (layer L1)

One line per unit that started that day. A unit is one conversation-day (the turns of one recorded conversation on one
local day; or one of the voice server's chapters, stored before conversation-days, kept as stored and never built again while
its conversation is live, removed with it when the voice server retires or drops it: its conversation gets no conversation-days), one chat-day (every message of one chat on one
day), one mail thread-day, one note-day (what the owner changed in one Apple Note on one day), one repo-day (the owner's commits in one repo on one day), one device-day or one measurement-day. Deterministic code output only (no model's judgement): rebuilt by `bun life memory
episodes` for the days it covers; the conversation-days are also kept current by `bun life watch` (every change to a
conversation's turns) and checked by the nightly.

| Field                  | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schemaVersion`        | `1`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `id`                   | `unit_` + 12 hex. Stable: the same conversation-day (`lifelog` + conversation + day: the voice source's old name, kept so no id changes), chat-day (source + chat + day) or thread-day always gets the same id. A chapter unit keeps the id it was stored with (from the voice server's chapter id).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `hash`                 | 16 hex of SHA-256 over the unit's content (a conversation-day: its turn refs and marks, as Life holds no words; a chapter: as stored; chats and mail: each message's text and whether the owner sent it). Changes when the content does.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `source`               | `voice`, `whatsapp` (Life's own WhatsApp archive, which keeps messages deleted for everyone), `line`, `instagram`, `messenger`, `linkedin` and `telegram` (from Life's own archive of each network's bridge, `line.sqlite` and so on, which keeps messages deleted for everyone; refs `<network>:<room>/<event number>`), `imessage` (Messages' chat.db), `phone` (Phone & FaceTime, the latest call versions from `archive/phone.sqlite`, table `calls`), `mail` (Apple Mail), `notes` (Apple Notes, from Life's own archive, `notes.sqlite`, which keeps every version), `github` (stored only, never read again: Life's archive of the issues and comments of the repos he once listed, `github.sqlite`; refs `github:<owner/name>#<issue>/<comment id, 0 for the issue>`), `gmail` (Life's archive of the mail of the accounts he signed in with Google, `archive/gmail.sqlite`, one row a message, never rewritten; its id is its thread and Message-ID header, `gmail:<thread>/<Message-ID>`), `git` (stored only, never read again: his commits as Life once made them, one unit per repo and day; never extracted, code caps their importance at 1), `screen` (Screen Time, from Life's own archive, `screen.sqlite`, which keeps what Biome prunes; one device-day per device, key the device's Biome id, refs `screen:<device>/<app or web: domain>/<start>`; never extracted, importance at most 1), `apple-health` (Apple Health through the voice server, derived `watch/apple-health.sqlite`; one measurement-day per local day, key `apple-health`; activity, never extracted, importance at most 1), `photos` (the Photos library, read in place; one photo-day per local day, key `photos`, refs the first and last photo `photos:<uuid>`; activity, never extracted, importance at most 1; the people Apple's People names in its photos, `unknown:<handle or name>`), `claude` and `chatgpt` (the owner's own messages in their claude.ai and ChatGPT exports, each export kept whole as an export copy in `imports/<source>/` beside `memory/` (`conversations.json`, a newer export `conversations.<12 hex of its bytes>.json`, never replaced or merged), a conversation read at its latest version; a conversation `imported.jsonl` does not keep is dropped as `not-kept`; key `<source>:<conversation>`, refs `<source>:<conversation>/<message>`), `AGENT_WORD`, stored as written (`core/life-names.ts`) (a task the agent closed done: its outcome with the owner's ask's words, the agent's report, never the owner's; code raises its importance to 2, so it is always read) |
| `key`                  | The voice server's conversation id (a live one: units of a retired conversation are removed, its successor brings its own), the chat id (a Matrix room id of a bridged network, or a WhatsApp id such as `<phone>@s.whatsapp.net`, `<id>@g.us`, `<id>@lid`), the phone source’s remote handle or `group:<JSON participant array>` (missing handles: `unknown:<call id>`), the mail thread id, a GitHub issue (`owner/name#12`), the note id, or the repo (its main folder name under the `reposFolder` setting's folder: worktrees fold into it)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `date`, `start`, `end` | Local day; first and last instant                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `title`                | The conversation label (a chapter: its chapter title), chat name, mail subject, or note title (`(shared)` after a shared note's)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `summary`              | A chapter's: the voice server's own summary (written by its model, not by Life), which marks the unit as a chapter; a repo-day's: below. Never on a conversation-day                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `marked`               | His words to Life, to keep, in it: the refs of the lines he gave Life to keep (a "hey Life" span or an ask's, a message to himself, a told line); it moves the hash, so the unit is read again, at importance 2 at least, and its text then ends with `MARKED`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `people`               | Kept unresolved, as each source names them: `unknown:<name>` for each name the voice server gives someone who speaks in it (a name given to one turn names that turn only), `person:me` when the owner speaks (not on a chapter), `unknown:<sender>` for each sender of a chat or a mail, `person:me` for the owner. Readers map them as of their day (`unitNow`, `memory/people/who.ts`); older units may still hold `person:<id>`, which maps the same                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `quotes`               | Optional source message ids quoted by reactions in this unit, so deleting a target reaches later reaction days. Prospective only: reaction units are new; no old unit needs a backfill.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `refs`                 | Where to find the raw material. A conversation-day: its first and last turn, `<jobId>:<turnIndex>@<turn start>`; its turns are the conversation's in [`start`, `end`). A chapter: `<conversation id>#<chapter id>` and its first turn. Chats: first and last message id (`whatsapp:<chat>/<message>`, `line:<room>/<message>`, `imessage:<guid>`, `phone:<chat>/<ZUNIQUE_ID>`), notes the first and last version (`notes:<note>/<version>`, the archive's rowid). Mail: every message id (`mail:<Message-ID header>`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `stats`                | `items` (messages, turns, or commits), `fromMe` (messages the owner sent, his turns, or his commits), `chars` (0 on a conversation-day: Life holds no words). Git only: `added` and `removed` (lines, without lockfiles, binaries and single-file changes over 3,000 lines) and `others` (author name -> commits; in a repo of one of the owner's projects every author's commits count, elsewhere only the owner's). A git unit's `summary` is the day's commit subjects, which makes them searchable; its refs are the first and last `git:<repo>/<sha>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `drop`                 | Absent unless a code rule dropped the unit as obvious noise; then the rule's name (`no-summary` on an older voice unit, a conversation the voice server had not summarized: such a unit is replaced by conversation-days), `not-kept` (an imported assistant conversation the import step did not keep as about the owner's life, `imported.jsonl`), `life-output` (Life's own output: its chat, the `lifeChat` setting, and its nightly report and alerts, `Life · ` mail from the `mail` setting's sender), `duplicate` (same content as an earlier unit), `too-short`, `one-time-code` (a short message with a login code, or a mail whose subject says it is one), `newsletter` (Mail saw a list id or unsubscribe link and the owner never wrote in the thread that day), `automated` (mail in a thread the owner never wrote in that day where every message is automated, `isAutomatedOf`: a no-reply sender, a bulk header or a login code, and none a transaction; `search` still finds it; the owner's agents' reports, from the `agentReportSenders` setting, are left to the model; older units hold it from before 4 Nov 2026, the same kind of mail), `not-a-person` (older units only, 4 to 21 Nov 2026: mail from no one he knew in a thread he never wrote in; a stranger's mail is now read). A dropped unit is never judged or extracted.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

`unit_quotes` inside `LIFE_STATE_DIR/memory/index.sqlite` indexes each unit’s source-qualified `quotes` by ref and day (no words), maintained incrementally with `unit_lines` via the projection engine's cursors (`projection_cursors`). Deletion seeks the named refs and reads and rebuilds only reached days, in consecutive runs. It is rebuildable and never exported (`unit-quotes.sqlite` is retired).

WhatsApp reaction read ids encode the target stanza, reaction id and instant after `reaction/`. Active reactions come from the linked bridge. Other bridged reaction read ids resolve against `reactions.eventId`.

WhatsApp bridge deletions use type 14 with `bridge-delete:<target stanza>` in the target’s stored chat. Only historical Desktop placeholders use the timestamp and direction fallback.

An active chat reaction is a source event with `isReaction: true` and `reaction: {key, onId?, onText?, onSender?}`
(`records/source.ts`). `onId` is its target's source read id; deletions and cuts scrub `onText` through that id.
`onSender` is the target author's source handle (`me` for the owner). Units name that author beside the short
quote. Quote-check attributes words inside it to that author and message, never the reactor; missing attribution is rejected.
Units render the reactor, emoji and short target quote once. Removals produce no event; incoming messages,
"someone wrote since", style samples and recent-message previews exclude reactions.

Apple Health's source events are nights and workouts, each with `at` and `until`. Overlapping sleep segments count
once; a night belongs to the local day it began. `activityDay` builds the measurement-day's timed lines, without totals.

Photos' source events are photos, each with `at` and a `photo` (`records/source.ts`): the place, address, coordinates,
scenes, text found in it, who is pictured, caption, zone, favourite, whether it is a video and Life's `description` of it
(from `photo-descriptions.sqlite` in `LIFE_STATE_DIR/memory/`: one row per photo uuid and prompt, `outcome` `described`, `failed` or `no-image`, `text`, `error`, `model`, `at`; a described row is never overwritten, a failed one is retried after a day). The photo-day's text
groups them by half hour and place (`photoDayText`, redacted); its hash is that text, so a photo added to a group or a
new person named in Photos moves it.

## truth/me.md: What Life may keep

An optional section `## What Life may keep` in `truth/me.md`, parsed like `## Goals` (`readMe`, `memory/identity/read-truth.ts`): free text in his own words on what Life may and may not keep ("nothing about my health"). Absent or empty, there is no limit. It governs what the models write from now on, not the sources, units, archive or search index. Only he writes it. A call of a prompt that holds the `mayKeep` part gets the text as `mayKeep` in its context and is stamped `<prompt>-with-mayKeep`.

## verdicts.jsonl

The model's judgement of units, append-only, one line per unit and run, written by `bun life memory episodes` (one
call per day, with the day's episodes; before 18 Oct by a triage step of its own): `{schemaVersion: 1, unit, hash, type,
when, area, importance, topics, reason, kind?, madeBy: {engine, model, prompt, run}}`. `unit` and `hash` are the unit's `id` and
the `hash` of the content judged; `type`, `when`, `area` and `importance` as defined above; `reason`: one line from the
model saying why; `topics` (from `memory-triage.v3`, the same in v3.1; absent, read as none, before): one to three lowercase English
tags for what the unit is about, such as `philosophy`, `ai`, `construction` (code lower-cases, dashes and singularizes
them; the model is shown the 40 most used so far and asked to reuse them); `kind` (voice only): conversation,
small-talk, media, dictation, customer. Code caps a commit's importance at 1 (commits are never extracted). A unit's current
verdict is the latest line for its `id` and current `hash`: judged again when the content changes. It is reused while
the prompt version (`madeBy.prompt`: `memory-triage.v3` to v3.2 until 18 Oct, the owner's own views at 2 from v3.2; `memory-episodes.v2` on 18 Oct, `memory-episodes.v3` from 18 Oct, which also says who the day's unknown people are, `memory-episodes.v4` from 20 Oct, which weighs what goes on between the owner and the people close to them, `memory-episodes.v5` from 2 Nov, which times an episode by when it happened, not by everything about it, `memory-episodes.v6` from Nov 2026, which reads the phone's stays, makes only what happened an episode and judges only the new units, `memory-episodes.v7` from 5 Nov 2026, which links an unknown handle or name to the person in the directory it is, `memory-episodes.v8` from 15 Nov 2026, which keeps a plan he takes part in at 2 or more, `memory-episodes.v9` from 20 Nov 2026, which links a name or handle to anyone on its map, flags organizations and keeps a name the lines explain, `memory-episodes.v11` since 21 Nov 2026, which keeps an open direct ask between the owner and someone the owner knows at 2 or more, `memory-episodes.v12` from 22 Dec 2026, which leaves an order the owner gives an AI as that AI's work, never the owner's to-do) is unchanged; a day is read again when one of its units has no current verdict by that prompt, or a `reread` names one of its units after its verdict, and then only those units go in full. The chat's own project decides an `areaHint`
the model is shown (`Chat` -> the projects whose `chats` list it -> their `area`); it is a hint, never an override. A unit with no line for its current content is
not judged yet; a dropped unit's lines are ignored.

## files.jsonl

What Life read off the files messages carry, append-only, one line per file and reading, written by the processing runs
(`describeFiles`, `apps/server/src/memory/units/message-files.ts`): `{schemaVersion: 1, ref, hash, description?, text?, madeBy?}`. `ref` is where the file
was met (`imessage:<attachment guid>`, `whatsapp:<chat>/<message>`, `line:<mxc url>`, `mail:<Message-ID>#<MIME part>`, `notes:<attachment id>`);
`hash`: 16 hex of SHA-256 over its bytes. `description`: the model's one sentence on what it is and shows (`madeBy` as for
verdicts, prompt `message-file-description.v3`); `text`: the words on it, on one line, at most 1,000 characters (a photo's from the model,
without document or card numbers; a document's or a PDF's text layer read by code, with no `madeBy`; a voice note's words,
heard by the voice server's speech pipeline, at most 10,000 characters, with no `madeBy`; a line with no `text` for audio it
could not hear). The latest line
for a ref is how its message shows the file (`[photo IMG_2910.HEIC, described by Life: … | text: …]`), also once the
file is gone from the Mac. A file met under a new ref with a known hash (a forward) gets a copy of that line, with no
model call. A prompt bump reads the model's files again. Unlike the rest of memory/, this holds documents' words:
ID cards, invoices, plans.

## episodes/YYYY-MM-DD.jsonl

What happened in the owner's life: one line per episode (a trip, a dinner, a flight, a coffee), written by
`bun life memory episodes` (prompt `memory-episodes.v12`) from one day of units read together across every channel, in
time order, with where his phone stayed and the episodes of the day before that may continue into it (the same call
writes the day's verdicts). A plan is never an episode: it is a fact with its `when`. A day read again sends only its
new units in full; its episodes as they stand are the state, and the reply gives the new or changed ones and those
gone, merged into the day's file as `episodesNow` merges (`dayFileOf`); an episode by an older prompt is not state, so a
new prompt reads the day afresh. Git keeps the old files. An episode the owner hid (`wrong`, `not-important`) stays in it, and each reading of its day is shown it with his note, so it is not made again; a `wrong` one has its day read again. An episode a later day sees again keeps its id there, and the latest
day's line is its current state, and its units are those of all its days' lines. Where he was during an episode (its
stay) and which facts are its own (`readBy`) are derived, never stored. Model-owned, like `people-inferred.jsonl`.

| Field             | Meaning                                                                                                                                                                                                                                                                                                                           |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`              | `ep_` + 12 hex of SHA-1 over its day and units, or the id of the earlier episode it continues, or of the day's line by an older prompt or deleted that shares most of its units (so a reread keeps ids, and a deleted episode stays deleted). A reply judging none of a part's new units fails the part; the day stays as stored. |
| `day`             | The day whose units it was read from.                                                                                                                                                                                                                                                                                             |
| `title`           | Short and factual, naming who and what.                                                                                                                                                                                                                                                                                           |
| `what`            | One to three factual sentences: what happened and what came of it (`why`, a reason, before Nov 2026).                                                                                                                                                                                                                             |
| `within`          | The id of the episode holding it (a dinner within a trip), or null.                                                                                                                                                                                                                                                               |
| `start`, `end`    | Local `YYYY-MM-DD` or `YYYY-MM-DD HH:MM`, or null when the sources don't say.                                                                                                                                                                                                                                                     |
| `place`           | As the sources name it, or null.                                                                                                                                                                                                                                                                                                  |
| `people`          | `{ref, role}`: `person:<id>` or `unknown:<name>`; `with` (takes part), `told`, `organizer`. The owner is implied.                                                                                                                                                                                                                 |
| `units`, `copies` | The day's units that are its evidence; those that are a second copy of another (never read twice).                                                                                                                                                                                                                                |
| `importance`      | 1 ordinary, 2 worth remembering in a month, 3 a landmark.                                                                                                                                                                                                                                                                         |
| `madeBy`          | The model and prompt.                                                                                                                                                                                                                                                                                                             |

## observations/YYYY-MM.jsonl (layer L2)

The observations: small dated lines, each cited to the exact place it comes from, one per line, filed by the
month of `date`. Append-only: a line is never edited or removed; one a newer observation replaces is retired in
`supersessions.jsonl`. Written by `bun life memory extract` for kept units (importance 2 or 3; a importance-1 unit stays in the
units, searchable, but is not read in full). From `memory-extract.v3` a kept unit is read with the rest of its episode
(every unit of it worth a searchable line), and with the earlier facts about the episode's people, which it may retire.
From `memory-extract.v4` an episode is read across its days (since 19 Nov 2026 only its units not read yet, the others coming as earlier facts) and cut
between days to fit a call (a unit in several episodes with the one reaching furthest forward, of those the smallest),
and what the lines show ended is written as what happened, not as still open. From `memory-extract.v5` (20 Oct) the
`about_a_person` type (then `person`) also holds what is between the owner and someone, in someone's name, and the earlier facts it may retire
include the `about_a_person` facts of the last year about the people close to the owner (`priorFor`). The model context marks those
people `close: true` (`refContext`, `personallyClose`: a personal level inner, regular or faded: once close counts, so the backfill reads an ex's days as close ones). From `memory-extract.v6` (16 Nov) money or a thing asked for whose direction the lines leave open is written in the asker's words, never as who owes whom. From `memory-extract.v7` (20 Nov) `unknown:` names only a person: a business or a role word ("sister") stays in the text, and a near-spelling of someone on the map is that person (his yes of 20 Nov 2026: fewer "who is" asks). From `memory-extract.v8` (22 Nov) a meeting, call or appointment he will attend on a known day is a `choice` with modality `plan` and its `when`, never a `to_do` (his yes of 22 Nov 2026: no "your move" card asking him to mark a past meeting done). From `memory-extract.v9` (5 Dec) a `promise` is a thing to deliver or a step to take, never a pledge about how he will behave or feel toward someone, which is how things are between them or nothing (his complaint of 27 Nov 2026: a private pledge is no promise Life tracks). From `memory-extract.v11` (6 Dec) a pledge about his own conduct or habits is no `promise` even for a set time ("not this week", "I'll stop"); a promise names what he delivers or does for someone (his yes of 6 Dec 2026). From `memory-extract.v12` (24 Dec) a fact replaces an earlier one only when it is about the same thing (same project and same part of it, or same person's or company's plan, wait or promise); a similar topic is not enough.

| Field                                | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schemaVersion`                      | `1`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `id`                                 | `obs_` + 12 hex of SHA-1 over unit id, type, normalized quote and normalized text: the same observation from the same unit always gets the same id (read again under a new prompt, it is written again under the new run). The id stays if the unit's id later changes (`unit` and `source` are remapped), because pages and supersessions cite it.                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `unit`                               | The unit (`unit_…`) it was read from.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `type`, `when`, `area`, `importance` | As defined above (`nothing` is never an observation).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `text`                               | The observation, one English sentence, self-contained (names, absolute dates).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `quote`                              | The source's own words for it, verbatim (original language, original spelling). Code checked it is in the source text the model read, comparing without case, accents, quote style or spacing, and stores the source's exact substring. That text has secrets (passwords, card numbers, IBANs, codes) replaced by `[… removed]` first.                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `source`                             | `{channel, ref}`: channel `voice`, `whatsapp`, `line`, `instagram`, `messenger`, `linkedin`, `telegram`, `imessage`, `mail` or `notes` (ref `notes:<note>/<version>`); ref is the exact place: voice `<jobId>:<turnIndex>@<capturedAt>` (one transcript turn), chats and mail the message id (`whatsapp:<chat>/<message>`, `line:<room>/<message>`, `imessage:<guid>`, `mail:<Message-ID>`). An observation is new (the nightly email) when no earlier one cites its ref (`newSince`).                                                                                                                                                                                                                                                                                            |
| `speaker`                            | Who said or wrote the cited line: `person:<slug>`, or `unknown:<label>` (a phone, an address, the voice server's `speaker_1`, or a name the voice server knows and the directory doesn't).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `speakerName`                        | Optional, from 11 Oct: a readable name for an `unknown:` chat sender, the title of the 1:1 chat they wrote in.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `speakerFrom`                        | Optional, from 21 Oct: the handle or name the author came from (a chat sender, the voice server's id for a voice). Readers resolve the author again from it (`aboutNow`; for a fact from before it, a 1:1 chat's handle). An author who is someone else now is that person in every fact of the unit (speaker, subjects), never the owner, nor someone who still writes in that unit as themself, and their old name is swapped in the sentences (worked out at every read, never stored). A voice keeps the voice server's id; an unknown voice whose id the directory lacks resolves by the voice server's name for it, while a known one keeps its filing: a later identity fix of an author needs no new reading. A non-author misfiled in a group chat still needs `reread`. |
| `at`, `date`, `tz`                   | When the cited line was said or written (ISO with zone), its local day, and the IANA time zone that day is in (`zones.jsonl` at `at`; before 18 Oct, the Mac's when the record was made).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `about`                              | From `memory-extract.v3`: the one person or project the observation is about (`person:me` for the owner), also in `subjects`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `modality`                           | From `memory-extract.v3`: `fact`, `plan` (settled for later), `reported` (someone says it of a third person) or `conditional` (a hypothesis, a joke, a quote, an AI's text read aloud).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `subjects`                           | Refs the observation names or involves (people, projects). Every ref was in the list the model was given, or was resolved by code (handles, names, aliases); names it could not resolve are in `unresolved.jsonl` (an unknown chat sender is only the `speaker`, not listed there).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `confidence`                         | 0-1, the model's; code caps it at 0.6 for a recorded (voice) observation about someone other than the owner.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `validFrom`, `validTo`               | Days the observation holds, or null.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `madeBy`                             | `{engine, model, prompt, run, unitHash}`: the extractor (`claude` or `codex`, and its model), its prompt version and the unit content it read. Records written before 14 Oct have no `engine`: it reads as `claude`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

## extracted.jsonl

Which units an extractor version has read: `{schemaVersion: 1, unit, unitHash, prompt, run, observations, at, unkept?, lines?, continues?}`, one
line per unit and run, `observations` being how many it kept (often 0); lines of 21 Oct 2026 also carry `people`, ignored. A unit is read again when its `unitHash` or
the prompt version changes, or when a `reread` correction names it after its last reading (the night reads the last
7 days, `backfill` older ones). Who someone is needs no new reading: readers resolve a fact's author and subjects as of
today. A unit read before that its latest verdict no longer keeps (its content changed, or a `reread` judged it below
`KEEP_AT`) gets a line with `unkept: true` and `observations` 0, nothing read, so its earlier facts stop showing (and
what they retired shows again, as after any re-read); kept again, it is read again (an `unkept` line is no reading). `lines` is how many of a unit's lines the reading covered (older rows lack it; only a chat or mail day continues from it); a chat or
mail thread that grew is continued when its first `lines` lines are what its latest standing reading read (its
`unitHash` is the hash of those lines), and that reading has `continues: true`: it keeps the readings before it and
keeps only facts whose quote ends after their lines. A note, an import or a repo day is read whole, whatever its rows
carry. The cache is the same latest standing reading: content that changed back to an earlier version is read again. A unit's readings that stand are its last line and each before it while the later one continues; a
reading that is not a continuation replaces them all. Only the standing readings of a unit count: observations from an older one are ignored (`replaced`), and so are all of a unit that no longer exists or that a code rule now drops (`gone`: a conversation
regrouped, Life's own mail).

## unresolved.jsonl

Names Life could not map to `truth/`: `{schemaVersion: 1, nameAsWritten, unit, observation?, date, via, at}`. `via` is
`model` (the extractor named someone not in the directory) or `speaker` (the voice server named a voice the directory doesn't know). Nothing here waits on the owner; since 18 Oct a name the extractor
could not place is no longer asked about (the episodes call asks about the day's unknown chat senders and the voice server's voices).

## people-contacts.jsonl

Who his Contacts name among the handles his messages hold, written by the night (`writeContactPeople`,
`memory/people/contact-people-writer.ts`; by hand `bun life memory contact-people`), by code, append-only:
`{schemaVersion: 1, card, name, birthday?, handles, at}`. `card` is the Contacts card's own id; the person's id is `con_` and a
digest of it (`contactIdOf`), never a name (truth ids never start with `con_`). A card's latest line gives its name,
its birthday (`--MM-DD` or `YYYY-MM-DD`, when Contacts held one: a line without it is a card whose birthday Life did not hold, and the next night appends one that has it) and its handles (phones and emails, as written) only grow; a card deleted from Contacts appends nothing and keeps its
person. Only a card with a handle that is a sender Life cannot name, or a handle of someone it guessed, gets a line:
his address book is never copied. Two cards sharing a handle are one person when they share a name, else the first by
card id keeps the handle (`ownersOf`). Read below `truth/` and above Life's guesses, a guess's link to
`truth/` included (`readingOf`: his Contacts are his word on a number). A card named, whole, as someone in `truth/`
is that person and brings its handles; else a card that shares a handle with someone in `truth/` is that person; else one with the first name and the birthday of someone in `truth/` (month and day, and the year when both give one; never either alone) is them; else
one that shares only a name is them when `truth/` gives them no phone or email to say otherwise (`namesTheSame`). A
card whose whole name and whose handles say more than one person is no one's, an **ambiguous card** (he renamed a card,
two people share one, a number serves two): Life does not guess, each handle `truth/` knows still reads as its person, and
`bun life memory requests-for-owner` lists the card for him to say; a guess made for
one of its handles reads as the contact person (`foldsOf`). A contact person is never a guess (`isGuess`), and Life never asks
the model who its handle is (`answeredBy`). Code-owned: Contacts are the source, his `this-is` and `not-this-person` still rule.

## people-inferred.jsonl

Who Life thinks an unknown handle or name is, written by `bun life memory episodes` (the same call that reads the day;
before 18 Oct by an infer step of its own), append-only: `{schemaVersion: 1, id, namesAndHandles, name, person?, isOrganization?, relation, area, project, confidence, evidence: [{unit,
quote}], madeBy, at}`. `id` is `inf_` and a slug (truth ids never start with `inf_`), `namesAndHandles` the handles (a phone,
a WhatsApp or Matrix id) or names it goes by, `name` a name or, when the messages give none, a description ("the
plumber changing the shop sink"), `relation` how it relates to the owner, `evidence` quotes checked to be in the messages
the model read (a unit of that day), `person` the person it is, anyone on the call's map (`truth/`, his Contacts or an earlier guess), when the call
judged it is them, null when it judged no one there is; `isOrganization` (from `memory-episodes.v9`) true for a business, a bot
or a notification sender, never asked about (absent on guesses before v9, which are asked once more when their name or
handle comes back). One record holds every form of a person's name the call wrote in `namesAndHandles`. Every id a name or handle was given reads as what it reads as now: his `this-is`, `truth/`, else
its latest confident guess, the person it links to before the guess itself; never one his `not-this-person` rules out (`foldsOf`). Every handle and name of a day that does not resolve yet is asked about, with the
units it appears in, each time that day is read; an unsure answer is asked again with the next day's evidence. Model-owned: the resolver uses it automatically,
below `truth/` and the owner's corrections, from confidence 0.5; the latest record for a name or handle wins. It never
writes `truth/`.

## imported.jsonl

Which conversations of the owner's claude.ai and ChatGPT exports are about the owner's life, written by `bun life import
<file or folder>` (the fast-tier model, once per conversation and prompt version, from its title and the start of the owner's pruned
messages), append-only: `{schemaVersion: 1, conversation, keep, why, hash?, madeBy, at}`. `conversation` is
`<source>:<id>`; the latest line per conversation wins. `hash` is a hash of what the model read (the title and the start
of the owner's pruned messages): a newer export judges a conversation again only when it differs. A line from before
`hash` stands for the conversation's version in the oldest export copy holding it. Every pruned message is searched; the units of a conversation
not kept are dropped by the `not-kept` rule (`units.ts`), and model-free historical collection indexes the conversations' days. Searchable messages remain available even when their conversation is not kept for model reading.

## closeness.jsonl

How close each person is to the owner, written by the nightly's `closeness` step (the fast-tier model), append-only:
`{schemaVersion: 1, person, personal, work, service, why, counts, madeBy, at}`. `personal` and `work` are each `inner`,
`regular`, `acquaintance` or `faded` (was close, not any more); `service` a business or a bot; `why` one line. Code
counts, for everyone over the last 3 years, the days a 1:1 chat went both ways, the days a mail thread did (apart:
mostly work; never a group nor a mailing list) and the days they spoke in the owner's recordings (the voice server's speakers, live
conversations), weighted by how recent (`recent` halves every 30 days, `lasting` every 365); the model judges those
counts with who they are on the owner's directory (everyone on it, and anyone with a page, is judged, counts or not; close family is close whatever the
counts, the prompt's rule). `counts` is what it judged, rounded, so a person is asked about again only when their counts
move or the prompt changes. The latest record per person wins (a person folded into another: the kept one's); the owner's
`closeness` correction wins over it. No model output feeds the counts. Model-owned: who has a page follows it at once.

## detail-tags.jsonl

Written 6–8 Nov 2026 only, by a step that tagged which kind of detail a fact states (`{schemaVersion: 1, observation,
detail, madeBy, at}`); read by nothing since (docs/architecture.md, "Details"). Kept, as all of memory is.

## requests-for-owner.jsonl

After a checkout changes before entry, Life alone adds the prior approved total as optional `checkout.earlierTotal` on a new purchase need for that browser and assignment. It participates in the card version.

An `answered` line can carry `purchase` (browser id, assignment, seller, kind, plus item, minor units, currency and last four digits for automatic attempts) or `purchaseReport` (browser id and the owner's paid or not-paid answer). `purchase-handed` records a direct hand-over before any question, keyed by browser id. `purchase-result` names the request and carries `paid`, `bankCheck` or `unknown`. The gateway ends interrupted attempts as unknown on startup. These are additive lines. Existing records need no conversion.

Requests for the owner: a question an agent puts to him (`memory/owner-requests/submitted-requests.ts`; each line's shape in `memory/owner-requests/submitted-request-events.ts`), append-only, one synchronous line each,
outside the lock, schemaVersion 3, by `kind`:

- `asked` (`submitOwnerRequest`), one card: `id` (`dec_` + 12 hex), `at`, `asker` (the agent's pairing, `agent_service`, or `owner` from his own app),
  `agent` (`agt_…`, a registered agent's, optional), `assignment` (the agent service's `asg_…` that asked it, which owns it when
  the agent service's `request_owner` row is missing; optional), `subject` (a matter step's id, `project:<id>` or `area:<id>`,
  optional), `matter` (the matter it was asked on, as the ask resolved it: the finder's pick on a tie among the
  matters its subject step rides on, which the open requests and his answer take; optional, cards before it have none), `project` (on cards from 4 to 8 Dec 2026 only: the asking agent's project, whose instructions the gate and the push still read on them; no new card carries it), `title` (one line, 80 chars), `question` (one line, 120 chars), `draft` (optional, `memory/asks/draft.ts`. What the
  agent gives: `channel`, the source it goes through; `to`, the chat's name once stored; `text`, `files` (absolute
  paths, as many as he likes, sent in order; since 4 Dec 2026, a single `file` before, rewritten by the app's migration), or `reaction` (an emoji, with `onMessage` and nothing else); `onMessage`, a message's id as `read_chat_history`
  gives it (replied to, or reacted to); `mentions` (`[{name, sender}]`, each an `@name` of `text`, in order; refused unless `name` starts the name of that `sender`, whom Life knows, or is another of theirs, and is no part of the name of another writer there Life can place); for mail,
  `from`, `subject`, `cc`, with addresses as `to`. What Life stamps when asked: `chat`, the chat key it resolved (none
  on cards asked before Life could send, which send nothing); `files`, each as `{path (its real path), name, size, mime,
  sha256}`, in order; `quoted` as `{sender, text, file?}` (`file` as `recent`'s: a chat message's first file), and for mail `subject` (the message `onMessage` names, redacted: a reply's first 300 characters, a reaction's whole); `recent`, the
  chat's last 3 messages within 90 days before the card was asked, oldest first, each `{at, sender (a party), text?, file?: {kind, name, size?}}`
  (redacted; a mail's: the one message it replies to, its first body line, since Mail's thread key can mix threads; empty for a new chat or mail; cards asked
  before 21 Nov 2026 have none, which is true of them); `people`, how many people a group chat holds, him included, as its
  network keeps them (absent for a 1:1 chat, one its network can't count, and cards asked before 21 Nov 2026). A mail draft has no `chat`: `from`, `to`, `cc` and `subject` as given are what it sends. `sendBlocked` (since 4 Dec 2026): why Life couldn't send into the chat when asked (its bridge isn't on this Mac); a draft that has it is his to copy, never sent. Life sends exactly
  what is stored), `options` (2 to 4 `{id, label, icon?, outgoing?, ends?, looks?, adds?, takes?}`, 3 at most since 22 Nov 2026 (`answersProblemOf`), 4 on a card with `multiSelect: true` (8 Dec 2026: he ticks several, sent together), `icon` an answer icon (`wire/answer-icon.ts`), labels one line, the
  recommended one first; `outgoing: true` when it acts outside Life (sends, pays, books, deletes or changes something);
  `ends` (`step` or `matter`, never with `outgoing`) when his pick of it alone is his word that the subject step, or
  its whole matter, is done (on a matter's id, stored as its newest open step); lines before it have none), `context` (4,000 chars), `links`, `deadline` (in the future
  when asked, in UTC), `sendAt` (optional, since 31 Dec 2026: future UTC instant at most 365 days ahead, only beside a `draft`, never with `replacesMessage` or `reviewFiles`; bound in `cardVersion`), `onSilence` (an option id, never an outgoing or `ends` one, or null), `contests` (Life's stamp:
  the open card of another asker that held the draft's chat when asked, which this one waits on, `memory/owner-requests/draft-contest.ts`),
  `merges` (the waiting card this one, the holder's, asks for both: that card is withdrawn for it, worked out when read),
  `answersAsk` (an agent's card since 23 Dec 2026, optional: the told ask of his it answers, checked when asked and at each look of the gate),
  `plan` and `gathered` (on any card, optional: the steps after his yes, each `{text, by, when?, channel?}`, and `{text}`, the line its source chip shows; plan cards before 25 Nov 2026 have options `start` and `decline`). `ask`, `recommended` (every agent's card since 25 Nov 2026: its imperative line, the recommended option's id; cards before 3 Dec 2026 may also hold `follow`, suggested next asks never shown, ignored), `edits` (a draft's quick changes), `push` (since 19 Dec 2026: its asker's call on telling him, `now`, `good_moment` or `none`, read by the gate; unset pushes only when due within 12 hours, `CARD_MAX_HOLD_HOURS`), `changed` (what changed on a subject asked again after his Drop or Discard), `instructions` (the ids of his instructions in force when asked), `sourceVersions` (the agent service's fingerprint of its matter's cited sources when asked, since 3 Dec 2026); cards before them have none, which is true of them. `origin: "typed"` (Life's stamp, since 9 Dec 2026): his typed card, typed in Messaging on his phone, written only when the connector's `typed` part came from his phone's token (`isHisPhone`), never from an asker's field; it decides that only his phone answers the card, that it is never pushed nor in any inbox (delivered silently in its ask's own append), and that it preempts an agent's draft only at his Send. A `draft` needs
  exactly one outgoing option; a draft with `sendBlocked` none, alone on its card. A payment card adds `needs` (typed facts he needs in hand, `memory/asks/needs.ts`; one is an
  `amount`; an access card's one is `access`, `{steps: [{text, check, freeGb?}]}`), `doneSeenBy` (`payment`, `access` or `tap`: who sees the step done), `looks` on an option (his pick of it alone makes
  Life look for the step done) and `takes: "note"` on an option (it needs his words). An `ends` option needs a subject on an open matter: for `step`, one of its open steps.
- `answered` (`answerSubmittedRequest`): `id`, `at`, `options` (ids; none when he answered in words), `note`, `via`
  (`connector`, his app; `ask`, the main session on his explicit ask in that turn; `standing`, a worker on a clean
  scheduled deadline wake under a live `send-on-schedule` grant, carrying `grant` (`ins_…`); `session`, a session's
  `bun life` command, which never sends), `answerKey` (optional: his app's
  key for one tap, kept on every repeat of it; lines before it have none), `cardVersion` and `draftVersion` (optional,
  since 18 Dec 2026: the card's version his answer named and its draft's send-relevant digest, `draftVersionOf`; his
  send goes only while the stored draft still has it, else `not sent: the draft changed`). The first answer stands,
  unless its send ended `not sent:`.
- `sent` / `send-failed` (`answerSubmittedRequest`, when his answer was the draft's outgoing option alone; one, the first standing): `id`, `at`, and the
  `eventId` (the sent message's id: Life's own event id where it knows it, else the network's) once its network took it,
  with `moreEventIds` (since 4 Dec 2026: the ids of its later parts, in order, when it went as several messages: a file each),
  or the `error` (which says whether it may have gone, or began `not sent:`: nothing went; a half-sent draft's, whose next
  part was surely not sent, keeps the `eventId` and `moreEventIds` of the parts that went, for his Undo), and `canRetry: false` when the same draft
  can never go (the file gone or changed, no chat, the channel off). When Google refused access and nothing went,
  `googleAddress` is the sending address from the draft, for signing back in. If macOS refused Automation before any handoff,
  `automationTarget` records which app Life couldn't use (`messages` or `mail`). Older lines have neither field.
  A `not sent:` line voids the answer before it: the
  request is open again and the next answer is the first (`notSent` holds it, `voided` every answer one voided, each with its outcome, so a repeat of any of those taps by its `answerKey` finds its own); any other
  outcome belongs to the answer it follows. With no outcome past its send's limit and a minute from its `send-started`
  (or his answer, on a line without one), the send never ended (worked out when read). A lapse a late `not sent:` voided
  settles at that line's `at`. A `stopped` (since 9 Dec 2026: draft bubbles stopped after some went, `{sent, of, why}`)
  is a `may have gone:` line, never voiding; when the rest surely did not go, the same append asks the remainder card. A `wrote` (the message that refused a send: `at`, `by`, `text`, and since 9 Dec 2026 its
  `id` and `sameSecond`, every other id read in its second) moves the card's send cursor past that second.
- `send-started` (`sendOnAnswer`, since 9 Dec 2026: one send per chat): `id`, `at`, written when his answered send's turn
  in its chat came, just before it goes; its limit counts from it. An answered send without one waits its turn behind
  the send ahead in its chat; past that one's end with none, nothing of it went (`not sent:`, worked out when read).
- `send-scheduled` (`answerSubmittedRequest`, `editDraftByHand`, since 31 Dec 2026): `id`, `at`, `sendAt`, `option`,
  `draftVersion`, `via` (`connector` or `ask`), optional `answerKey`. Written when he approves a draft whose `sendAt` is
  ahead (or edits a scheduled draft by hand), putting the card in state `scheduled` without writing `answered` early.
  Cleared by `answered`, `withdrawn`, `send-unscheduled` or a `not sent:`.
- `send-unscheduled` (`unscheduleSubmittedRequest`, since 31 Dec 2026): `id`, `at`, written when he cancels a scheduled
  send from an owner app (`unschedule: true`), reopening the card.
- `seenUpTo` and `since` on an `asked` line (since 9 Dec 2026): a send cursor, `{at, id, sameSecond}`: his typed card's
  newest message his page showed (optional since 27 Dec 2026, and it stops nothing), and a remainder's (or, before 18 Dec 2026, a hand-edit copy's) carried cursor (a remainder's: the second that
  stopped its original). A remainder card's `asked` line has `remainderOf`, the card whose bubbles stopped, and a silent
  `delivered` line in the same append. "Someone wrote since" counts a
  message in a later second, or in that second and not seen (`sinceOf`, `isPastCursor`).
- `added` (`answerSubmittedRequest`, when his answer was an `adds` option alone, through his app, on a card with an `event` need): `id`, `at`, and `eventId` (the calendar event written, with the `calendar` and `account` it went to: his Undo removes it there; none on older lines, which offer no Undo) or `error`. A failed write keeps the approved account and calendar when known. Neither proves the event was added. Optional `popupsConfirmed` records whether Google returned the requested busy interval and popup settings. It says nothing about delivery. Written once, never retried; with none 2 minutes after his answer, the write never ended (worked out when read).
- `ended` (`answerSubmittedRequest`, when his answer was an `ends` option alone, through his app): `id`, `at`, and `error` when
  closing failed (or found nothing open on a step not ended). It closed the step or matter by his word (`endByHisWord`: its to-do items ticked,
  its observations by an `outdated` correction); nothing left open counts as ended. With none 31 minutes after his
  answer, it never ended (worked out when read).
- `ran` (`settleRunOnAnswer`, when his answer was a `runsAdmin` option, from his phone's `POST /admin/run`): `id`, `at`,
  `result` (`done`, `failed` with `exitCode`, or `nothing` with `error`: something changed before the run), `lastLine` and
  `output` (the last 4 KB, his password scrubbed). Written once, when the process ends, however late; with none ten
  minutes after his answer the card reads `unknown` (worked out when read, never stored). Its card's one `admin` need is
  `{command, affects, uses?}`: the argument list, the asker's words and the files it uses that others can change, a
  regular file with its `sha256` as asked.
- `delivered` (`recordDelivered`, the gate's): `id`, `at`, `verdict` (`deliver`, `hold` with `until`, `send_back`), `silent`
  (a delivered card never pushed), `note` (what a sent-back card's agent is told), `rules` (what decided it) and, on lines
  before 22 Dec 2026, `readings`, no longer read; `decidedBy` (since 22 Dec 2026, optional: the ids of his instructions behind that
  rule; absent on older lines and when none decided) and `isHisAsk` (since 23 Dec 2026, optional: whether the card answered an ask of his then; absent on older lines, where it isn't known), read by `read_settings`' `yesterday` and to tell a repeated hold. The latest stands; `deliveryOf` reads it: a hold delays only the push, so
  the card stays open and in his lists (but one held with the rule `face id inline`); once `until` passed, or with no line on
  an agent's card with `ask`, it is `pending`, its push for the gate to decide; sent back, it is in no list; a card before the
  gate is delivered. The first line that shows it dates it in his thread.
- `answer-withdrawn` (`withdrawAnswer`, his Undo through `answer_request_for_owner`): `id`, `at`, `unsent` (the sent message Life
  deleted for everyone first), `removed` (the calendar event Life removed first: a later `adds` writes again). It voids his answer as `not sent:` does: the card is open again.
- `parts-deleted` (`recordPartsDeleted`, his Undo, once it deleted any message of its send): `id`, `at`, `deleted` (every
  message Life deleted for everyone so far). The latest stands; a retry deletes only the rest; a voided answer clears it.
- `rated` (`rateSubmittedRequest`): `id`, `at`, `mark` (`bad`, `okay`, `good`, or null: taken back), his "How am I doing?"; the latest stands.
- `done-seen` (`recordDoneSeen`): `id`, `at`, `state` (`seen` with the payment's `eventId`, none on an access card, or `not_found`, with `error`
  when the look failed), Life's outcome of looking for the card's step done, never his answer. A `not_found` voids the
  answer it follows: the card is open again; with no answer, the watcher's `not_found` takes back a `maybe` whose payment
  another card took. A `seen` settles the card even with no answer of his. A look with no outcome
  30 seconds past his answer (and a minute's grace) never finished: worked out when read as a `not_found`, and written
  before his next answer so that one is kept.
- `withdrawn` (`submitOwnerRequest`, by its asker or by his word, any card; or `withdrawDraftsAnsweredInChat`, by Life, when he wrote in its draft's chat
  himself, or mailed its recipients, since it was asked): `id`, `at`, `why`, and Life's `answeredInChatAt` (his message's instant, never its words;
  the asker's own has none, and lines before it lack it), and `replacedBy` (`answerSubmittedRequest`, by Life: the newer card
  his Send sent, which `replaces` it), and `byOwner` (true when his word withdrew another asker's card, so that asker hears it).
  Life sets `checkoutChanged: true` only when withdrawing an approved checkout before an attempt. Its reason wakes the asking assignment.
- `kept` (`submitOwnerRequest`, the holder's keep): `id` (the waiting card), `at`, `why`.
- `revision-stopped` (`stopRevision`, since 23 Dec 2026): `id`, `at`. His Stop of the change he asked (`revision-asked`):
  the draft stays as it is, his Send is back, a later `revises` is refused.
- `draft-edited` (`editDraftByHand`, since 18 Dec 2026): `id`, `at`, `draft` (his words in the card's draft, its files,
  reply and destination kept), `bubblesByOwner` (the bubble indexes in his own words, against Life's last draft). On the
  same card, open: the latest stands, Life's last words kept as `agentDraft`, `handEditedAt` its instant; it ends his ask
  to change it (a later `revises` is refused). With a silent `delivered` in the same append when the gate had not
  delivered it. Earlier hand edits withdrew the card for a copy (`replacedBy`); those lines stay as they are.

Where each stands is worked out when read (`agentQuestionsNow`): open, waiting (on the held card it `contests`: while it is
open or its send runs, for `CONTEST_WAIT` or while kept; past it, open with `replaces`; behind a card he asked the main session for, until that one settles or its deadline passes), answered, seen (a `seen` look
and no answer of his), lapsed (its deadline passed) or withdrawn (a card a `merges` names: withdrawn for its asker,
`replacedBy` that card).

## links.jsonl (legacy)

Retired in Phase 5 (replaced by `matter-versions.jsonl` `closingRefs` and `rejectedClosures`). Historical file, no longer written or read.

## matter-log.jsonl (#2443)

Matters' one live store. One `MatterEvent` per line (`records/matter-event.ts`), append-only through
`appendMatterEvents` or `appendMatterEvent` (`memory/matters/matter-writer.ts`). A draft batch is validated against
fresh evidence and expected revisions while holding the touched index rows' lock; a busy index refuses the write.
Each event has `id`, `matterId`, `at`, `by` (`owner`, `model` or `code`), and its kind's fields. His events carry his
verbatim `said`. Openings, revisions, steps and watches build the matter; closures, reopens, controls, merges and
splits change it through the same fold (`memory/matters/matter-events.ts`). The live schema accepts narrow events directly, without a snapshot carry. Delivery marks are derived in
`matter-deliveries.json`, never new notified events.
`matter-index-reads.ts` serves indexed `MatterNow` records; there is no snapshot carry or version writer.
His event on a field beats Life's later events until he hands it back. Life's close needs fresh raw evidence;
after his reopen it needs evidence newer than that reopen. Deletion previews name individual log event ids.
`opened` and `revised` may carry `followedFor` (`instruction`, `money`, `legal`, `health`, `promise`, `none`): why
Life follows the matter. A matter he asked for (`origin` `ask` or `agent`, or an `owner-step:` key with no reason) keeps its protection: no look judges it `instruction` or `none`. Absent means not judged yet, true of every line written before it. For `money`, `legal`,
`health`, `promise` or absent, the writer refuses Life's drop without his word or proof (`protected`,
`memory/matters/matter-protection.ts`); the fold does not, so a rebuild keeps past closures.
`revised` may carry `lookedAt`, when the night's sweep last looked at the matter (code's mark, beside the reason that look
judged): a wait's `until` before it is not looked at again. Absent means no look since the field exists.
`watch` may carry optional `schedule` (`WaitSchedule`), `scheduleZone` (`WaitScheduleZone`), and `firedUntil` (ISO
datetime): the Matter's durable recurring wall-time schedule and optional explicit IANA zone, preserved across assignment
replacement and advanced in place when `until` fires (`matter-waits.ts`). `firedUntil` records the occurrence that just
fired so wake routing delivers it after `until` advances while still rejecting replaced or cancelled watches. Absent on
older lines means a non-recurring watch, the owner's current zone, or no prior fired occurrence (non-Matter assignments
keep `schedule:<assignmentId>` in the agent service store).

## matter-versions.jsonl

Retired history since #2443 (E2b-2): never read, written, rewritten or created by `init`. The startup repair and
version-based deletion preview are gone. The [historical snapshot schema](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/docs/SCHEMA.md#L401-L427)
documents the original fields. See `matter-log.jsonl` above for the current format.
No runtime reader remains. Old corrections' `matter:<id>:<rev>` keys and `keptMatterVersions` fields still parse,
but do not affect matter reads. Deletion previews read the matter index and name individual log event ids.

## matters.jsonl (legacy)

Retired in Phase 5 (replaced by `matter-versions.jsonl`; migrated on 4 Dec 2026). Historical file, no longer written or read.

## matter-directions.jsonl (legacy)

Retired in Phase 5 (replaced by `matter-versions.jsonl`, which holds `goal`, `nextStep`, and `closingRefs` directly). Historical file, no longer written or read.

## icon-picks.jsonl

Life's icon picks (`memory/ledger/pick-icons.ts`, its only writer, `pickIcons`: the night and the watcher for open matters and
asks with none), one line per text, append-only: `inputs` (the 16-hex `iconInputsOf`: a matter's name and goal, or an
ask's words, the keys' lines shown and the prompt version, never the words), `icon` (a key of `LIFE_ICONS`, or null when
none fits), `line` (a your move card's only, optional: its step as a short to-do, its title), `at`, `madeBy`,
`schemaVersion`. The newest line for an `inputs` wins (`readIconPicks`); a new text, icon line or prompt version is a
new `inputs`, asked once, the older lines kept, unread. Life picks icons itself (`iconNow`).
Named `matter-icons.jsonl` until #2763 (migration completed and deleted).

## step-readings.jsonl (legacy)

Retired in Phase 5 (replaced by `matter-versions.jsonl` delivery/evidence/impact gating). Historical files are no longer written or read.

## read-replies/<YYYY-MM>.jsonl

What a model answered when it read exchanges of a one-to-one chat (`memory/people/read-replies.ts`), one line per call,
append-only, in the file of the month of its first message (`messages[0]`'s instant, UTC, so a file never moves and old history is never touched again), not of `at` (when it was made): `read` (`mentions`, `conversation_summary`, `voice_naming`, `arrival_trigger`, `arrival_confirm`, `arrival_appointment` or `day_record`; `connection` and `conflict`, the retired reads deleted 6 Dec 2026, on older lines that still parse and that nothing reads; a day record (`memory/day-records.ts`) also stores `day` and `inputs` (the 16-hex digest of that day's evidence, refs only, never names), its `messages` are the day's episode ids, it is filed at the day's start, its `reply` checked before storing (`DayRecord`: `headline`, `summary`, `people` `{name, ref?, role}`, `projects` `{project, what, matters}` by project name, `places` `{place, from, to}`, `links` `{day, what}`), and the newest line of the current prompt for a day is that day's record; the arrival reads also store `unit`, the unit their lines are of, and the trigger's `madeBy` is `{model: "apple-on-device", os, prompt, run}`, its `reply` `{author, event?, needs?, quote?}` (`event` yes or no, from trigger v3; `needs` yes or no from trigger v4, the mail sieve, which no longer quotes) or `{refused}`, the confirm's `{left: [{kind, what, priority}], inProgress, event}` (from confirm v3; `{isActionable}` before) with `people`, who wrote the lines read, as read, never him, the appointment's, stored after its check, `{agreed: true, quote, title, start, end, allDay, zone, place, link, people}` (`link` https only, copied exactly) or `{agreed: false, refused?}`), `reply` (the object
the model gave, as given (except `voice_naming`, stored after `checkedVoices`): only its `exchanges` list is required, the rest is checked when read; for `conversation_summary`, `summary` is required and `subjects` (`label`, `line`), `quotes` (`line`, `quote`) and `doubts` are checked when read: a subject whose line is not one of the lines read and a quote not on its line are dropped; for `voice_naming`, `voices` is required, a list of `{voice, person, lines, confidence}` kept only after it was checked against the call's input, so a stored entry names an offered ref, `me`, `media`, `stranger`, or `unknown`, and cites lines of that voice), `messages` (the
`eventKey` of every message the call showed, in order; for a conversation summary the key of each turn it read, `<turn ref> <owner or author>`, so a voice given to someone else changes it; for a voice naming, a turn nobody named is `<turn ref> voice:<label>`, `unnamedTurnKey`), `starts` (where each exchange begins in them), `madeBy` (its
`prompt` is the prompt's versioned name), `promptDigest` (a 16-hex digest of the prompt's text, kept beside the name and
never matched on), `at`, `schemaVersion`. No person and no moves: both are worked out when read. An exchange is
read by a read when a line of the read's current prompt lists it in `starts` with exactly the messages it has now
(`hasReplyFor`). A grown or filled exchange is asked again as a new line; a new prompt version
adds lines; nothing is rewritten.

## publications.jsonl

What each publication of units read (`publishUnits`: a night's 7 days, a historical month), one line each,
append-only: `at`, `from` and `to` (local days, both included), `sources` (the names of the sources it read for those
days), `schemaVersion`. No content. `coverage.ts` reads it to tell a day Life read with nothing in it from a day it
did not read; before its first line, a day with no unit of a source is unknown. The watcher's writing of today adds no
line.

## plugin-sources.jsonl

Each plugin source's last declared `kind` and `label`, append-only (`recordPluginSources`, called from `writeUnits`
before writing a plugin source's units when either differs from its last line): `at`, `name`, `kind`, `label`. So a
stored unit keeps its kind and label after its plugin is unloaded (`sourceOf`, `memory/units/sources.ts`). A missing or
damaged file, or a source with no line, reads as `chat` with no reader (`read` absent) and no `group` rule
(`isDirect` uses `others <= 1`).

## told-life.jsonl

What he told Life in a chat, append-only, one synchronous line each outside the lock (`recordToldLife`, `memory/units/record-told-life.ts`, from
the connector's `save_owner_words_to_memory`): `{schemaVersion: 1, at, said, asked?}`. `said` is his words verbatim; `asked` is the question
he answered, if any. Read back as the source `told-life`: his lines are marked, the question reads as the assistant's line,
never his.

## instructions.jsonl

What he wants of Life, append-only, one synchronous line each under the short instruction lock (`appendOwnerInstruction`, `memory/matters/apply-instruction.ts`,
called only by `applyInstruction`): `{schemaVersion: 2, id: "ins_…", at, scope, text, said, understood?, effect?, until?, replaces?, alsoReplaces?, via?}`;
`via: "tap"` when he set it on his screen (`said` his typed words or the row's sentence; older lines lack it). `scope` is
where it holds, in words (1–300 characters: "everything", "the shop's supplier orders"), read by the model deciding;
`text` the instruction as Life holds it; `said` his words verbatim that gave or last changed it, never shown or edited in place of `text`; `understood` how the model that saved it understood it (what starts and stops it included), for him to check on the page, never read by a model as an instruction; kept while the words, control and expiry stand or the line just ends, dropped when one changes without a new reading, absent on a tap's line and on older ones. `effect`, only when code enforces it:
`{kind, about, spec?, into?, times?, home?}`, `kind` one of push level (`quiet`, `interrupt`), `batch`, `later`, `budget`, `sensitive`, an
exact `alert` (`spec`), impact, `offer`/`private`, `drafts`/`no-drafts`, `direct`/`no-direct`, `send-on-ask`,
`ask-before-send` and `send-on-schedule` (`about` one `matter:<id>`, `into: {channel, chat, name?}`, required `until`
<= 365 days); `about` the one
subject it holds on (`all`, `person:<id>`, `project:<id>`, `matter:<id>` or `channel:<source or chat key>`). Every other
wish (how far to go, what to track, how to talk) is words alone. v1 lines (a scope key, a longer effect list) are
converted once (`convertInstructionsToV2`). A line is never rewritten: an amendment `replaces` one line. A consolidation records the other superseded IDs in `alsoReplaces` on that same line. Only prose with matching lifetimes can be combined. Omitting `until` keeps the prior expiry on edit. The write accepts `never` to remove it and `now` to end it. General settings picks explicitly use `never` for a new standing choice. Omitting `effect` on an edit preserves the control, subject and filter. Only an explicit `effect: "none"` turns a control into prose, and the stored line then has no effect.
History includes `restoreTarget`, the latest reachable revision, even if ended. Restoration names that target in `replaces` and the selected earlier revision in `restore`. A stale target, fork or deleted link refuses the restore. No restore token is stored.
Read by `instructionsFor` and `instructionsNow` (code effects), as words by `standingInstructionsFor` (every live line,
newest first, to the observer, agents and the main session), and whole by `read_instructions` (`readInstructionsView`). One he deletes
is a `deleted` correction naming its `ins_…`.

## learned-skills.jsonl

Situational skills learned from recurring owner feedback (`learnSkills`, `memory/observer/learn-skills-writer.ts`), append-only, single synchronous appends, separate from `instructions.jsonl` and never granting permissions: `{schemaVersion: 1, id: "lsk_…", at, kind: "learned" | "retired" | "edited" | "disabled" | "enabled" | "removed", ...}`. Read through `readLearnedSkills` (`memory/reads/learned-skills.ts`), which honors owner edits, disables and removals across regeneration and excludes deleted or hidden-source evidence at read time. A skill keeps every ref it rests on (up to `MAX_SKILL_REFS`): one with more is not learned, and counted on its run (`tooMuchEvidence`), never trimmed.

## corrections.jsonl

His corrections, append-only, and the one place the owner's word is kept (with the owner's fact-check answers: a memory line the owner answered false
or partly reads as a `wrong` here, `fact-check-answers.jsonl`). A Claude session appends it when the owner says
something in conversation (`bun life memory correct '<json>'`, which checks and stamps it), and the pages step adds
`keep-mine` and `not-important` when it finds the owner editing a page file. Every rebuild respects it. Each line has
`schemaVersion: 1`, `at`, an optional `note` and:

| `kind`                                           | Fields                                                                                                                                                                                                                                                                                                                                               | Effect                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `wrong`                                          | `observations: [obs_…, ep_…]`, optional `page`                                                                                                                                                                                                                                                                                                       | Never shown (pages, search; an episode: every read, and the next days' reading; its day is read again, shown it with `note`), or off that page only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `not-important`                                  | `observations`, optional `page`                                                                                                                                                                                                                                                                                                                      | Same; a true fact the owner does not want                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `outdated`                                       | `observations: [obs_…]`, `outcome?: "dropped"`                                                                                                                                                                                                                                                                                                       | Retired by itself, as history (true then, not anymore: a promise kept, a to-do done; `outcome` `dropped`: his Drop on a your move card, it won't be done; absent, the reason is not said, as on every line before it); `note` holds his words. His fact-check `outdated` answers read as these                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `keep-mine`                                      | `page`, `section` (`now`, `earlier`; on the owner's own page also `views`, `health`; on a close person's `between_us`), `text`                                                                                                                                                                                                                       | The line stays on the page as written                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `this-is`                                        | `nameOrHandle`, `person: person:<id>`, optional `inConversation: <source>\|<unit key>`                                                                                                                                                                                                                                                               | A handle or name is that person (beats `truth/`); with `inConversation`, only in that conversation, chat or thread (a first name he said of one call is not every person of that name). A line without it holds everywhere                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `not-this-person`                                | `nameOrHandle`, `person`                                                                                                                                                                                                                                                                                                                             | Never resolve that handle or name to that person                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `same-person`                                    | `from`, `to` (`person:<id>`)                                                                                                                                                                                                                                                                                                                         | Two person refs are one: `from` folds into `to` (an inferred person into a truth one)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `not-at-organization`                            | `person`, `organization` (`person:<id>`)                                                                                                                                                                                                                                                                                                             | His No on an at organization card: that person is not at that organization, and the pair is never asked again (`atOrganizationPairsOf`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `reread`                                         | `units: [unit_…]`                                                                                                                                                                                                                                                                                                                                    | Those units were read wrong (the model misjudged them; a wrong author needs none, see `speakerFrom`): its day's episodes are read again and it is extracted again, its observations replaced, when its day is next read (the night: the last 7 days; older: `backfill`). An episode filed under the wrong person needs `wrong` on its `ep_` too                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `owner-request-dismissed`                        | `ref`                                                                                                                                                                                                                                                                                                                                                | His word that one of Life's own questions about who someone is (a guessed person, a Contacts card, a name, a voice, a same person, an at organization) is not worth asking, his "I don't care" tapped (`answer_request_for_owner` `not-relevant`) or said through Ask Life: `requestsForOwnerOf` never asks that ref again (a name's is `name:<nameKey>`), and only that one: another guess going by the same name still is. His word only (`dismissRequestByOwnerInstruction`, `answerRequestForOwner`).                                                                                                                                                                                                                                                                                                                             |
| `deferred`                                       | `ref` (any request's), `until` (an instant), `matter` (optional: the matter it held, read at his Later)                                                                                                                                                                                                                                              | His Later on a request (`laterOf`: persisted `askAgainAt`, tomorrow 9:00, sooner before its deadline, or his `later` instruction's time of day, strictly before any known future deadline); the latest for a ref wins (`laterUntilOf`); a your move card's holds its matter whole (`move:<matter>`). His Undo lifts `matter` (`laterMatterOf`), followed to where it was folded: a snooze ended at its own instant, which the matter's fold reads as lifted. Replaced `your-move-not-now` on 25 Nov 2026 |
| `step-not-yet`                                   | `ref` (`move:<matter>/<step>` or `matter_<id>`), `until` (an instant), `matter` (optional), `step` (optional)                                                                                                                                                                                                                                        | His "Not yet" on a `your move` (`not-yet`) or `ending` (`false`) check (`notYetOf`): keeps the step and matter open with its due date unchanged (never writes a matter `defer` or `snooze` control) and persists the exact return time `until` (strictly before any known future deadline). Retires `not-now`. His Undo lifts it with a `step-not-yet` line at `now`. |
| `move-ended`                                     | `ref` (the your move card's), `matter`, `steps` (what it closed), `items` (their to-do items), `dropped`, `matterEventId` (its last accepted end event; old `matterRev` is display history only), `title`, `context` and `said` (the card's, as he saw it; hidden among his open requests once a deletion follows), `note`                             | His Mark step done or Drop on a your move card (`endByHisWord`): what his Undo takes back (`undoMoveEnd`, while `moveEndToUndoOf` allows it); never read as an ending itself                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `matter-reopened`                                | `steps`, `matter`, `note`                                                                                                                                                                                                                                                                                                                            | Read-only observation history. The connector still accepts this word for a Reopen request; writers emit matter events and an observation-only lift instead                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `observations-restored`                          | `observations` (observation ids only), `note`                                                                                                                                                                                                                                                                                                        | Lifts earlier outdated observations after his Reopen or Undo. No matter state; `outdatedBy` remains pure over corrections                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `matter-direction`, `matter-important` (retired) | legacy step-pinned fields                                                                                                                                                                                                                                                                                                                            | Retired (Life picks goal, next step, importance, icon and projects itself): kept parse-only so historical lines still read, ignored by every reader, refused by writers (`RETIRED_MATTER_CORRECTION_KINDS`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `closeness`                                      | `person`, `personal` and/or `work` (a level)                                                                                                                                                                                                                                                                                                         | The owner's word on how close someone is: wins over the judged level (`closeness.jsonl`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `deleted`                                        | `refs: [unit_…, obs_…, ep_…, msg:<source>\|<id>, a turn's ref, file:<ref>, a matter, a card, screen-words:<number>, screen-words:<from>/<to>[/<app>]]`, `cuts: [{ref, from, to, digest}]`, `oldHashes: [hash]`, `shown: [<read key>]`, `keptMatterVersions: [{key, dropped}]` (optional), `withSources`, `said` (a digest of his words, never them: they could quote what he deleted; at most 300 characters) | His word that they go from his memory (`memory/corrections/deletions.ts`): a ref's line is gone whole and a cut's places are blanked when the digest is the words at them (`deletedWordsOf`), so nothing of the words is stored; `oldHashes` are the hashes of the units it changed, whose facts are gone, never replaced; `shown` are the derived reads (`persona:<ref>`, `history:<ref>:<month>`, `situation:<ref>`, `project-situation:<project>`, `matter-situation:<matter>`) it was shown, hidden until redone; `keptMatterVersions` historical version fragments, parsed but unused; new deletions emit none and use matter log event ids among `refs`; `withSources` preserves prior intent only, always false on new writes. No source is purged. Written by `deleteFromMemory` only, on the preview's `confirm` |

## pages/people/<id>.md and pages/areas/<slug>.md (layer L3)

One Markdown page per person who has one by closeness (`pagedBy`, `closeness.ts`: the owner, `people/me.md`; anyone
whose personal or work level is inner, regular or faded and is not a service; someone not judged
yet who is in `truth/people.yaml` or has a page already, judged at the next night) and has an observation, and per area of `truth/areas.yaml` (the file is named by the
area's id; an inferred person's id starts with `inf_`). Rewritten nightly by `bun life memory pages` from the previous
version and the observations extracted since; git keeps every version (the nightly's "Memory: <date>" commits).

Frontmatter (each value is JSON, which is YAML): `schemaVersion` 1, `page` (`person:<id>` or `area:<id>`), `name`, `built` (when written),
`seen` (the newest extraction run, `madeBy.run`, the page has read), `offered` (optional: observations homed on it because who
they are about changed after they were written, re-homed, each given to the page once as new), `madeBy` (engine, model, prompt, run) and
`lines`: for every line Life wrote, a 10-hex hash of the line -> the observation ids it cites. A line not in `lines`
is the owner's.

Sections, in order:

- **What I hold**: quoted read-only from `truth/` (the owner's; on the owner's own page all of `truth/me.md`, the owner's goals included),
  or for an inferred person what Life guesses; never generated. An area's hold quotes its underway projects in full (each
  capped) and only counts the parked, done or dropped ones.
- **Views, values and habits** (the owner's own page only): what the owner believes and values, their philosophy, the priorities they state,
  habits and tastes, `- <text> [obs_…]`, from what the owner said in their own words (the prompt's rule: `speaker` is not yet reliable
  enough for code to check it); never ages: a line leaves when it is done, replaced, or rewritten by the owner.
- **Health** (the owner's own page only): as Now, but a line ages into Earlier after 60 days.
- **Between us** (the page of someone close to the owner personally, now or once, `personallyClose`): what lasts between them, the
  relationship, agreements, boundaries, turning points, each view in its speaker's name; ages into Earlier after 365
  days. Their `page` part (`fetch person:<id>/page`) shows each line's first and latest evidence day. A page that loses it (a service, or the owner lowers them) moves its lines
  to Earlier.
- **Now**: where things stand, `- <text> [obs_…, …]`. Every line cites observations and at least one is under 21 days
  old (`SECTION` in `page-format.ts`); with none it ages into Earlier.
- **Earlier**: `- <day> · <text> [obs_…]`, newest first, oldest last; a finished or aged line keeps its words and is
  dated by its newest observation. At most 30 lines.
- **Often talk about**: person pages (not the owner's own: the owner is in every unit), `- topic (n), …`: the topics of the verdicts of the units they are in, over 90
  days, counted by code. Not generated by the model and not in `lines`.

To-dos stay observations (their `type`): Reminders are written only by actions on the owner's clear request (`ledger.jsonl`).
`read_day` lists as due the open matters (`matterOf`: a promise, a wait or a to-do is open until its newest has an ending; a lone promise or to-do the owner said, at any importance, or a lone importance-3 wait, is an owner step, read as one) whose `when` is that day or up to a week before
(`dueOf`, then `openItems` in `apps/server/src/memory/lookups/open-items.ts`; the owner's choice of 20 Oct: what the owner said, not what a mail asks of the owner), with
the owner's to-do items, waiting items and the replies the owner owes; an undated one shows the day after it was said and 3 days
after, then is stale, never due. It is the one place code checks `speaker`, against the rule above,
because it only narrows a list the owner reads: the owner's to-do in a voice that the voice server left unnamed is missed. Rules code enforces:

- **One fact, one page.** Each observation has a home, computed on every run and never stored (`homePageOf`): the person's
  page when it is about exactly one other person who has a page, else the area of its project (`Project.area`), else
  the owner's own page when it is about the owner alone (filed with them, no other person, no name Life could not map) and is a
  `about_a_person` or `preference` or has no area, else its own area. Another page may mention a fact, not repeat it.
- **No churn.** A line whose observations are all still shown stays word for word. The model may add lines for new
  observations, move a line to Earlier, rewrite a line one of whose observations was removed or replaced, or rewrite a
  line to take in new observations while keeping its own; code rejects any other change.
- **Aging.** A Now line with no observation newer than 21 days moves to Earlier by code (Health: 60 days).
- **800 words** per page (a close person's: 1,100; the owner's own: 2,000), hold included: the live lines with the oldest evidence move to Earlier
  beyond that (those of a section that ages first, the owner's views last), and Earlier loses its oldest.
- **Conflicts** are settled by extraction, where the evidence is: an episode's lines retire the earlier facts they show
  are no longer true (`supersessions.jsonl`). The owner's lines win over everything. A `conditional` observation is
  never a page line.

**The owner's edits** hold: a line the owner writes or rewrites is recorded as `keep-mine` and stays as written; a generated
line the owner deletes is recorded as `not-important` for its observations on that page.

## situations/<id>.json

The situation (docs/glossary.md) of the owner (`me`), someone with a page or an organization of his directory, written by
`situations.ts`, by day and at night, when its inputs changed, one call per subject with an episode: `subject` (`person:<id>`),
`parts` (each `markdown`, written to him as "you", and `cites`: the `ep_` ids of the episodes, the page's ref or the
story's `<ref>/story` it rests on), `shown` (every ref the call was shown, cited or not, with the units and facts behind its episodes and the facts in none: a deletion reaching one hides it), `inputs` (a hash of the prompt's variant name (`madeBy.prompt`) and what was shown:
the episodes with them in the 30 days ending at their newest, the last 10 with their facts, a digest of the page with the facts that sit in no episode and, while the
`personas` add-on is on, the persona's readings; never the story, another summary, and never the date), `built`,
`madeBy`, `schemaVersion` (2; a file of 1 reads as absent until it is redone). Rewritten whole. The owner’s `shown` includes a digest of retention instructions, one of each line of the page read (`page-line:`) and one of each episode with its facts (`read:`). Eligible wording from earlier that day can guide phrasing but never backs a citation or enters `inputs`. Kept however old their newest episode; removed when the person has no page any more or the organization left
his directory. A reader drops a part whose episode is no longer live, and the whole situation when `madeBy.prompt` is
not the variant now or a deletion it was shown is newer (`situation:<ref>`). His correction is a line on the page.

## project-situations/<project>.json

Where a project underway stands now, written by `project-situations.ts`, by day and at night, when its inputs changed, in the
situation's shape: `subject` (its directory id), `parts` (`cites`: the refs of the matter steps it rests on), `inputs` (a
hash of the prompt's variant name and what was shown: the directory entry's deadlines, name, status and notes, and each
running matter's name, goal, next step, open steps and newest 12 steps; never the date and never a matter's status,
which follows the clock), `built`, `madeBy`, `schemaVersion` (2). Kept apart from `situations/`, whose files are all
people's. Rewritten whole, never from its own last version; removed when the project is no longer underway or shows no
running matter. A reader drops a part whose step no matter of the project holds any more, and the whole situation when
`madeBy.prompt` is not the variant now or a deletion reached a step it was shown (`project-situation:<project>`).

## matter-situations/<matter>.json (retired)

Retired in the pre-release Matter replacement: each Matter's durable working Markdown (`body` plus independent `owner_note` events on `memory/matter-log.jsonl`, rendered by `renderMatterDocument`) replaced the nightly LLM situation file. No writer or reader remains.

## personas/<id>.json

What someone with a page (`pagedNow`) is like, wants and can give, and what keeps happening between them and the owner, or the owner
himself across everyone (`me`), written by `personal/personas.ts` from 3 years of their 1:1 chats and mail threads
(`directChats`), the group chat-days they wrote in and his recorded conversations where they spoke: `page` (`person:<id>`), `lines` (each `facet`: `traits`, `wants`, `offers`, `balance`, `reacts`, `pattern`, `approach`, or
`writes` with `writer` `owner` or `them`, `kind` null across channels, `chat` or `mail`, and `source` when one app
differs (still written, no longer shown: the communication styles are); `text`; `quotes`, each `at` and `text`, words found in a chat message or a recorded turn the call was shown, a `writes`
line's in that writer's own 1:1 chat messages, never in mail, whose text holds quoted history), `gist` (the same call's 2 or 3 sentences on what they are like, what keeps happening between them and him, and what works with them, shown first; his request of 9 Nov 2026), `inputs` (a hash of the prompt version and the
days, recordings and counts shown, over the 3 years ending at their newest day, not the page or the date), `built`, `madeBy`, `schemaVersion`. Rewritten whole when its inputs changed
and it is a week old; removed when the person has no page or nothing ever passed between them (no 1:1 or group
chat-day, no recording). Nothing is
written or removed on a night a source can't be read.

## histories/<id>.json

The past months between the owner and someone with a page (`pagedNow`), written by `personal/histories.ts` from their
one-to-one chats and mail threads (`directChats`) and the summaries of the conversations recorded in person where their voice is named (`currentSummaries`, `heardPersonOf`), while the `histories` add-on is on: `months` (oldest first; each
`month` `YYYY-MM`, the local month its exchanges and conversations start in; `parts`, one per call that read it, each a `summary` with
no quotation marks and `quotes`, each `at`, `text` and `writer` `owner` or `them`, words found in a message the call
was shown, none when nothing was long enough to find; `inputs`, a hash of the prompt version and the lines shown;
`built`, `madeBy`, stamped `-with-inPerson` when a call showed a conversation in person), `story` (null until one is told: `text`, `through` the year of the newest month it covers, at most the last closed year, `inputs` a hash
of the prompt version and those months, `built`, `madeBy`), `schemaVersion`. Only closed months, from the setting's
`from` on; a month of calls only has none. A month is replaced whole when read again (its inputs changed: a late
backup, a late mail), the story when its months changed and none still waits; the last version stays in the data
repo's history. A file is never removed. Nothing is read on a night a source can't be read.

## communication-styles/<id>.json

How each person with a page (`pagedNow`) writes to the owner and he to them, written by `memory/communication-styles/communication-styles.ts` from their
newest 120 1:1 chat messages and 30 mails, both ways (`directChats`; Life's own output, the agent's reports and the drafts
Life sent that are not his words left out: `sentDraftsOf`, per bubble). Beside them, by the same writer under the lock: `chat-<sha8>.json`,
a chat style (a group, or a 1:1 with no paged person; the chat's newest 120 messages, his and others'), and `mail-<sha8>.json`,
a mail address with no page (the mails with it since the oldest of his newest 30 to it); each made by its style want
(`host/watcher/style-refresh.ts`) and only with at least 5 of his messages, drafts Life sent left out (a person's made there reads
their own sample, as the night does, never the one chat that wanted it). `page` (`person:<id>`, `chat:<source>|<key>` or `mail:<address>`), `lines` (each `writer` `owner` or `them`, `kind` null across channels, `chat` or `mail`, `source` when one app
differs, `text`, `quotes`, each `at` and `text`, words found in a chat message that writer sent, never in mail), `inputs` (a hash of
the prompt version and the messages shown, not the date), `built`, `madeBy`, `schemaVersion` 2. Rewritten whole when its inputs
changed and it is a week old, or on an event (his sent typed card or hand edit in its chat, 30 new messages there), at most
once a day per target and 20 an hour; never removed. A draft names a style by its digest (`styleDigestOf`, its lines' hash). A file of the 6 Nov shape (`schemaVersion` 1,
his style only) reads as none and is replaced when its person is next due. Nothing is written or removed on a night a source can't be read.

## appointments.json

What he is due at, written by `appointments.ts` each night its inputs changed (the prompt version, his day and zone,
the facts ahead it reads and the appointments held): `appointments` (each `id` `apt_…`, `title`, `start` and `end` local `YYYY-MM-DD HH:MM`,
or `YYYY-MM-DD` with `allDay` and the last day inclusive, `zone` (the place's, when not his then), `place`,
`timeGuessed`, `observations` it rests on), `inputs`, `built`, `madeBy`, `schemaVersion`. Rewritten whole; an
appointment read again keeps the id of the held one it shares the most facts with (code decides, never the model),
else its id is its facts' hash. One the reply forgets stays while its facts hold and no new one cites them. A night whose reply holds none valid keeps the last.

## appointment-events.jsonl

The calendar sync's lines and his Remove and Undo (`appointments-calendar.ts`), appended outside the lock, one at a
time in the watcher: `{schemaVersion: 1, at, appointment, calendar, event, observations | messages, occurrence?, op}` (the night's
appointment's facts, or the message keys an appointment agreed in new lines was read from; optional `occurrence: {allDay?, from, start?, to, zone?}` keeps the published bounds and publication zone across Remove and replay), `op` `created` (its event's
id in that calendar; one written in another calendar counts as never written), `removed` (Life deleted it, its
appointment gone), `refused` (that event gone by his hand or an agent's, or by his Remove) or `restored` (his Undo,
which lifts the refusal); `confirmed: true` on his Remove of one he had confirmed and on its Undo, so it comes back
confirmed. A refusal holds in every calendar. No appointment citing every fact of a refused one is written again.

## ledger.jsonl

What Life did outside itself on the owner's clear request (appended by `changeTodoItem`, `apps/server/src/host/acts/change-todo-item.ts`), what the owner changed in
Reminders by hand (read back by the watcher, `apps/server/src/host/watcher/todo-list-changes.ts`), and the owner's asks of his agents (`apps/server/src/host/acts/asks.ts`):
`{schemaVersion: 1, id, at, kind, instruction?: {ref, quote, at}, why, target, before?, after, result, error?, via, timing?}`.

- `id`: `entry_` + 12 hex of SHA-1 over `ref | kind | normalized title` (an ask: its `after.title`, which is none now; a split hashed its
  parent's id instead of `ref`): the same words change a to-do item or ask once; a failed try may rerun.
- `instruction`: the owner's words; `ref` is a voice server `jobId:turnIndex@at` (for an ask, its wake turn), `session:<at>` (`bun life
  change-todo-item` or `ask`) or `connector:<at>` (an ask the agent recorded from a chat, before 2 Nov 2026) or an observation's id (an add of the
  auto-add permission: the owner's quote and when the owner said it). `at`: when the owner said it.
- `kind`: `add`, `edit`, `done`, `remove`, `undone` (ticked back open), `restore` (back from Recently Deleted), `import` (a to-do item
  Life links with no change: the first sync's baseline, fields it learns, its own add whose answer was lost), `ask`, `auto_add` (the auto-add permission on or off, `after.on`, `target` `auto_add`,
  the owner's words in `instruction`; the latest one stands). An ask's old lines (`TASK_LINES`), written until 2 Nov 2026 and only parsed now,
  have no `instruction` and the ask's id as `target`: `update` (the agent: `after` is the update, `state` working, waiting-owner, done or dropped, with `deadline`, `note`, `on`, `question`, `outcome`,
  `reason`, `steps` [{title, done}], `taken`), `reply` (what the agent told the owner: `after.text`,
  clipped at 4,000 characters; one on no ask has `target` `chat`) and, until 20 Oct, `nudge` (Life: `after.why`) and `steer` (the owner's change to the agent's list item, `after.changes` and `note`). Id: `entry_` + 12 hex over
  `<task>@<at> | kind` (a reply's also over its text).
- `target`: `reminder:<numericId>` or `gtask:<list>/<task>` (the actions backend's item), `reminder:new` or `gtask:new` (a failed add), `AGENT_WORD` (an ask), an ask's id (its old lines) or `chat`
  (a reply on no ask).
  `before` / `after`: the to-do item's fields before, and what was written; never a transcript. An add's `after.deepLinkId` is
  the to-do item's deepLink UUID (it finds it after a move); a line read from Reminders may carry `created`, `deleted`,
  `lost` (gone from the owner's lists and not in Recently Deleted: purged, or on a shared list) and, in `before`, the old
  `id` of a to-do item whose move gave it a new one. An ask's
  `after`: `agent` (`agent_service`, the built-in agent his asks go to; before 21 Nov 2026 also an agent of the old `agents` setting: his spoken ask of the agent service has `conversation`; his word about a registered agent has `agentChange`: the change `change_registered_agent` names, `AgentChange`, and for a start in his own words through Ask Life `entry`, the thread entry they are in; his words handed to one agent have `to`, `entry`, `kind`, `matter`, `reportsTo` and `context`, what Life added for the worker, never his words; or his complaint, with `complaint`: `{ref, cause, card, report, kind, stage, prompt}`, `Complaint`: the last three the card's kind, the stage that made it and its prompt when made, its `instruction.ref` `complaint:<its key>`; lines before 22 Nov 2026, his press of "Wrong…", also hold `shown` and `isAsShown`), `confidence` (`high`: the voice server says the owner spoke, or a session; `low`: no speaker, or the owner's own wake misheard as a name), and for speech `conversation`
  and `turns` (the turn numbers when it was heard; a late upload can move them, so `fetch` takes the `ref`, and the
  event carries only that), and `wakeStart` when it matched his phone's own wake mark (that mark's `start`: his phone's
  key for the ask's state, and why the server's receipt push is skipped; `wakeMarked: true` on lines before 21 Dec 2026),
  or `rootWakeStart` on a verified continuation or refused continuation span inheriting the root wake for paired-phone
  continuity without claiming wake ownership; a span of more than one turn has `turnsSaid` (each turn's `at` and `quote`, from 21 Dec 2026; a send from his phone that took its first turns leaves those he said after it asked as a continuation); a marked wake the hearing dropped (`host/watcher/spoken-ask/wake/marked-wake-ends.ts`, `instruction.ref` `wake:<job>`, an empty quote) has `confidence` `none`, `wakeStart`, `markedWakeEnd` (`notYou`, `voiceUnknown`, `noRequest` or `wordsFailed`) and `turnRefs` (its recording's turn refs, ids only); a refused wake he confirmed as his voice (`host/watcher/spoken-ask/wake/confirmed-wake.ts`, 30 Dec 2026) has a second line with the same `instruction.ref`, `ownerConfirmed: true` and an id made from `confirmed:<ref>`, which stands for that `ref` over the refusal; on an ask the agent recorded before 2 Nov 2026, `title` and, for a split, `parent` (the ask it came from, whose `instruction` it repeats). A heard
  ask's `timing`: `ended` (the owner's last turn of it ended) and `arrived` (the voice server's feed had brought all of it); with
  `instruction.at` and `at` it is what `bun life asks` lists.
- `result`: `ok` (`error: "partial: …"` when a private field failed; always for an ask), `failed` (alerted at once),
  `duplicate` (an open to-do item had the title; nothing written) or `intent` (written by `changeTodoItem` just before a Reminders
  write, with the same `id` as the outcome line after it: a value it tried is Life's, never the owner's). `via`: `session`
  (a Claude session or CLI command), `connector` (the agent's chats, updates and replies, until 2 Nov 2026), `watch` (the watcher: a "hey Life" heard, a `hey <agent>` until 21 Nov 2026; a
  nudge or a steer until 20 Oct) or `todo_list` (the owner's own change in his to-do list, with no `instruction`: state, never the owner's
  words). Intents, imports and his complaints are left out
  of `read_day`'s and the nightly's Actions and of the change feed (`isListed`, `isComplaint`).
- Lines from before 19 Oct also have `kind` `instinct` (an email, `target` `mailto:<address>`), `timing` with `heard`,
  `modelMs` and `actMs`, and a model as `via`; they still parse.

## fact-checks.jsonl

The fact checks he answered, as he was shown them, append-only; no longer written (4 Dec 2026: an ending check is now
a matter's, answered by `recordMatterControl` or `reopenMatter`). Its lines, as written then:
`{schemaVersion: 1, ref, text, group, kind, source, date, units, at}` and an optional `endedBy` (`ref`: the observation's or episode's id). A line with `endedBy` is an ending check (an open step `readRequestsForOwner` lists): `ref` is the open step, `endedBy` the step a link says ended it, `text` "Life thinks this is done: <the step>" (lines before this PR's day, 14 Nov 2026, read "Done? <the step>"), `source` the channel of the later step (null for an episode); the later step's words are not stored; his answer is about that link: true or outdated is the existing `outdated` correction on the step (his word it is done), false removes the link between those two ids for good (a step re-read under a new id can be tied again), partly and skip say nothing. The record is frozen (what the owner was shown), so it copies what it needs:
`kind` (`fact`, `plan`, `reported`: the observation's `modality`; or `episode`), `source` (its channel; null for an episode), `date` (the observation's day) and `units` (what it was read from). Lines drawn at the night until 14 Nov 2026 (the doubtful memory lines, at most 5 open, drawn by `drawFactChecks`) stay as they are; those never answered are not open.

## fact-check-answers.jsonl

The owner's answers to the fact checks (a `FactCheckAnswer`), append-only, read only (written by `recordFactCheckAnswer` until 4 Dec 2026: his answer to an ending check through `answer_request_for_owner`; `correct_memory` `fact_check` until 18 Nov 2026, his decisions-page tap before 8 Nov 2026, his fact-check loop before 30 Oct, and the check page before 29 Oct): `{schemaVersion: 1, ref, answer,
at, note?}`, `answer` `true`, `false`, `partly` (from 29 Oct), `outdated` (true when Life recorded it, not anymore),
`skip` or null (the owner took their last answer back); `note` his why, in his words. Only an ending check open now can be answered (from 18 Nov 2026; before, any line here too). What each answer means is one table (`ANSWERS`, `memory/corrections/corrections.ts`). The latest line for an observation is the owner's answer. A `false` hides the observation as a `wrong` correction would
(`readCorrections` adds it, note `rated false` and his why), so an undo or a later `true` lifts it; a `partly` does the
same (note `rated partly: <his why>`) and the eval leaves it out, like a `skip`; a `true` confirms it, but never
lifts a `wrong` the owner said in conversation (`corrections.jsonl`). An `outdated` reads as an `outdated` correction
(`readCorrections` adds it, note `rated outdated`), which retires the observation by itself (`outdatedBy`, `validTo` the answer's UTC day), after extraction's own; on an
episode it changes nothing. A skipped fact check is not asked again.

## scores.jsonl

How the memory scored against the owner's fact-check answers, one line per run of `bun scripts/evals/fact-eval.ts --fact-check-answers` with something to judge,
append-only: `{schemaVersion: 1, run, at, answered, trues, held, missed, contradicted, restated, both, ungraded, outdated, gone}`: of `answered`
fact checks judged (`trues` of them true), each as of its own day (against the memory lines said by then), `held` true ones the memory still states, `missed` true ones it no longer states, `contradicted` true ones it
contradicts, `restated` false ones it says again, `both` ones it states and contradicts (kept both: counted apart since 28 Oct 2026, before in
`contradicted` or `restated`; absent then), `ungraded` ones the judge left out; `outdated` ones (counted true and held, not judged: closures Life
missed; absent before 19 Oct); `gone` answered fact checks were not
judged because none of their units is live any more (a regrouped conversation, or a unit a code rule now drops).

## supersessions.jsonl

Observations a newer one replaced, written by code (the ledger is never edited): `{schemaVersion: 1, observation, by,
validTo, why, page?, madeBy, at}`. `observation` holds until `validTo` (the newer one's `validFrom`, else its day).
Retired observations leave the pages and searches; they stay in the ledger. Extraction (from `memory-extract.v3`, no
`page`) retires an earlier fact an episode's lines show is no longer true; `by` was said after it. Until 18 Oct pages
decided it (`page`; `by` outranked `observation`: later day, then written over spoken, then the owner's own words). A
retirement stands only while `by` is current: a replacement re-read away retires nothing.

## zones.jsonl

Where the owner was, as an IANA time zone, append-only: `{schemaVersion: 1, from, tz, source?}`, the zone from `from` on,
read in `from` order (the earliest also covers everything before it). Every local day and time in memory/ comes from it (`zoneAt`,
`apps/server/src/memory/time/zone-store.ts`), so a unit's day, and the id of a chat-day or mail thread-day, stays the same when the day is
read again from another country. The nightly tick (every 30 minutes) appends a line when where he is (`readZoneHere`:
the phone's zone from its newest heartbeat, whatever its age; the Mac's own zone, never a `TZ` variable, only when no
phone ever named one; nothing when the voice server is set up but can't be read) differs from the latest one, taking effect at once, or at the next midnight
of the zone ahead when the two are on different days (`cutAt`). A later observation replaces any pending cuts by appending lines at the same instants. What came before it was noticed keeps the old zone. A local date can recur in disjoint instant ranges or be skipped during travel or an offset change. The present (`dayNow`) follows the latest line at once, even before its
`from`. `bun life init` seeds it by the same rule (both through `noteZones`, the one writer). The owner's own account of his past (a line without `source`) may be appended later only before the first day memory has units of: an earlier unit's day, and so its id, would move. Derived lines are not held to that: they replace the stored zone of a day, and the days below keep theirs. Before the first recorded line, history is derived from the day's own evidence (`historical-zones.ts`, `docs/operations.md`): a line with `source: "mail"` comes from his sent mail's Date headers, one with `source: "photos"` from the offsets of photos that place him, both as `Etc/GMT±N` with the reversed IANA sign. A line without `source` is a record of where he was, and the first of those ends the derived era: only the days before it are set, deferred (a quarter-hour photo, a travel day) or gapped by evidence. A later line at the same `from` replaces an earlier one, so a derived zone is corrected by appending, never by rewriting a line. No city or inferred flag is stored. Gap evidence can be re-derived for later model backfill. A settled day (a day a record cites by a unit id, a day on or after the first episode, a deferred day that holds units, each with one neighbour) keeps its stored zone, so those units' dates and ids stay.

## labels.jsonl

The owner's hand labels on units, appended by a Claude session when the owner says a unit matters or doesn't (see AGENTS.md); the latest line for a unit wins.
`{schemaVersion: 1, unitId, important: boolean, type?, area?, at}`. They are the frozen evaluation set for the verdicts: a
unit is important to the owner or it isn't; `type` is the right one when the owner gave it, `area` the right area (an id from `truth/areas.yaml`).

A label belongs to a unit id, so labels are only as stable as the ids. A conversation-day's id is stable per conversation
and day: when the voice server regroups a conversation, its units get new ids, and labels (and observations) on the old ones
point at units that no longer exist (the agreement figure counts them as "not in memory/units"). **Any change to
how stored unit ids are made ships an old→new id map applied to `labels.jsonl` in the same commit**; a new recipe for
new units only, every stored id kept (conversation-days beside the stored chapters), is not one.

## Agent notes folder

`agentService.agentsRepo` is the optional absolute path to the agent notes folder. Matter work notes live in `matter-log.jsonl`.
A successful startup check writes `state/agent-notes-migrated.json` with the conversion time (`at`). See [backups](operations.md) for recovery.

## migrations.jsonl

The renames of stored names Life has written into this data, one line each, append-only: `{schemaVersion: 1, name,
at}`. `stored-names-2026-10-22` (the retired startup migration module, see git history): the names of docs/glossary.md, written once by
the app at its next start (.claude/rules/memory.md, "A rename or a new field backfills"); before it, the ledger was `actions.jsonl`, ids were `u_`,
`act_` and `inf-`, the types `todo`, `waiting` and `person`, `importance` was `salience`, a ledger entry's `via` was
`madeBy`, a statement's and a rating's `ref` was `claim`, a task update's `taken` was `claim`, `waiting-owner` was
`waiting-eric`, and the agent's word was `atlas`. `observation-choice-2026-10-29` (the same file, since removed): the
observation type `decision` is `choice` (his OK, 29 Oct 2026: "decision" is his loops' questions now), each such
observation's id minted again and every citation of it rewritten. The data repo's commits
"Memory: before the stored names' rename" and "Memory: stored names renamed" hold both sides of the first, "Memory:
before the observation type's rename" and "Memory: the observation type decision is choice" of the second.
`agents-2026-10-31` (the same file, since removed): the one agent became agents by name (the settings' `agent` became `agents:
{<name>: {wake, misheard, start: {command, on}}}`, its `client` and `transport` gone); its name was stamped on every
ask (`after.agent`), every request it asked (the `asked` line's `agent`, fact checks aside) and every paired app's
refresh record, each line in its place; "Memory: before the agent's name is stamped" and "Memory: asks and requests
name their agent (agents-2026-10-31)" hold both sides.
`episodes-2026-11` (the same file, since removed): moments became episodes, only what happened: `memory/moments/`
became `memory/episodes/`, a line not `happened` went, `why` became `what`, ids `mom_` became `ep_` wherever cited, a
fact check's kind `moment` became `episode` and its group `events` `episodes`; "Memory: before moments become episodes" and "Memory: moments are
episodes, what happened, with what came of it (episodes-2026-11)" hold both sides.
`names-2026-11` (the same file, since removed): one word per concept, S1 to S27 of its
pull request: `statements.jsonl`, `ratings.jsonl` and `told.jsonl` became `fact-checks.jsonl`, `fact-check-answers.jsonl` and
`told-life.jsonl` (the told units and what cites them by their new ids); `entities` became `subjects`, `surface` and
`surfaces` `nameOrHandle`, `nameAsWritten`, `namesAndHandles` or `handles` by the file; `matters` `important`, `wording`
`promptDigest`, `what` `description`, `rated` `answered`; a ledger's `grant` `auto_add`, `reminders` `todo_list` and
`after.link` `after.deepLinkId`; a page's History `Earlier` and `bond` `between_us`; five prompts' names in each `madeBy`;
the settings' keys and the log's `run.phase` as `run.entered`. "Memory: before the names' rename" and
"Memory: stored names renamed (names-2026-11)" hold both sides.
`voice-source-2026-12` (the retired startup migration module, see git history): the voice source's name `lifelog` became `voice` in the
typed fields that hold a source (a unit's `source`, an observation's `source.channel`, a fact check's `source`, a
publication's `sources`) and as the `<source>|` prefix of the message keys (read replies' and appointment events'
`messages`, a correction's `inConversation`), plus the settings' `sources` and the past days' logged `reads`; never in
text, nor the project `lifelog`; a voice unit's id keeps its recipe. "Memory: before the voice source's rename" and
"Memory: the voice source renamed (voice-source-2026-12)" hold both sides.

## The search index (not in memory/)

`LIFE_STATE_DIR/memory/index.sqlite` ([schema version](../apps/server/src/memory/index/memory-store.ts), WAL, rebuildable, never exported) is maintained incrementally by `reindex` (`memory/search/index-writer.ts`) and synced on demand by raw-table readers (`memory/index/memory-store.ts`, `memory/ledger/ledger-store.ts`, `memory/owner-requests/owner-request-store.ts`). It is a projection (`memory/store/projection.ts`, `openProjection`): any schema version mismatch or corrupt file deletes (`""`, `-wal`, `-shm`) and rebuilds cleanly. It holds:

- **The engine's cursor & stamp tables:** `projection_cursors` (`path`, `ino`, `birthtime_ms`, `mtime_ms`, `size`, `offset`, `tail_digest`) and `projection_stamps` (`name`, `value`) storing keys `db_id`, `directory_stamp` (`readDirectoryStamp`: truth/, contacts, inferred people, pictures, the lid map; never his corrections), `frozen_switches` (the add-on switches the frozen-only set hangs on), `pages_stamp`, `summaries_stamp`, `truth_mtime`, `ledger_epoch`, `owner_requests_epoch`.
- **What `reindex` re-projects (B-MEMORY):** `index_dirty` (`seq`, `kind` `unit`/`unit-observations`/`observation`/`episode`/`ref`, `id`): every sync of a raw table, a reader's too, appends the ids it touched, and `reindex` deletes the rows it read once it re-projected them; `correction_refs` (`ref`): every ref `corrections.jsonl` names (`refsOfCorrection`, as written and as `refKeyOf` keys it), so a rewritten file marks them all; `person_digests` (`person`, `digest`, `names`: the names and handles the projection reads of each person or lid, JSON): a changed, added or removed one re-projects only the rows naming them (more than `MAX_DIRTY_PEOPLE` = 200 at once: one full pass); `frozen_only` (`observation`): the observations only a frozen section cites, diffed when the pages move.
- **His answered fact checks (C1):** `answered_checks` (`ref` primary key, `at`, `answer`, `note`, `seq`: the ref's first line, kept on a later answer; index `(at, seq)`), the latest answer per ref of `fact-check-answers.jsonl`; `ending_checks` (`ref`): the refs of `fact-checks.jsonl`'s ending checks. Read a page at a time by `readAnsweredCorrectionsPage` (`memory/index/answered-checks.ts`), by key continuation.
- **Raw JSONL mirror tables (stored as stored; deletions and corrections applied at read time):** `episode_lines`, `episode_units`, `episode_people_raw`; `observation_lines`, `obs_subjects_raw`, `extracted_lines`, `supersession_lines`; `unit_lines`, `unit_people_raw`, `unit_quotes`; `ledger_lines`; `owner_request_lines`, `owner_request_cards`, `owner_request_refs`.
- **Projected search tables:** `observations` (with `superseded_by` and its end date in `valid_to` for retired ones, its `home` page and the
  `detail` it states), full-text table
  `search` (text and quote, accent-insensitive) and table `observation_subjects` (observation, subject: who or what each is about); and the units: table `units`,
  full-text table `unit_search` (title, a chapter's or repo-day's summary, verdict topics), `unit_topics` and `unit_people`; `search_hashes` and `searched_texts`; and
  `episode_days` (episode, each day file holding a line of it) and `episode_people` (episode, person as of today). Delete it (with its
  `-wal` and `-shm` files) any time. Agents read it, and the pages, through `bun life memory search|fetch|day|person|area|topics|requests-for-owner|chats|places` (read-only).

Messaging search (`LIFE_STATE_DIR/chat-search.sqlite`, [schema version](../apps/server/src/memory/search/chat-search-index.ts)) holds each message's source, chat, id and instant, with Unicode prefix and Thai trigram FTS tables. Time-ordered rowids use millisecond buckets with ties. It is rebuildable: an old schema answers no hits until chat-sync rebuilds it. Every shown hit is checked against its source in a batched read, and deletions apply before it is returned.

Changed periods (refreshed explicitly by `memory/units/period-writer.ts`, read without writes by `changed-periods.ts`; `LIFE_STATE_DIR/memory/period-cursors.sqlite`, [schema version](../apps/server/src/memory/units/period-writer.ts), WAL, rebuildable, never exported; `memory/units/changed-periods.ts`): `chat_months(source, chat, month, digest, seq)` (a digest per cell of his chats and mail, never words; an emptied cell keeps `digest = ''` at its new `seq`), `chats(source, chat, first_at, chat_name, all_calls, senders, he_wrote)` (what `chatPerson` decides a 1:1 chat's person from, and whether he ever wrote in it: the exchange reads' two-way chats), `period_cursors(consumer, source, cursor_json)` (each source's change cursor under the directory's empty consumer; each consumer's `seq` and `state`), the engine's `projection_cursors` (`<consumer>:<path>` for `read-replies/` and `corrections.jsonl`), `exchange_months(ref, month, digest)` and `history_months(ref, month, digest, inputs, calls)` (each consumer's per-(person, month) digests), `closeness_days(source, chat, day, sent, got, voice)` (closeness's per-(chat, local day) counts over its 3-year window, summed each night by today's person of each chat), `style_targets(ref, sample_json)` (each paged person's communication-style sample, the newest messages a style reads: his words, derived, never exported) and `persona_inputs(ref, inputs, heard)` (each eligible person's persona `inputs` digest and their recordings' ids and hashes). Delete it any time: each consumer reads cold once, its model calls still gated by its stored outputs. Replaces `addon-cursors.json`.

## The archive's chat rows (not in memory/)

Beside each chat archive's `messages` (`archive/<source>.sqlite`), appended by the archive process only, read only by
the chat page; nothing of them reaches units (`sources/tests/memory-reads-unchanged.test.ts`):

- `reactions` (bridged stores): one row per version of a chat reaction, `{chat, eventId, onEventId, sender, fromMe, key,
  at, removed, seenAt}`, unique `(chat, eventId, removed)`: added, then `removed = 1` for its redaction; removed whenever
  such a row exists, whatever the order. WhatsApp's and iMessage's are read live, never copied.
- `stickers` (bridged stores): one row per version of a sticker (an `m.sticker`, never a `messages` row), `{chat,
  eventId, stream, sender, fromMe, at, alt, file, removed, seenAt}`, `file` JSON `{url, mime, name, size, w, h}`, unique
  `(chat, eventId, removed)` as `reactions`.
- `message_details` (bridged and WhatsApp stores): one row per message version that carries details or is an edit,
  `{chat, eventId|id, stream, editedAt, replyTo, kind, preview, thumbnail, seenAt}`; `stream` the version's own order
  (a bridged event's stream ordering; WhatsApp: the archive rowid of the message's first version), `editedAt` an edit's
  own time (bridged events), `kind` `gif` or `voice` (WhatsApp's is its row's type, `gif` beside it when its bridge says so;
  on a type 12 row, why its content was not given: `view-once`, `undecryptable`, `withheld`, `unsupported`), `preview`
  JSON `{url, title, description, image}` (an Instagram post shared with its picture: its link and whole title; WhatsApp's
  `image` is a file under `media/`). Read per field by `stream`, never by rowid; no unique key, every write deduped
  (`insertDetails`, `sources/archive/archived.ts`).

The independent WhatsApp cursors in `LIFE_STATE_DIR` are `archive-whatsapp-bridge.json` (login, first link, adopted baseline, cutover, stream and pending mappings) and `archive-whatsapp-history.json` (explicit Desktop request, progress, frozen upper key and account). A prepared `.next` cursor is published only on a matching committed slice. `archive-whatsapp-bridge-issue.json` holds a blocking account or identity issue until resolved. `archive-whatsapp-bridge-details.json` is the range of the one-time re-read that gives messages copied since the cutover what an earlier copier left out (replies, previews, the GIF mark, calls, stickers, places, notices, with their edits and deletions): `after` and `through` its events, `from` and `to` the archive rows it added, which are history and never arrivals (`to` absent until it is done). An unverified adoption candidate in the issue file can only be used to request the two Desktop matches. It never authorizes capture or sends.

## The matter index (not in memory/)

One rebuildable derived SQLite store in `LIFE_STATE_DIR/memory/matter-index.sqlite` (WAL, never exported, a projection keyed on
[the schema version](../apps/server/src/memory/matters/matter-index-schema.ts); `memory/matters/matter-index.ts` over `memory/store/projection.ts`):

- The engine's `projection_cursors` (the log's one cursor: where the fold stopped, its inode, birth time and tail digest)
  and `projection_stamps` (`deletions`, a digest of only the deleted and cut refs that touch `log_refs`; a change
  forgets the cursor, so the next sync rebuilds).
- `matters`: one row per matter (`id`, `position` = first log offset, `status` `open`/`closing`/`closed`/`merged`,
  `merged_into`, `primary_ref`, nullable integer `latest_ref_at`, integer `changed_at` (its last event instant), folded `MatterNow` JSON
  including its revision, his holds on it, and its accepted event ids), indexed on `(status, position)`, `(primary_ref, status)`,
  `(status, changed_at)` (the sweep's recently closed matters, `readSweepMatters`) and `latest_ref_at` where not null. The latter is null
  for merged or dropped matters; otherwise the newest source or first step-ref instant (`Date.parse`). Answers
  `readOpenMatters`, `readMatterById`, `readMergedInto`, `readMatterByKey`, and
  `readMattersSince` without folding the log. Extraction reads only rows citing records since its input window.
- `log_refs`: every ref cited by the log (normalized via `refKeyOf`), so deletions that do not touch the matter log
  leave the deletions stamp unchanged and never trigger a rebuild.

Grow and full rebuild each run in one `BEGIN IMMEDIATE` transaction, re-reading the cursor inside it so concurrent
processes never interleave. A read of an index that already covers the log and the deletions (version, cursor and stamp) takes no lock
and writes nothing, on a kept read-only connection (Windows opens one per read: it deletes no file held open). Every connection that writes, and corrupt-file recovery, holds the sibling `.lock` through close; a lock timeout
or SQLite busy answers a read from the last committed snapshot and refuses a write as `busy`, never reading the log whole. The next read rebuilds a missing or corrupt index. Each custom log defaults to
its own `<log>.sqlite`; an explicit cache path wins.

## The Mac's access statuses (not in memory/)

`LIFE_STATE_DIR/access-statuses.json`: `{statuses: {accessibility, automation, calendars, contacts, full_disk_access, photos, screen_recording}, freeGb}`,
each status `done`, `missing` or `refused`, as the permissions helper last read them (`host/platform/mac-access.ts`'s `readAccessNow`,
on the watcher's minute while an access card or Messages handoff is active, and on his "Show on my computer"). Rewritten whole when it changes, never
migrated: machine state, from which an access card's steps are worked out when read (`memory/asks/access.ts`).

## Computer handoffs (not in memory/)

`LIFE_STATE_DIR/computer-handoffs.json`: `[{id, title, detail?, steps?: [{check, status, text}], action, requestedAt, acknowledgedAt}]`,
the steps sent from his phone ("Show on my computer") to Life's menu bar on macOS or system tray on Windows (`memory/asks/computer-handoff.ts`,
written through the single file-locked writer in `host/platform/computer-handoffs.ts`, `computer-handoffs.json.lock`). Machine state, never memory:
`acknowledgedAt` is `null` (`pending`) until the desktop UI acknowledges holding the step (`shown`), and only an explicit click on his computer
runs `action` (`host/setup/open-computer-handoff.ts`). Stale entries whose cards lapsed, were withdrawn, deferred, or resolved are cleared by
the watcher's minute job (`host/owner-requests/done-seen.ts`).

## Mac steps opened (not in memory/)

`LIFE_STATE_DIR/mac-steps-opened.json`: `{<step id>: {at, was}}`, the Mac steps last opened on his Mac (`openMacSetupStep`,
`host/setup/mac-steps.ts`): when (ms), and the step's status then. An unfinished step reads `waiting` for up to one hour while its
status is unchanged or a check returns `unknown`. A confirmed change ends the wait. Rewritten whole on each opening, never migrated: machine state.

## Unfinished imports (not in memory/)

`LIFE_STATE_DIR/imports/<chatgpt|claude>.json`: `{source, folder, startedAt, done, total, days?}`, an import of his export that has
not ended (`host/integrations/unfinished-imports.ts`; written by `host/backups/assistant-import.ts` alone): `folder` its
unpacked export beside it (`unpacked-<12 hex>/`, its conversation files alone, `<folder>.lock` while a process uses it), `done` the
conversations judged of the `total` it judges, `days` the first and last day to collect when it ends (`{from, to}`, those of an import it took the place of included). A new file of the same assistant takes a stopped import's place, its copy kept first. Rewritten whole as each call ends, removed with its folder when the import
ends. `import.lock` is held while one runs, the assistant as its note. What is judged is in `imported.jsonl`: this file only counts and lets
"Continue" find its export. Never exported, never migrated: machine state.

## Why the agent service parked (not in memory/)

`LIFE_STATE_DIR/agent-service/parked.json`: `{at, error}`, rewritten whole by the agent service's helper when a store step fails and it
parks (`agent-service/agent-service.ts`). The Agents status card reads it against the helper's start (`host/status/agent-service-status.ts`):
red, with the error, while the helper that parked still runs. Never cleared: a newer start makes it stale.

## Agents' acts (not in memory/)

`LIFE_STATE_DIR/agent-service/agent-acts.jsonl`, append-only, one line per agent call that did something beyond reading:
`{at, session, tool, target, schemaVersion: 1}`, `session` the runtime's session ref (the agent service's `session.ref`), `target` the programs a shell ran with their subcommand (`> file` for a write by
redirection), or the files a writer changed (empty for an outside tool); never a command's arguments, a file's contents or a tool's input. Written beside the send
guard (`recordAgentAct`, `core/agent-acts.ts`; the guard's hook, under the call's `session_id`, once the call ran; a delegated
task's act under its root turn's session, `rootSessionOf`); read only by the action log, which finds each line's turn by
session and instant. Never rewritten or migrated.

`LIFE_STATE_DIR/agent-service/root-sessions.json`: `{<child thread>: <root session>}`, the delegated tasks' threads the T3
runtime follows now, each with its root turn's session, so the guard's hook keeps a child's act under that turn. Written
whole by the runtime alone (`linkRootSession`): a pair when it starts following a task, gone once Life's Stop of the run's
tasks settled; removed when the runtime first starts. Rebuildable, never exported.

`LIFE_STATE_DIR/agent-service/turn-recipients.json`: `{<session>: [<T3 instance>…] | null}`, the instances a scoped turn's work
may reach (`agentService.scopes`' `allowed`; `null` for a turn no scope limits), read by the guard's hook for the tasks that session and its followed
children delegate (`delegationRefusalOf`). Written whole by the T3 runtime alone (`setTurnRecipients`) before every turn's
prompt, its entry dropped once the turn ended; a scoped turn also holds a sentinel key (`[]`) until the file is removed when the runtime first starts, so an unlinked child (not yet linked, or whose turn ended) is refused delegation even after a later unscoped turn reuses the thread; unreadable, it refuses every delegation and is never rewritten. Rebuildable, never
exported.

## The owner changes (not in memory/)

`LIFE_STATE_DIR/owner-changes.jsonl`, append-only, one line per change to his settings, his directory, his chat marks or his
paired apps:
`{act: "setting"|"design"|"directory"|"chat-marks"|"chat-act"|"paired-app"|"host", what, ref, allowedBy, from?, at, schemaVersion: 1}`,
`ref` the setting's key, the file of `truth/` written, the chat marks' scopes or the revoked app's OAuth client id, `allowedBy` his words (`said`), his app's tap ("his tap in <the
app's OAuth client name>"), or his answer to a card; `from` (a setting's, since 9 Dec 2026; older lines have none) the
door it came through: `agent`, `tap`, `typed`, `spoken`, `terminal`, `setup`, `card`, or `filter` (a chat filter of his caught chats or let them back: `allowedBy` is the filter's words). Written only inside `changeSetting` (`host/settings/settings-gate.ts`),
`designCatalogAt().change` (`host/design/design-catalog-store.ts`), `changeDirectoryEntry` (`host/acts/change-directory-entry.ts`), `changeLocalChatState` (`host/messaging/chat-marks.ts`), `recordFilterReadings` (`host/messaging/chat-filters.ts`), `revokePairedApp`
(`host/http/oauth.ts`), a view of his computer's screen once it ended (`act: "host"`, `ref: "computer-screen"`, `what` how long, never what was seen or typed; `host/http/computer-screen.ts`) and, for his phone's
settings (applied by his phone), the main session's `change_setting` agent tool server, through
`recordOwnerChange` (`host/health/owner-changes.ts`); read only by the action log (`host/agents/action-log.ts`). Never rewritten or
migrated.

## Chat marks (not in memory/)

`LIFE_STATE_DIR/chat-marks.json`, written whole by its one writer, `changeLocalChatState` (`host/messaging/chat-marks.ts`; schema
`records/chat-mark.ts`): `{seq, changed: [{seq, scope}], filters?: [{id, on, words}], chats: {<chat ref>: {pinned?, mutedUntil?,
archived?, markedUnread?, hidden?, notify?, sound?}}, people: {<person ref>: {notify?, sound?}}, sources: {<source>: {notify?, sound?}}}`. `pinned`
is an order (1 the top), `mutedUntil` an instant or `"always"` (a past instant reads as unmuted), `archived` `true`
(he archived it) or `false` (he unarchived it, which beats every filter), `hidden` at most 500 read ids, `notify`
`on`, `quiet` or `off`, `sound` a notification sound (below); an unset mark is absent. `filters` holds his chat filters once he changed one (at most 10, `words`
at most 300 characters): absent, the default (ads, on); empty, he removed them all; its scope in `changed` is `list`. `seq` rises with each write and `changed` keeps its last
200 scopes. At most 4,000 chats carry a mark. `LIFE_STATE_DIR/chat-read-through.json`, by the same writer under the
same lock: `{seq, chats: {<chat ref>: {at, id}}}`, where Life read a chat through, kept only past the network's own.
`LIFE_STATE_DIR/chat-filter-readings.json` (schema `records/chat-filter-reading.ts`), written whole by
`host/messaging/chat-filters.ts` under that lock: `{calls: [<instant>], chats: {<chat ref>: {at, through: {at, id}, asked:
{<filter id>: <digest of its words>}, matches: [{filter, why}], messages?, letGo?}}}`, what a model made of each chat against
his filters; `calls` the last hour's model calls, `messages` the read ids shown (with a match only), `letGo` once Life
listed the chat again by itself. Rebuildable: without it every chat is listed and read again. A catch or its end raises
`chat-marks.json`'s `seq`, the chat in `changed`.
Keys are chat refs as written, folded through their source's `readChatKeyOf` when read. State: never rebuilt, migrated by
hand or exported away.

## Notification sounds (not in memory/)

`LIFE_STATE_DIR/notification-sounds/`, written by `keepSound` alone (`core/notification-sounds.ts`) under its own lock: `<id>.wav`
(mono or stereo 16-bit PCM, under 30 s), `id` being `snd_` and 16 hex of the file's SHA-256, and `index.json`, each id's name. The
five Life ships are read from `assets/notification-sounds/`, never copied. A file is never changed or removed: a mark, a setting
(`phone.notificationSounds`), a card, a reminder or an answer (the `thread-entry-sounds` cursor of `agent-service.sqlite`, the newest 200) may name it. `default` is the device's own sound and has no file.

## iMessage automation (not in memory/)

`LIFE_STATE_DIR/imessage-automation.json`, written whole by `proveAutomation` (`sources/imessage/imessage-automation-proof.ts`,
on his tap only) and his off (`life imessage-automation off`: `acts` and `provenFor` emptied, `testRows` kept); schema `core/imessage-automation.ts`: `{provenFor, acts, testRows}`. `provenFor` is the
`<imessage-cli version> <macOS build>` the test ran on; `acts` what it proved (`reaction`, `reply`, `edit`, `unsend`,
`read`, `typing`), read as none on another build; `testRows` every row the test made, as `imessage:<guid>`, only
growing: memory leaves them out by id (`isLifeOutput`). `LIFE_STATE_DIR/chat-leases.json` (`host/messaging/chat-leases.ts`, the
gateway its one writer): `{<chat ref>: <until ms>}`, the chats his phone has open; rebuildable.

## Codes and passwords

`LIFE_STATE_DIR/vault/items.json` stores encrypted logins and payment cards separately from message saves. A paired owner app sends the entire expected snapshot (null for first enrollment) and the desired snapshot to `POST /vault/items/replace`. The host compares under the Move lock and publishes atomically up to 8 MiB. It never unions divergent snapshots during restore. Clients authenticate all records before dropping historical deletion markers. An explicit reset can replace the computer copy without the old key.

V1 uses HMAC-SHA256 with `life-items-id-v1` for identification and AES-256-GCM with `life-items-v1/{id}` as associated data. It stays readable and writable until the owner rotates. V2 uses HKDF-SHA256 with salt `life-items-v2` and separate `id` and `encryption` labels. The associated data is `life-items-v2/{id}`. The recovery text includes a four-byte checksum. See `fixtures/vault-sync-v2.json` for the synthetic bytes 0 through 31.

`LIFE_STATE_DIR/vault/saves.json` holds the Vault ID, encrypted copies and deleted copy IDs. The first explicit save creates it. The ID is HMAC-SHA256 of `life-vault-id-v1` with the separate Vault key and remains after the last deletion. Each record binds a random ID to at most 64 KiB of AES-GCM data. The file limit is 8 MiB. See `host/backups/code-save-schema.ts`.

## The connector's sign-ins (not in memory/)

`LIFE_STATE_DIR/oauth/state.json` is a secret written whole by `host/connector/oauth-store.ts`. It holds the signing
`key`, the pending `pairing` with its proofs and endpoint ids, and the following records.

- `clients` maps a registered client id to `{name, redirects, phone?, phoneIds?, macApp?, macAppIds?, satellite?}`.
  A proved pairing grants its own token claim. The top-level `phoneIds` lists committed phone endpoints only.
  Mac app endpoints stay on their client in `macAppIds`.
- `grants` holds `{id, codeExpires, client?}`. A registered client's key is its client id. For a metadata document
  each pending code has its own pairing id as key and the shared URL as `client`. After code expiry its refresh
  record proves the pairing. Revoking the URL removes all its grants and refresh records.
- `refresh` maps each token hash to `{agent?, client, pairingId?, expires, uses?}`. New tokens carry the grant's
  `id` as `pairingId`. The initial generation can lack an id.

`LIFE_STATE_DIR/1password.json` (`SECRETS.onePassword`, mode 0600, out of every export and backup; written by
`connectOnePassword` in `host/site-sign-in/one-password-vault.ts` and deleted on Disconnect): `{token, vaultId,
vaultName}`, the connected read-only 1Password service account scoped to one vault.

## The agent service's store (not in memory/)

`LIFE_STATE_DIR/agent-service/agent-service.sqlite` (WAL; backed up whole with Life's state) is the agent service's one state, written only by the
agent service (`apps/server/src/agent-service/`: its helper, and `life agent-service report-line`, through `agent-service/store/agent-service-writes.ts`; its schema in `agent-service-reads/agent-service-schema.ts`), read only
through `agent-service-reads/agent-service-read.ts` (read-only): table `agent` (a registered agent: `agt_…`, its
brief, runtime, folder (named at its start, else its own `agent-service/agents/<agt_…>` under Life's state; an agent of a one-off project, retired in #2443, keeps its work folder, `projects/<id>/` under Life's state), `model` and `options` (T3's option ids and values as a JSON array, store step 17 `selections-from-runtimes`; null: the agent service's default for its
runtime), current session and link, `status` `active`, `stopped`, `handed_over` (a stopped agent whose project or matter an agent was started on after: `ended_at` set, `outcome` "replaced by <id>"), or `ended`; `stopped_at` (when he stopped it; null unless stopped), `name` (his name for it; null until set), `role` (`main`, or the reserved `reminders`: code's list, `AgentRole`, the store checks none; one active or stopped at most; null for every other agent, a worker), its end (`ended_at`, `outcome`: its last assignment's)), `assignment` (one subject given to an agent, `asg_…`:
`agent_id`, `opened_at`, `opened_by` (`owner` or `agent_service`, the hand-out), `said` (his words, when he gave it), its agent
wait (`wait_events`, `wait_until`, `wait_reason`, `wait_is_default`; the store refuses an open assignment with no
`wait_until`), `closed_at`, `outcome`, `why_not_started`,
`matter_id` (its matter, by Start or the hand-out: its whole subject; null for an intention's and an agent's own), `reminder_id` (store step `assignment-reminder`: the judged reminder it waits for, one assignment over its life, closed and opened again, of the `reminders` agent; null for every other);
its requests are `request_owner`'s), `session` (every session it had, with its link, `context_at_first_call`, the context its first turn's usage reported, and `rules_digest`, the SHA-256 of the brief the main session opened on, a record no decision reads; append-only, with `ended_at` / `why_ended` updated when a session ends or a parked session (`why_ended = 'runtime'` from his move's switch, `'fallback'` from the trip home) is reopened on a runtime switch within a day of its end or a rollback; `'resume failed'` when a reopened one never began a turn; `'reads'` from its start on a read-only turn's session, which nothing resumes; `'shared instructions'` on every session open or parked when store step 15 ran, begun when agents' instructions sat in a shared home, which nothing resumes), `event` (an assignment's
queued events, one row per assignment and event id, an event id queued once per agent (`queue`), `name` `message.received`, `requestForOwner.answered`, `requestForOwner.lapsed`, `requestForOwner.withdrawn`, `draft.contested` (`{id, asker, channel, chat, held, until}`, event id `<card>.draft.contested`) and `draft.kept` (`{id, held}`), `ask.told` (his words through Ask Life the main session told one agent, its ask's id as `event_id`, `{ask, at, by}` as payload (`by`: `{to, why: "told"}`), facts only: the ask's receipt) `work.reported` (a worker's result for the assignment it reports to, event id `result:<entry>:<from>`, `{at, entry, from}`, facts only) or `matter.related` (the wide net: a message's id, or a recording's `<unit id>@<its last line's instant>`), its facts as `payload`, `consumed_at`, `dropped_at`; how many turns it was handed, while queued, is its rows in `turn_input`), `turn` (each agent turn, on one assignment; and each spend-only turn (cause `compaction`, no `begun_at`, no outcome: Life's compactions of the main session recorded until 17 Dec 2026): its
cause, `matter_id` (its assignment’s matter at turn start, null for unbound or pre-version-5 turns), its end, its outcome (`cut` when the agent service helper was stopped under it, closed at its next start, its wake owed again), its tokens (`tokens_in` its fresh input alone, its cache reads in `tokens_cached`; store step 14 `t3-cache-counted-once` took them out of the T3 Codex turns written before that held, the owner's yes of 18 Dec 2026), `context_used`: the context at its last usage update, `model`: what it ran on as `<runtime>:<model>`, `default` for the runtime's own, snapshotted at its start; null on older turns; `cost_usd`: the dollars its provider billed for its models (a metered provider, summed over its runs), null on a plan's runtime or a run without its cost), `delegated_usd`: the dollars of the T3 tasks its run delegated, each at its own provider's and model's prices, null when none (store step `turn-delegated-usd`), `anchor` (an intention's assignment's `ins_…`, nothing else; none for a matter's, bound by `matter_id` alone, nor an agent's own), `request_owner` (which assignment asked each request, `request_id`, `assignment_id`: written in one transaction with the card's line, `assignmentOfOwnerRequest`; with no row, the assignment the line names; a card asked before either is its asker's one assignment then), `spending_stop_request` (binds a spending-stop approval card `request_id` to its `assignment_id`, `turn_id`, and `approve_option` so `spentOf` resumes only on his visible approval of that option for that assignment on that turn’s matter), `turn_input` (the turn-input ledger, what each turn was handed, one row a thing: `turn_id`, `source` (`event`: a queued event handed in the turn's claim, or steered in, `ref` its `event_id@received_at`; a turn that never began counts none: its event rows go when it ends; `step`: a matter step its record or packet showed, `ref` the step), `handed_at`, `applied_at` (when the turn took it in: an event at once, his words steered in when the agent tool server's refusal makes the worker read them, `applyRefusal`; a step when the turn ends unfailed, deleted when it fails or is cut); settlement consumes or drops only its applied events, never his words applied in the step it ended on; an event's rows are its hand count while it is queued, deleted once it is settled (its state is on its `event` row); a step's are what its assignment was shown; a re-point or a move forgets the steps), `main_question` (the main session's question to an assignment while answerable: its words, the thread entry it was asked from, when its agent read it; the main session's wait for its reply is the helper's memory only, so a reply after a restart follows his ask as a late one), `turn_plan` (a worker turn's task list as its run last wrote it, one row a turn: `done`, `total`, `running` (the active step or, before the first plan, the worker’s opening subject with zero tasks), `at`; written only by the T3 runtime's listener, `recordTurnPlan`; store step `turn-plan`), `quiet_line` (an assignment's quiet line, one row each: `doing`, `eta` (ISO, null when not said), `at`, `rev` (a fresh id per write, what a deletion names: `quiet:<assignment>@<rev>`); written only by the agent tool server's `set_assignment_wake_conditions` and `replace_matter_work_notes` when given `doing`, `writeQuietLine`), `agent_change` (each of his asks
of the agent service it applied: the agent it touched or why not, once), `report_line` (one per source per day, `posted_at`) and
`cursor` (where the message, answer and ask reads stopped; `spoken-asks`: JSON `{line, waiting}`, the ledger lines read and the spoken asks still waiting for a place; `spoken-ask-unsent-pushes`: JSON `[{entryId, kind, at, attempts, nextAt}]`, the answered or failed pushes not accepted yet, retried for a day; `thread-owed-removals`: JSON `[{pushId, at, attempts, nextAt}]`, the notifications of what he deleted still to be taken off his phones, retried for a day; `work:<entry>:<ask>`: JSON `HandedRecord`, a handed ask's result and its delivery, with the `card` its ended work left to tell him instead (`isFailure`: it ended without a result) and, while the work is still open, when he was last told it keeps failing (`failureToldAt`, optional); `question_written_at:<key>`: when he wrote the answer to a question, so a delayed Stop from another phone cannot end a newer tap; `ask_key_spent:<key>`: when he stopped an ask Life did not have yet, an instant, kept forever, so that ask never runs whenever it comes; for a question's key, which his next tap uses again, only words written up to then; `card-results`: a JSON list of the ended assignments whose card is still to tell him; `cannot_run:<agent>`: JSON `CannotRun`, why an agent can't run and when he was told, from its first refused start or failed turn until a turn of it runs to its end (`agent-service-reads/cannot-run.ts`); `awaited_results:<assignment>`: JSON `{at, results, subject}`, the assignments whose results it waits for; `owner-day`: JSON `{began, seen}`, when his day began and his newest opening or ask counted, `agent-service-reads/owner-day.ts`; `thread_from_notification:<entry>`: `1`, his ask was a tap in a notification, so its ending owes his phone a push), `move` (his
move, decision 78, keyed by his ask: the agent it moves from or switches, the matter's `assignment_id` (none: a runtime
switch), `to_agent` and `to_runtime`, a switch's `from_*` (runtime, model, effort, session, link) for its rollback,
`asked_at`, `moved_at`, `failed_at` and `failed` (a `MoveFailure` code); its phase is worked out from it and its turns),
`turn.move` (the move a turn after the commit belongs to, until one begins), `runtime_block` (why each runtime
could not run at the agent service's last look, `why` null when it could). Every `runtime` column holds a T3 instance id (`claudeAgent`, `codex`, `pi` or any other T3 offers; store step `selections-from-runtimes` mapped the old runtime names and sent pi's fallback agents home), never a provider name of Life's. `role_runtime_seen`: per standing role, the selection its setting named at the agent service's last look (`selectionKeyOf`, or `none`; `followRuntimeSettings`), so only a change of it switches the agent. `native_session` was dropped (store step `drop-native-session`): the send guard's hook names an act by T3's thread, the turn's own session, so the action log finds its turn by `turn.session` (`actTurnsOf`).

`reminder` (store step `reminder`): what he asked to be reminded of, one row each. `id` (`rem_…`), `said` (his words), `title`, `line`
(one useful fact, or null), `schedule` (JSON, `ReminderSchedule`: `at`, a wall time or an instant, with `every`, `days`, `monthDays`, `times`, `between`,
`until`, `look` (`good_moment`: from each time on, a turn picks the moment; `already_done`: rung by code, looked at just ahead to skip a ring already done); or, for an event, `on` (agent-wait filters) with `words`, how his phone says it, and `everyTime` (true: told at each one until he stops it; absent: once)), `zone` (null: where he is), `again_minutes` (unanswered, it rings again after so many), `stale_minutes` (unanswered so
long, it no longer matters), `state` `open`, `done` or `stopped`, `revision` (up on each change of his), `last` (the newest time
considered, with its zone), `again_at` (when it rings before its next time), `entry_id` (its ring on the thread), `asked_entry` (the ask that
set it), `ring` (how many times it rang), `since_ring` (the first ring for the time it is on), `due_at` (that time), `answered`
`done`, `later` or `moved` (its time changed under the ring), `answered_at` (his Undo names it), `before` (JSON: the row as it stood before his newest
change or answer, for his Undo; null once it rings, is undone or is deleted; store step `reminder-undo`), `created_at`, `ended_at`, `deleted_at` (blanked by his deletion).
`alarm` (1: it rings as an alarm on his iPhone; null: a notification; store step `reminder-alarm`).
A ring is a `thread_entry` of kind `reminder`; one let go `quiet` has its entry too, answered `done` and never pushed (none when it is for every time: only that event is skipped). Its `refs` are the reminder, then the records its line links. What Life can't check now is one plain entry
naming the reminder, `ask_key` `reminder-unchecked:<id>:<revision>:<ring>`.
The store's `cursor` keeps ids alone beside them: `reminder-held:<id>` (the events a `wait` with `until` left unjudged),
`reminder-told:<id>` (those it was told or skipped on, never judged again; there once it has waited for an event),
`reminder-looked:<id>` (the instant of the ring last looked at ahead, so it isn't looked at twice),
`reminder-skip:<entry>` (on a ring Life skipped as already done: the instant it was for, `undone` once his Undo or answer
stands over it; why is the entry's own last line) and
`discreet-ring:<entry>` (a ring whose notification shows his title and line alone). Deleting a reminder blanks its
`schedule`, its assignment's `wait_events` and its `reminder-unchecked` entries with it, and drops those of its events and looks.
A judged reminder's news counts from its assignment's `opened_at`, which moves only when he asks again after it rang or
was done; after its title or `when` changes, or a closed wait reopens, all received since and not told or skipped is
judged again. News that arrives while it is stopped isn't recovered; nor is unread news of an every-time one that has
rung, moved to a time or a good moment and back.

What Life tells him now is a `thread_entry` of kind `told_now` (`words` null); its `ask_key` is `told:<ref>:<digest>+…`, the
records it names at the deadline and steps they then had, so none is told twice until those change.

State for the phones that ring by themselves (`reminder-ringing.ts`), no words in it. `LIFE_STATE_DIR/reminder-phones.json`,
by the phone's OAuth client, rebuilt at its next contact
(`isAlarmRefused`: whether he refused Life's alarms; a held ring with `alarm` is one) and dropped on his revoke of that client or when the same push token comes under another: `isAllowed`, `seenAt`, `token` (its push token) and
`held`, the rings it set: `id`, `revision`, `at`, `repeat` (every time from then on), `wall` (set by his wall clock).
`LIFE_STATE_DIR/reminder-rung.json`: by ring entry, the push tokens of the phones that held it, so its push skips them.

## Screen words (`archive/screen.sqlite`, table `screen_words`)

What the front window of his computer said (his yes of 23 Dec 2026), beside Screen Time's `events` and never made into a unit. Append-only.

| Field | Values | Meaning |
|---|---|---|
| `id` | integer | The row; its ref is `screen-words:<id>` |
| `at` | ISO instant, UTC | When it was seen |
| `app`, `appName` | text | The app's bundle id (on Windows its program, `chrome.exe`), and its name |
| `title` | text, one line | The window's title, empty when it has none |
| `words` | text | The lines this look added, top to bottom; empty when only the title was new |

The table is added when the setting is first on (`withScreenWordsArchive`), after a copy of the store beside it (`screen-before-words-<when>.sqlite`).
