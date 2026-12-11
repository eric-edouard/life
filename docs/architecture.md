# Architecture

Explanation: how Life is built and why.

Life is a memory of one person's life, built from their own sources and kept on their own Mac. This page explains its
shape and the reasons for it. Record formats are in `docs/SCHEMA.md`, sources in `docs/sources.md`, the agent and the
connector in `docs/tasks.md`, how it runs in `docs/operations.md`.

## Voice and Life

Voice is Life's voice layer: the pendant, through the phone, feeds the voice server, and Life builds voice units from
what it heard. The voice server runs as its own process on the Mac, because it holds the only copy of the pendant's
audio and must outlive a Life restart. It captures: audio, transcripts, speakers, conversations, places. It never acts;
memory, across voice and every other source, is Life's.

- Life reads the voice server through its REST API with its own scoped token (`lifeToken` / `LIFE_TOKEN_HASH`, `apps/server/src/sources/voice-server/`): the change feed
  into a small store of who spoke when, never the words (except an ask's), and a turn's words, search and places on
  demand.
- The local voice projection has a schema version. A changed shape clears the projection and its cursor, then
  refolds the feed from zero, preserving hearing marks. Memory reads fail until the watcher catches up, so a night
  cannot publish partial voice evidence; the voice archive and stored memory stay as they are.
- Life builds its voice units from the voice server's conversations and their turns, by code; the voice server's summaries are never
  read. The chapter units already stored stay as they are: facts, his ratings and corrections cite them.
- Life writes to the voice server through one logged door, `writeVoiceServer`, refused in a measured copy, and only to the
  routes of its closed list `VOICE_SERVER_WRITES`: `forward`, the owner's explicit corrections (speaker, title, rename, merge);
  his answer to a voice card (`answerNamingQueue`); `notifyPhone`, a push with no words of his; owner-language transcription reconciliation; and his settings kept there
  (`changeSetting`'s `PUT /switches` and `PUT /vocabulary`, `host/settings/settings-gate.ts`).
  Reads go through `call`: GET, or a body only to `/search` and `/voice-notes/transcript`.
- Memory does not move into the voice server: memory about one person comes from voice, chats and mail together, and chats must
  not leave the Mac, nor their text go to a third party for embeddings. Life embeds its own texts with the embedder
  the voice server's `embedder` job runs, on loopback (`memory/search/vectors.ts`): the one call to the voice server's side
  outside its REST contract.

## The pipeline

```mermaid
flowchart LR
  subgraph Mac["The Mac"]
    direction LR
    S["Sources<br/>voice · chats · mail · notes · git"] --> U["Units<br/>a conversation-day, a chat-day, a thread-day"]
    U --> M["Episodes<br/>one read per day,<br/>a verdict per unit"]
    M --> O["Observations<br/>quote-checked facts"]
    O --> P["Pages<br/>people · areas · the owner"]
    O --> I[("Search index")]
    A[("Archive<br/>deleted messages,<br/>note versions")] --> S
    P --> C{{"Connector<br/>/mcp"}}
    I --> C
  end
  C <--> AI["Claude · ChatGPT"]
  AG["The agent"] -- "pulls its asks" --> C
```

- **Sources** (`apps/server/src/sources/`; each reader exports its descriptor, and `apps/server/src/memory/units/sources.ts` lists them in cut order) return records (`SourceEvent`) with stable ids, so reading
  twice never duplicates anything. Raw data stays in its own app.
- **Units** (`apps/server/src/memory/units/units.ts` only, read through `gather`): a conversation-day, a chat-day, a mail thread-day, a
  note-day, a repo-day. Code drops obvious noise (one-time codes, newsletters, Life's own output, mail from no one he
  knows) before any model sees it.
- **Episodes** (`episodes.ts`): one deep model call per day reads the day from every channel in time order, with where
  his phone stayed: the units not judged yet in full, the rest as stubs, and the day's episodes as they stand. It writes
  a verdict per new unit (type, importance, area) and the episodes new, changed or gone: only what happened, each with
  `what` came of it and the episode holding it (`within`). The same call says who the day's unknown people are
  (`memory/people-inferred.jsonl`, used at once, corrected later); before it, the night names the senders his
  Contacts know (`memory/people-contacts.jsonl`, by code, read above any guess: `contact-people.ts`). A conversation-day's text is its words, fetched
  only for the units sent in full (`voiceText`). Nothing is cut (his request of 9 Nov 2026): a day too long for one
  call (`callCharsOf`, the provider's context) is read in parts, in time order, through the same re-read; a mail is
  its own words, the history it quotes left out (`ownWordsOf`). Apple Health and Photos units can make episodes: each workout
  and night has its own bounds, a photo-day its lines of photos at a place (with a local model's description of each photo, `models/describer.ts`; each photo is also a search passage). They remain activity (`isActivity`): never extracted, importance at most 1.
  Like other episodes, they become Past calendar events and memory claims; episodes are never asked as decisions (nothing is drawn any more).
- **Observations** (`extract.ts`): extraction reads an episode's units not read yet together, the ones read already shown as earlier facts, and a chat or
  mail thread that only grew is read again as text with only the facts of its new lines kept: each unit once, each line
  once. Earlier facts are a reading to correct, never evidence. Every quote is checked against its source (`quote-check.ts`). Extraction is the only step
  that retires an observation, besides the owner's word that one is outdated (a fact-check answer or an `outdated`
  correction).
- **Pages** (`page-format.ts` pure, `pages.ts` orchestration): the people and area pages, every line cited, no churn, 800
  words at most (the owner's own page 2,000).
- **Situations** (`situation-parts.ts`, the one place for their rules): the page he sees when opening someone, a project
  or a matter, written by the night's model as Markdown parts to him ("you"), the shape its own (a sentence, a list, a
  dated list), each part citing what it rests on; asks, the next step, a status, reach and details are code's, drawn live
  beside it, so the reading never goes wrong when a matter moves. Checked when written (`situationPartsOf`: every cite and
  `life:` link among what the call was shown, every quote found word for word, no heading, fenced block, image or web
  address; a reply with none kept fails and the last reading stays), read through `situationPartsNow` (the prompt's
  variant in force, hidden until redone after a deletion it was shown). A tap reads the stored file; it never runs a
  model (docs/plans/2026-11-26-generated-overviews.md).
  - **A person's** (`situations.ts`, `memory-situation.v5`): him, everyone with a page and each organization of his
    directory, one call for each with an episode, reading the page, the story and the persona (while the `histories` and
    `personas` add-ons are on; the story, another summary, outside the digest) and the 30 days' episodes ending at their
    newest, so someone not seen for months keeps a page that says when they last met. Its practical text is for anyone;
    how they get along and his own mood, love life and health are its `relationships` and `aboutMe` parts. Rebuilt whole
    when its inputs change (episodes, page digest, persona text while on, the prompt's variant name), never from its own
    last version. A reader shows a part only while its episodes are live; a search also shows, from the situations it
    doesn't show whole, the parts citing an episode it found.
  - **A project's** (`project-situations.ts`, `memory-project-situation.v2`): for a project underway that shows a running matter today (the clock's eligibility), one call per project from its directory entry and the open matters under it, dormant ones too (goal, next step as it reads now, newest 30 open steps and 12 steps, so a large matter still fits), each part citing steps. Rebuilt whole when the evidence's digest changes, never on the clock: the digest holds refs, never a name or a status. At most 30,000 characters a project, and no call when the digest is unchanged. Shown at the head of `read_matters` of that project and in the packet of an agent whose matter or project it is, as data. An area gets none.
  - **A matter's** (`matter-situations.ts`, `memory-matter-situation.v2`): for a matter of two steps or more, one call from `matterShownOf` (goal, newest 12 steps, open steps, later records); the digest holds ids and words only. At most 120,000 characters of matters a night, the newest first, about $0.0006 a matter: nothing grows with the years. Shown in `read_matter`'s `situation`.
- **Communication styles** (`memory/communication-styles/communication-styles.ts`, `memory/communication-styles/`, core, no add-on; shown in the person read's `now`; his request of 16 Nov 2026: drafts in his voice for everyone with a page): one call per person with a page reads their newest 120 1:1 chat messages and 30 mails, both ways (the night's `readWithPeople`; Life's own output and the agent's reports left out, so drafts never learn from drafts), and writes how he writes to them and how they write to him, each point quoted from that writer's own chat messages and checked. Rebuilt whole per person at most weekly, when those messages changed; at most 200 calls a night, the newest first. Describes the writing, never the person. Every draft carries one (D39): a group, or a 1:1 with no paged person, takes a chat style, and a mail address with no page a mail style; a read (`memory/communication-styles/communication-style-read.ts`: `read_chats`, the person read, `request_decision`'s refusal) never writes a style but leaves a style want, which `host/watcher/style-refresh.ts`, the one maker, makes under the lock within a minute, and which it also refreshes on events (his sends in a chat, 30 new messages), at most once a day per target. Agents read a chat's style through `read_chats`; the desk packet carries only the event's facts, never a style read or want write.
- **Personas** (`personal/personas.ts`): a gist first (his request of 9 Nov 2026), then what each person with a page is like, what they want and can give (and what goes each
  way between them and him), what keeps happening between them (both sides, his part named), for an agent who reads them before he meets, calls or
  writes to them (how each writes is the communication style's, above); his own across everyone, with his own writing (his notes, his imported assistant
  chats; his request of 9 Nov 2026). One call per person reads what passed between them over
  3 years (his request of 8 Nov 2026: every raw source Life holds): their 1:1 messages both ways and the group
  chat-days they wrote in, his and their lines only (the night's read of chats and mail, `readWithPeople`, shared with
  closeness, which leaves groups out: a group is no measure of closeness, but it shows how someone is) and his
  recorded conversations where they spoke (the stored voice units, their words read only when the persona is due),
  every message whole: all of it when it fits one call (`callCharsOf`, his request of 9 Nov 2026: nothing cut), else
  sampled (the newest, then each month's most eventful days, year by year); a
  chapter from before conversation-days goes in by its words while the voice server holds its turns, else as its summary,
  context only. With their page and what code counts over
  the 1:1 messages (the exchange counts, below: who writes, deletes, opens, how fast each answers). Deleted messages are read like
  the rest, marked; a call is its call line. Each quote is found in a chat message or a recorded turn shown (a writing
  line's only in that writer's 1:1 chats) and kept with its time, so how well a line is backed (`backingOf`: solid on 3
  days or more, thin, old) is counted when read, never stored. Rebuilt whole at most weekly, when what was said
  changed. Psychology lives here only, in accepted terms (Big Five, values, attachment, Gottman's
  moves, social exchange) with the behaviour that shows it; pages stay facts.
- **The index** (`LIFE_STATE_DIR/memory/index.sqlite`, `user_version = 4`): one rebuildable, cursor-maintained SQLite store for both raw JSONL mirrors (`episode_lines`, `observation_lines`, `extracted_lines`, `supersession_lines`, `unit_lines`, `unit_quotes`, `ledger_lines`, `decision_lines` / `decision_cards` / `decision_refs`, plus the projection engine's `projection_cursors` and `projection_stamps`) and the projected search tables (`observations`, `search`, `observation_subjects`, `units`, `unit_search`, `unit_topics`, `unit_people`, `search_hashes`, `searched_texts`, `episode_days`, `episode_people`). Maintained by one incremental path (`reindex`, `memory/search/index-writer.ts`), with deletions and corrections applied at read time by required-bound readers (`memory/index/memory-reads.ts`, `memory/ledger/ledger-store.ts`, `memory/decisions/decision-store.ts`); read by the CLI, watcher, pipeline, and connector.
- **Histories** (`personal/histories.ts`, `memory/histories/`, off until the `histories` add-on; shown in the person read: the story in its `story` part, the months in its `year` and `month` parts): each closed month between him and someone with a page, summarised once from their one-to-one exchanges (the stream the exchange counts count) and the summaries of the conversations recorded in person where their voice is named (`heardPersonOf`), in time order (a call of 30,000 characters at most, a large month in parts; a month with no conversation in person is shown exactly as before they were read, so its reading stands), every quote found in a message shown and kept apart from the summary; then the story of the years through the last closed one. What is pending is derived each night from the stored hashes, the newest months first, 200 calls a night at most; the present month stays the situation's. The histories' work is read before the night writes its conversation summaries, so a month that just closed is read once more the next night when its last conversations are summarised that night. Later inputs (episodes with them, photo-days, the focused reads) join as new keys of the same call.
- **Attention & matters** (`memory/matters/matter-arrival.ts`, `memory/matters/matter-filter.ts`, `memory/matters/matter-observer.ts`, `memory/matters/matter-sweep.ts`, `memory/matters/matter-store.ts`, `memory/matter-log.jsonl`): replaced the legacy 5-step pipeline (`arrival-reader.ts`, `matters.ts` writer, `links.ts`, `matter-directions.ts`, `step-readings.ts`) in Phase 5. In real time, the watcher runs Stage 1 (`matter-filter.ts`) -> Stage 2 (`matter-observer.ts`) on incoming chat, mail, and closed voice conversations to create, update, or resolve matters in the matter log (`memory/matter-log.jsonl`). At night, right after extract and before anything reads the matters, held arrivals are screened and `sweepMatters` re-checks due matters, memory's lock let go meanwhile while the night keeps its own (`unlockedFor`, `nightLocked`, `memory-lock.ts`). His `suppress` closes at once every open matter it covers (`applyRuleToOpenMatters`, `memory/ledger/rule-matches.ts`, one call over the open matters of its scope; each closure cites the rule, so his Undo holds against it). An uncertain closure (`state: "ending_unconfirmed"`) is held and watched like an open matter, swept after the open ones; it surfaces as an `"ending"` decision (`decisionsNow`) only once a later look asks his word (`endingAskedAt`); confirming marks `done`, rejecting calls `reopenMatter` (the `reopen` control). Since #2443 the matter log (narrow `MatterEvent`s) is matters' one live store: every writer appends to it (`appendMatterEvent`; `appendMatter`/`appendMatters` write a version as its events) and every reader folds it (`readMattersNow`; open matters through `matter-index.ts`). `memory/matter-versions.jsonl` has no reader or writer. Deletion previews read matter state from the SQLite index and match individual log events, including their quoted words and channel-qualified evidence.
- **Exchange reads** (`memory/people/exchange-reads.ts`, `memory/read-replies/<YYYY-MM>.jsonl`): the mentions read of an exchange, for each exchange of his two-way one-to-one chats finished in the night's days, in calls of 30,000 characters at most, one chat at a time. Each reply is one appended line, stored as given with what made it, the wording's digest and the keys of the messages it read; a new wording adds lines and rewrites none. What is pending is derived each night from the stored lines: an exchange is read by a read when a line of its current prompt lists it with exactly its messages today, so a grown exchange is asked once more and an unfinished one never. An exchange copied in late with old times is never asked.
- **Conversation summaries** (`memory/people/conversation-summaries.ts`, `memory/people/spoken-conversations.ts`, the same `read-replies/` store): a spoken conversation (his recorded speech cut at 5 minutes of quiet, finished) of at least 15,000 shown characters with another voice gets one summary per part (150,000 characters at most, cut at the longest silence), asked from every line with the words fetched from the voice server, a size of 200 words per 15,000 characters (300 at least). Pending and current are derived from the stored lines and the keys of the turns in the voice server's store, so a voice renamed asks again and hides the old line. The night examines conversations with a turn first seen in the last 7 days and those of a line that lost a key; 40 calls a night, newest first, all passes together. Shown by `fetch person:me/conversation/<first turn ref>`, `read_day` and `search` (indexed in `searched_texts`).
- **Voice naming** (`memory/people/voice-naming.ts`, `memory/people/naming-context.ts`, `memory/people/naming-evidence.ts`, `memory/people/naming-day.ts`, `sources/voice-server/voice-server-speakers.ts`, the same `read-replies/` store, off until his `voiceNaming` setting; stored, shown only in `fetch` as "probably X" behind his `voiceGuessesShown` setting, `memory/people/voice-guesses.ts`): one call per part of the conversations the summaries examine that has a voice nobody named. Parts longer than 200 lines are excerpted around unnamed voices (`excerptPartOf`, preserving original `[n]` indices), and parts whose unnamed voices all belong to recurring queue groups already at `sure` consensus (`voiceGroupConsensusOf`) are skipped. Code supplies overlapping phone calls, a brief for each possible speaker (at most 12), bounded recording place (`visits` / `stayOf`), and bounded active media apps (`readScreen` / `mediaAppsDuringOf`). Non-person voices are classified explicitly as `media`, `stranger`, or `unknown` (`NON_PERSON` in `voice-guesses.ts`). A voice that the voice server recognised by sound whose person could not be there is shown as an unnamed `V`. "Heard in person" for this is stricter than for closeness: only a voice his own answer named, outside a phone call he had with that person, counts (`readHeardInPerson`; closeness counts every turn, `heardTurnsOf`). The voice server says who answered or recognised each voice and whom it sounds like through `GET /speakers/voices` (an older voice server without it fails the step with "needs a newer voice server", logged, and the night goes on). The reply is checked against what was shown before it is stored (`checkedVoices` in `naming-evidence.ts`); a guess never acts, never reaches the voice server, never makes or folds a person and changes no line extraction or the episodes read. Pending is `replyOf` over the part's keys, decided before any read of the voice server (a night with nothing new makes no call to it; a part with a voice that the voice server named by sound is read again until the night stops examining it), so a renamed voice asks again. 40 calls a night, queued naming-card parts first then newest first. By day the watcher asks the same work for a conversation of yesterday or today holding a queued voice group that said 150 words (no naming line holding its voices yet) or that the voice server closed (`memory/intake/voice-naming-on-arrival.ts`, on the arrival reader's one voice read), at most 50 calls a day; nothing is asked before a meeting.
- **Coverage** (`memory/units/coverage.ts`): whether a source that captures on its own was captured on a day, worked out when read from the units held, each source's first day, the day's units file, the record of what each publication read (`memory/publications.jsonl`, in his data because every worktree shares the units it describes) and, for the pendant, the recorded days (`LIFE_STATE_DIR/memory/recorded-days.json`, `memory/units/recorded-days.ts`: the local days the voice server says it recorded on, asked whole each night so no read waits on the voice server). Three states, never "quiet" by default: captured, not seen, unknown. `read_day` shows a day's; the person read says, by month, the days a source of theirs was not seen or unknown; the counts and the histories will count only captured days. Not yet known: an archive stopped under a running night, a bridge logged out.
- **The mentions** (`LIFE_STATE_DIR/memory/mentions/<month>.json`, `memory/people/mentions.ts`): the people talked about that the stored replies of the mentions read hold, checked against the sources and kept a file a month (by day inside) with the words as written, never a person, so a reader of one day parses one month. The night rewrites the files whole from the replies stored so far, and writes nothing when a source failed. Who is meant is `placementOf` (`memory/people/who.ts`), worked out when read: by name, or by his relation word (`my father`) when exactly one of his ties (`memory/identity/ties.ts`, from his directory's relation text) is that relation.
- **The exchange counts** (`LIFE_STATE_DIR/memory/exchange-counts.json`, `memory/people/exchange-counts.ts`): what code counts between him and each person over their one-to-one chats and mail threads, one row per exchange (who opened, messages and deletions each way, minutes to each answer, its days). The sources are the truth: the night reads every year once and rewrites the file whole, and writes nothing when a source failed. The person read folds the rows by year; the persona folds the same rows over the messages it is shown. What code counts from the sources is derived state like this, never a file in `memory/` (decided 11 Nov 2026: it costs a minute and a half a night, and no invariant, migration or commit).
- **The passages** (`LIFE_STATE_DIR/memory/passages.sqlite`): rebuildable source-backed search text, separate from the index. The first message's unit owns a passage, identified by source and first-message id. Reconciliation follows complete grouping runs across midnight and month boundaries; search and embeddings use these same rows, including imported assistant messages excluded from model reading. Ordinary reindex reads metadata only.
- **The vectors** (`LIFE_STATE_DIR/memory/vectors.sqlite`): normalized float32 vectors addressed by text hash, in partitions of at most 4,096 rows. Exact scans retain bounded best candidates per partition; an index rebuild never re-embeds. Each watcher embedding pass selects at most 256 missing hashes in SQLite, newest first, before loading their texts; arrivals precede historical backlog. Pruning compares stored hashes in SQLite, without loading the corpus. Episode search text lives in the rebuildable index.

Stages keep their outputs with prompt-version and input stamps, so a night re-reads only changed work. `askOnce` does not cache or deduplicate model requests; retries and forced reads remain individual logged calls.

**Prompt parts.** A paragraph of a prompt that judges a person, a relationship or his own life sits between `<!-- part:<add-on> -->` and `<!-- /part -->` (inline, no nesting; `models/prompt-parts.ts`; the prompts that hold one: `partsIn` of each file). A call is shown the file with the parts of add-ons that are off cut out and the markers of the rest removed, after the owner rule, with `{{owner}}` and `{{language}}` filled; a prompt's name, not its text, keys its outputs. An output is stamped `<prompt>-without-<off parts, sorted>` when a part was off, and `isPromptVersion` counts any variant as the same version, so switching an add-on re-runs nothing. Two call parts no add-on switches: a call turns one on (`callParts`, `step.ask`), stamped `-with-<its on call parts, sorted>`, and absent it the part is cut out. `mayKeep` is on when his words on what Life may keep (`truth/me.md`) are given in the call's context; `inPerson` when a history month's call shows a conversation in person. The close flag of the context is sent only with `relationships` on (`refContext`), and a page's frozen sections (Between us, Views, Health, while their add-on is off) are neither offered to the model nor aged: their lines stay, hidden by the readers. A desk brief is a prompt file too, read by `briefText`: its parts are picked by its caller, not by add-ons (`.claude/rules/models-and-prompts.md`).

**Off hides, never deletes.** The steps that compute (extraction, pages, attention, appointments) never see an add-on's being off: they read every observation as it stands, so no stored result or input digest changes with a toggle. Readers hide. A page read drops the frozen sections (`shownBody`, from `layoutOf`); `settle` and `assemble` carry a frozen section's lines through every page build untouched, so the page file keeps them and turning the add-on on shows them again. An observation cited only by lines of a frozen section (`frozenOnlyOf`, read with the status inputs by `readReaderStatusInputs`, only while an add-on is off) is hidden by the readers: the index (at its next build), so search and `fetch`; `read_observation` and `read_memory_changes` (which also leave out the frozen sections' lines in page diffs and cites); the fact checks; and the night's email, for observations already on a page (tonight's new ones are counted before the pages are written, so a new one is not yet known to be frozen). An observation no page line cites is not hidden. The Past calendar's event notes read the index, so they follow the hiding; appointments, the auto-add of a to-do, matters and open items are steps that compute or act and deliberately stay unhidden (the practical Life is the core). The readers that hide ask `forReaders` (`memory/pages/status-inputs.ts`) for the frozen set; `observationsNow`, which the computing steps use, never reads a page file for it.

### Why one compressed layer

Raw search scales; reading does not. A day of speech is on the order of 100k tokens, so the largest context holds about
a week. Hence one compressed layer, the pages, each line cited. Not justified so far: an atomic-fact database, graph
databases, contradiction resolvers, deep summary hierarchies. One summary is justified (his decision of 5 Nov 2026):
the situation, where things stand now, since broad questions ("am I still with her?") found only scattered facts. This limits memory structures, not initiative: raising things
unasked is the agent's job.

Time is modeled without a new store: said (`at`), valid (`validFrom`/`validTo`), event (`when`), recorded
(`madeBy.run`), retired (`supersessions.jsonl`), and every page version is in the data repo's git.

### The owner's own page

`memory/pages/people/me.md` (`OWNER` in `memory/identity/read-truth.ts`) is built from the observations like every page, with its own
sections (`layoutOf`, `page-format.ts`), so changing its shape costs a rebuild of one page. `person me` adds the owner's goals,
read from `truth/me.md`.

## Relationships and closeness

A question like "what is my arc with this friend?" needs more than recent logistics. The design:

- **Who gets a page is a closeness level** (`apps/server/src/memory/people/closeness.ts`), judged by a model on numbers code counts from
  raw signals only (two-way 1:1 message days, voice presence, recency), never from model output, so there is no
  feedback loop. Personal and work closeness are separate scores. Service accounts are not people. Close family keeps a
  floor. The owner can override any level in a sentence; there is no list for the owner to keep.
- **A section that does not age:** close people's pages have "Between us" (role, agreements, boundaries, dynamics,
  turning points), each line cited and attributed; a line with no new evidence in 12 months moves to History.
  Close means close personally now or once, so a dip never empties the section.
- **Old facts can be corrected:** extraction also shows an episode the facts of the last year about the close people
  (`priorFor`), so a newer fact can retire an older one.
- **Arcs are assembled when asked** (the relationship section, History, paged evidence, episodes, a month timeline),
  never stored as a summary; the present is (the situation), and what keeps repeating is (the persona).
- **Names:** misheard and other spellings resolve to the person, and the Mac's Contacts name handles Life can't place.
- **Details** are only what is already a field (his directory, then his Contacts: `detailsOf`, the one place for them and
  for a birthday). Everything else known about someone is a line of their page: models read prose, and a field earns
  its place only when code computes with it (a birthday, a handle). A model step that tagged facts as details (6–8 Nov
  2026) only copied page lines, and went.
- **What a model call is shown:** its context (the same for every call of a run, so it is cached) holds the people close
  to him now, personally or at work, and the projects underway (`refContext`, `contextPeopleBy`). Everyone else on the
  directory comes in a call's input as `involved` when the call involves them: its units' people, the names their words use
  (`namedIn`), earlier facts' or episodes' refs (`involvedOf`). So a call stays small as the directory grows by hundreds a
  year, and nothing is forgotten: replies are checked and names resolved against the whole directory.
- **Historical collection:** `bun life memory historical-units` collects bounded owner-local months without models, voice writes or file descriptions, ending before the nightly window. Historical zones use the offsets of photos that place him and of sent mail; gap rules are in [operations](operations.md#historical-collection). Imports and model backfills run on `backfillEngine`, else `engine`; the backfill from setup's pick is `host/night/backfill.ts` ([operations](operations.md)).

**Phone calls** are events of their chat, including call-only chats, never a second record: a call reads as a line of its chat-day ("(audio call
10:02–10:40, 38 min)"), and a voice that the voice server heard over a phone, or nearby but not with him, reads with that prefix
(`heardAs`, words.ts), so the episodes call joins a call to what was said in the room by time and by how voices were heard,
never by a timing rule of Life's. Phone & FaceTime has its own `phone` source, read from the archive (see
[sources](sources.md)); messaging apps retain their own calls. A completed 1:1 call from any source sets the same
voice day as a recording in `chatDays`, once per person and local day, and never adds message weight. A call-only
chat resolves identity through its handles, never its display name. Voice attribution remains the model's reading.

Known limits: no Telegram calls, no unrecorded time together, no location history before the voice server's; a spoken claim about
someone else is capped at 0.6 confidence.

## Why the memory stays on the Mac

- The owner data dir is a local git repository with no remote: the nightly commits and never pushes.
- The archive (deleted messages, old note versions, phone call history, Screen Time's records) is the only live copy of what the apps delete or prune; it lives in
  Application Support and in the encrypted backup, nowhere else.
- The exception is the model: the text a step reads is sent to the provider of the chosen engine (Anthropic or
  OpenAI through the owner's subscription's CLI, or OpenRouter and allmodels.io with his keys: `docs/operations.md`, "Model engines"). Calls run in
  an empty temp folder with no tools and no instruction files, so recorded content reaches the model with nothing but
  the prompt.
- The optional backup goes where the `backup` setting says (for example iCloud Drive), encrypted by restic.
- The connector is reached through the Mac link (the iPhone app, by the Mac's key over iroh, `mac-link.ts`), the
  owner's tailnet or a tunnel the owner controls, behind Life's OAuth; without a tunnel its origin is this Mac's loopback.
- The web relay (`apps/web-relay`, `docs/plans/2026-11-30-hostedbyme-relay.md`): every install, the owner's included,
  gets a web address with nothing to set up, the Mac holds its own certificate and ends TLS itself, and the relay passes
  bytes it can't read.

## The stack

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/readme/stack-dark.png">
  <img src="../assets/readme/stack-light.png" alt="Where Life runs. On the owner: the recorder and the phone app. On the Mac: Life.app with its voice jobs, the speech models, the embedder, the bridges and the memory. Outside the Mac: the model, the assistant over Tailscale, Google for the calendars or Tasks, ElevenLabs Scribe, the encrypted backup and Life's mail to the owner.">
</picture>

| Part | What it is |
|---|---|
| Reading | The owner's Claude or ChatGPT subscription (Life runs `claude` or `codex`, with no tools), or an OpenRouter or allmodels.io key, each in five tiers: fast, instant, main, deep and judge. Stages retain stamped outputs by input and prompt, so a night re-reads only changed work. The model entry does not cache requests. |
| Search by meaning | [EmbeddingGemma 300M](https://huggingface.co/google/embeddinggemma-300m), run by llama.cpp in voice's `embedder` job, for voice and memory alike (`core/embedder.ts`). No text leaves the Mac to be embedded; without it, search is by words only. |
| Transcription | The voice server's: ElevenLabs Scribe by default, paid by the hour of speech; or its speech service on the Mac (Nemotron 3 for who speaks when, VoxLingua107 for the language, Parakeet Ultra for the words), with Scribe only for Thai ([the voice server's processing](../docs/voice/processing.md)). |
| Voices | The MECT-B2 model, on the Mac, learning only from the names the owner gives. |
| Photos | Qwen3.5-9B under llama.cpp, on the Mac, describes each photo when `describePhotos` is set (`models/describer.ts`). |
| Arrivals | Cross-platform two-stage matter pipeline (`memory/matters/matter-arrival.ts`): Stage 1 (`memory/matters/matter-filter.ts`) fail-open batch filter on the cheap tier with deterministic open-matter/policy bypass; Stage 2 (`memory/matters/matter-observer.ts`) bounded read-request Observer (max 3 rounds, zero native tools) writing validated matters to `memory/matter-log.jsonl`, alongside real-time `arrival_appointment` calendar sync. |
| Server | Bun, Hono and TypeScript; the connector is an MCP server with its own OAuth sign-in and pairing codes. |
| Apps | Life.app, a SwiftUI menu-bar app that keeps it all running, voice included; the phone app and its Watch app in Swift 6, and its Android capture app in Kotlin. |
| Memory | Plain text (Markdown and JSON lines) in a git repository with no remote; SQLite for the archive, the search index and the vectors. |
| Bridges | A local Matrix server (Synapse) with mautrix bridges, one background job, for the networks with no Mac app. |
| Voice | The pendant pipeline's processes (the voice server, the Mac helper, speaker recognition, the embedder), each a launchd job Life's helper installs (`host/processes/voice.ts`): they outlive a Life crash, quit or update, since the server holds the only copy of the pendant's audio. Each job runs `life voice run <child>`, which works out the child's environment (token hashes, never tokens) and replaces itself with it; `life voice start` rewrites a job only when its plist changed. |
| Mail | Resend for the report, else a notification. The backup and the network are above. |

## The code

The server's code (`apps/server/src`) is in layers, and dependencies point one way:

```
core  ←  records  ←  models, sources, todo-list, payments, web-search, apify  ←  memory  ←  personal, events  ←  desk-store  ←  host  ←  desk
```

| Folder | What it holds |
|---|---|
| `core/` | Clock (with calendar-day arithmetic, `daysBefore`), list cuts (`lists.ts`), paths and the platform, settings and Life's fixed names (`names.ts`), process, lock, log, secrets, redaction, hashing, small JSON files, which outputs are on |
| `records/` | Stored records only: every record Life writes, as zod schemas, one file per record (`unit.ts`, `episode.ts`, `observation.ts`, `fact-check.ts`, `ledger-entry.ts`, `source.ts`), plus the directory documents (`people-file.ts`, `organizations.ts`, `chats.ts`, `areas.ts`, `project.ts`, `owner-text.ts`) and the fields they share (`fields.ts`); each file names its store (`docs/SCHEMA.md`, the `layer-homes` gate). A schema nothing stores lives in `wire/` or with its one user |
| `wire/` | What crosses a boundary and is never stored: the contracts and vocabulary the phone, the connector and the main session read (`answer-blocks.ts`, `chat-message.ts`, `main-session-wire.ts`, `matter-id.ts`, the icons in `answer-icon.ts` and `life-icons.ts`) and the Settings screen's catalog (`settings/`). Imports only `core/`; `records/` may import it |
| `models/` | The model call (`llm.ts`, the one entry: `askOnce`, `PROVIDERS`), each provider in `providers/` (`claude.ts`, `codex.ts`, `api-engines.ts` through `api-routes.ts`), provider-local quota readers |
| `sources/` | One reader per outside store, and the source contract (`contract.ts`) |
| `todo-list/` | The to-do list contract (`TodoListBackend`), its two backends |
| `payments/` | The payments contract (`PaymentsBackend`: its payments, its last sync, its terms) and its one backend, his `money` CLI |
| `apify/` | Apify, his agents' paid scrapers: the store priced at his tier, a run started under a card's cap on his yes, a run read back (`backend.ts`) |
| `web-search/` | The web search contract (`WebSearchProvider`), one file per provider, and the chain over them (`webSearch`, `backend.ts`); only the desk uses it |
| `memory/` | The pipeline and its reads, one folder per stage, each importing only those above it (fallow zones, in this order): `store/` (paths, the lock, appended reads, the commit), `corrections/` (his corrections and deletions), `time/` (day math, his zones), `identity/` (`truth/` and the names it gives), `asks/` (what an ask needs), `refs/` (references into the memory), `runs/` (run logs and spends), `units/` (sources into units), `index/` (the memory index), `people/` (who someone is, naming, closeness), `episodes/`, `observations/`, `ledger/` (the ledger and his instructions), `pages/` (person, area and project pages, situations), `intake/` (arrivals), `communication-styles/`, `appointments/`, `search/`, `matters/` (matters, stored in the matter log `memory/matter-log.jsonl`: `matter-events.ts`, written through `matter-store.ts` and `matter-carry.ts`, indexed by `matter-index.ts`; their observer, filter, sweep and reads), `decisions/` (cards and their drafts), `reads/` (what the connector, the CLI and the agents read). The root holds the cross-stage entry points only: `delete-from-memory.ts`, `deletion-targets.ts`, `historical-collection.ts` |
| `personal/` | The add-ons' code (`docs/glossary.md`, "add-on"): personas, histories and the person read's parts they supply (`person-parts.ts`, with `readPerson`, the person read as the connector and the command give it). Imports `memory/`; `memory/` never imports it, so the core runs with every add-on off |
| `events/` | What wakes an agent: the events (MCP's Events extension, `events.ts`), the event channels (`event-channels.ts`) and their poll (`channel-events-poll.ts`), ended calls, the one matcher (`event-match.ts`) and the wait filters' checks. Imports `memory/` and below, never `host/` or `desk/` |
| `desk-store/` | The desk store's schema (`desk-schema.ts`) and reads, never a write to it: `readDesk` (`desk-read.ts`), whether its columns are `SCHEMA`'s (`desk-shape.ts`), a move's (`move-read.ts`), his thread's entries, waiting asks and quiet lines (`thread-reads.ts`), an agent's turns, events and matters as read now (`agent-reads.ts`), turns for spending (`desk-turn-reads.ts`) and the bytes of his ask files beside it (`ask-files.ts`); work on a copy of the store, never the live one: a restore's staged copy (`store-copies.ts`). Imports `events/` and what `host/` may; only the desk writes the store; no SQL in `host/` or `events/` names a desk table (`scripts/gates/imports.test.ts`) |
| `host/` | What runs, and the only layer that knows which host it is on. The root holds the entry points only (`cli.ts`, `gateway.ts`); one folder per job family: `connector/` (the connector's calls and event streams), `commands/` (the CLI's commands), `watcher/` (watch, hear, the watcher's jobs), `night/` (the nightly run, backfill), `processes/` (the long-running jobs Life supervises: launchd jobs, the voice server, the archive copier), `backups/` (backup, restore, export), `messaging/` (bridges, sign-ins, chats, quick suggestions), `cards/` (the inbox, answers, asks), `agents/` (his registered agents and their health), `matters/`, `setup/` (init, Mac steps), `settings/`, `outputs/` (report, the Past calendar, the appointments, spending), `integrations/`, `acts/` (`changeTodoItem`, `changeDirectoryEntry`, the deletion door), `search/` (the search worker), `status/` (the status snapshot), `design/`, `http/` (the connector's routes, the issuer, the brand), `platform/` (the selected Mac/Windows operations), `release-steps/` (guarded resumable one-time work), `windows/` |
| `desk/` | The desk, which starts and wakes his registered agents: its folders, in their order, are listed below the table |
| `test-data/` | The made-up data tests read, and the fixtures and harnesses tests share (`connector/`: the connector's). No production file imports it, nor names a file as a fixture, fake or harness outside it (`scripts/gates/imports.test.ts`) |

What the check enforces is the order: no file imports a layer to its right, fallow's boundary zones (`.fallowrc.json`)
fail any that does, and `scripts/gates/zones-and-cycles.test.ts` fails any import cycle. Within it, a capability's contract has its own
`contract.ts`. The layers are folders, not packages: a folder becomes a package only when a second app imports it.
Voice's server keeps pure policy in `shared/`, table-family reads and transitions in `store/`, and orchestration in its stage folders. Routes validate and map responses without SQL or provider fetches. `services.ts` composes the stages. Root wiring passes worker entry URLs into the stages because the compiled executable resolves every bundled module from that directory. Fallow checks the stage boundaries; the cycle gate checks actual imports, including types. Search's derived people links are maintained with its passages, and paid-job changes use one send compare-and-set in the job store.

`core/` is shared with the voice server: `CORE_USED_BY_VOICE` in `scripts/gates/layer-homes.test.ts` lists its transitive runtime imports. Development scripts have a separate inventory and cannot widen that runtime surface. The shared runtime core imports no Life paths, settings or startup code.
The reasons are in the [architecture plan](plans/2026-10-22-architecture.md).

Sources are grouped by source family (`imessage/`, `whatsapp/`, `mail/`, `matrix/`, `bridges/`, `calendar/`,
`contacts/`, `notes/`, `phone/`, `screen/`, `photos/`, `health/`, `assistants/`, `instagram/`, `github/`,
`voice-server/`). `archive/` owns the shared archive, `shared/` the contract and cross-source helpers, `formats/`
the binary formats, and `tests/` the cross-source tests. These folders remain one `sources` boundary zone.
The small capability folders (`apify/`, `payments/`, `web-search/`, `todo-list/`, `personal/`) keep their distinct
contracts and dependency zones. `desk-store/` stays separate from `desk/store/`: host reads it without importing
the dispatcher or writable store. `tools/` keeps the entrypoints people and agents run; `scripts/` keeps their implementation, gates and dev scripts.

The desk's folders, bottom up: each imports only the ones before it (one fallow zone each; its tests and
`test-support/`, the fakes and test desk, sit above them all, and nothing else imports those):

1. `runtimes/contract.ts`: the contract every runtime implements.
2. `store/`: the store's writes and its one opener, query-only outside `writing` (`desk-writes.ts`, `turn-writes.ts`, `agent-session-writes.ts`, `thread-writes.ts`; callers own every transaction boundary; enforced by `scripts/gates/zones-and-cycles.test.ts`; its shape changed only by the numbered `STORE_STEPS`, `store-step.ts`).
3. `wake-rule/wake-rule.ts`: the wake rule and wait contract, pure.
4. `runtimes/`: the layer every runtime shares (the send guard, the door's keys, the runtime fallback), one folder per runtime (`claude/`, `codex/`, `pi/`).
5. `t3/`: his T3 seat, Life work's hand-off and coding worktrees.
6. `decisions/`: every rule about a card: asking, its home, the gate, the spending stop, his answers polled.
7. `assignments/`: an assignment's lifecycle (`assignment-writes.ts`), a fresh session's packet and an agent's rules (`agent-packet.ts`), packet records, first turns and the standing roles (`role-agents.ts`).
8. `agent-turns/`: the turn lifecycle: run, settle, recover.
9. `moves/`: an agent or its session changing where it runs (`agent-moves.ts`, what its new holder is told `moved-lines.ts`, `continue-on-mac.ts`).
10. `wakes/`: what wakes an agent: the due wakes (`wake-due.ts`), the polls (`desk-polls.ts`), event routing, matter wakes, steering, the hand-out and hand-back.
11. `caretaker/`: the caretaker's complaint intake.
12. `main-session/`: Ask Life's main session, his spoken asks, his thread, its questions to agents (`main-questions.ts`) and Life work's "Live now" (`life-work-live.ts`).
13. `door/`: the door and its tools (`desk-door.ts`, `door-mcp.ts`, each role's tools in `work-tools.ts`, `main-session-tools.ts`, `outside-work-tools.ts`) and the turn refusal.
14. Tests sit beside their owning modules; cross-cutting tests are in `tests/`, all in the `desk-tests` zone.
15. The top level: the helper and its tick (`desk-helper.ts`, `desk-tick.ts`: the tick is the ordered list of its steps), the command line's entry (`life-entry.ts`), a replay's desk and a question case's ask (`replay-desk.ts`, `ask-in-copy.ts`).

Connectors are built in, not loaded. Every source and to-do backend ships inside Life, behind its contract, and an
install turns on the ones it wants in its settings (`sources`, `todoList`). That is what packaging Life for others
needs. A runtime plugin loader would let outside code run inside Life with all of the owner's data, and freeze the
contracts for code Life can't change, so it waits until someone outside Life wants to write a connector (decided
4 Nov 2026). Until then a new connector is one reader file and its descriptor in `SOURCES`.

The repo around it is a Bun workspace:

| Path | What it holds |
|---|---|
| `apps/server` | The code above, with its runtime dependencies. The helper (`scripts/packaging/helper.ts`) compiles it for Life.app |
| `apps/mac` | Life.app ([its README](../apps/mac/README.md)) |
| `apps/claude-plugin` | The Life plugin for his Claude app: hooks that give a session he opens himself on an agent its door and the send guard (`hooks/`), and the skills Life ships to it (`skills/`). Self-contained: Claude Code runs a copy of it, so it imports nothing outside its folder; the server reads its wire contract from `hooks/door.ts` |
| `apps/design` | The designs app over `docs/design` (`bun run design`) |
| `apps/ios`, `apps/android` | Voice’s phone apps; iPhone includes Watch, widgets, Kit and LifeWire. Android remains outside the gate |
| `apps/voice-server`, `apps/voice-identity`, `apps/voice-quiet` | The pendant pipeline’s server, optional speech service and Mac helper ([pipeline rules](../apps/voice-server/AGENTS.md)) |
| `packages/` | `voice-db/`: Voice’s database schema, migrations and connection (`@voice/db`) |
| `fixtures/` | Shared made-up wire, audio and phone fixtures |
| `apps/push-relay` | The push relay on Fly (`life-push`): holds the app's APNs key and forwards an install's ids-only pushes to Apple; its wire is `apps/push-relay/WIRE.md`. Also the home of the `Push` schema (`push.ts`) and the APNs request (`apns-request.ts`) that Life and the voice server import as `@life/push-relay/push` and `@life/push-relay/apns-request`, the only two it exports (`scripts/gates/relay-wire.test.ts`). Self-contained: it imports nothing outside its folder (deploy steps in `fly.toml`) |
| `apps/web-relay` | The web relay on Fly: each install's web address (`<name>.hostedbyme.app`), routed by SNI to the Mac over iroh, TLS unopened; HTTP-01 challenges on port 80; sign-up proved by the iPhone app's App Attest; a CAA record per name naming the Mac's own ACME account. What it holds open (sign-up connections, visitors, writes, challenge asks) is counted per key and in all by one `slotsOf`, the idlest closed first at the total; its wire's shapes are `wire.ts`, its only export, which the Mac's `web-address.ts` reads. Self-contained: it imports nothing of the server (deploy steps in `fly.toml`, rollback `tools/relay-rollback.sh`) |
| `tools/` | The builders' shell tools on his Mac (`heavy.sh`, three default jobs and one per other lane; `build-and-swap.sh` and `swap-life.sh`, Life.app rebuilt from main and swapped with rollback; `release-main.sh`, the LaunchAgent that releases main's merges to his Mac app, phone and push relay, its pure parts in `release-targets.zsh`; `sweep.sh`) |
| `scripts/` | One folder per kind, none at the root: `packaging/` (the helper, the app, Windows, the bundled tools), `release/`, `gates/` (the check and its gates), `gen/` (generated docs and Swift), `evals/`, `bench/`, `e2e/`, `doors/` (the merge and close doors), `shared/`, `voice/` (Voice tools); the transcription bench is in `bench/stt-bench/`. Outside the zones; they import the server as the workspace package `@life/server/src/…` |
| `prompts/`, `assets/` | The model prompts and what the pages, the app and the email show (Life's type, DM Sans, in `assets/fonts` for every app) (`LIFE_CODE_DIR`, `docs/operations.md`) |
| `rules/` | Biome TS syntax plugins and fixtures (`rules/biome/`), Fallow effect/import/export policies (`rules/fallow/`), Swift ast-grep syntax rules and rejection fixtures (`sgconfig.yml`); gate and probe coverage is in `docs/health/gates.md` |
| `docs/` | The docs this table sits in: plans, handoffs, designs, how-tos |
| `licenses/` | The licences of vendored code and fonts |
| `patches/` | Bun's patches of dependencies (`patchedDependencies` in `package.json`) |
| `derived/` | Generated, gitignored: a checkout's state |
| root | `package.json` (the workspace and its version catalog), `bun.lock`, `tsconfig.json`, `biome.json`, `.fallowrc.json` (the zones), `sgconfig.yml` (Swift AST rules), `bts.jsonc` (so `create-better-t-stack add` works), `bunfig.toml` (a hoisted install, for Codex's binary), `skills-lock.json` (the skills CLI's lock of the skills in `.claude/skills`), `.work-on-code.json`, `AGENTS.md`, `CLAUDE.md`, `README.md`, `SECURITY.md`, `LICENSE`, `NOTICE` |
| root dotfiles | `.claude` (rules, skills, agents), `.githooks` (pre-push runs the check), `.github` (release workflow only), `.env.example`, `.gitattributes`, `.gitignore`, `.swift-format` (the Swift formatter's one config), `.swiftlint.yml` (semantic Swift lint), `.periphery.yml` (build-backed Swift unused-code scan) |

The static gates freeze whole-history read callers and per-file epoch-start constructors (`whole-reads.test.ts`),
server and voice cycles and host HTTP import edges (`zones-and-cycles.test.ts`), and existing unmarked migration
callers (`migrations.test.ts`). Their exception inventories only shrink. Fallow also separates `host/http` and
voice's database, routes, logic, speakers, thin phone and fixtures. Matters' whole-read exemption is a retirement entry
under #2881 so that epic cannot close while the exemption remains.

Query-plan fixtures explain disposable-store reads and single-statement writes. Exceptions for existing scans and
correlated subqueries are named by reader, with exact counts. Native schemas are shared with their reader tests;
archive schemas use their production openers. Source fixtures match the registry's SQLite readers one-to-one.

No Turborepo: `bun run check` runs every step at once, and a task cache would buy two short steps. There is no CI: the pre-push hook runs `bun run check`.

Messaging's phone stores own their reads: `ChatListStore` joins page-one reads of the same shape, independently of
its callers' tasks; `MessagingStore` prefetches the top six newest chat pages sequentially into memory without read
marks. Opening a page reads suggestions beside its page and leaves list refreshes to the held poll while it runs.
Each chat is read by its enabled receipt act, which also records Life's read point, or by the marks writer, never both.
`ChatSearchStore` shows loaded name matches immediately, cancels superseded searches and reads after a 150 ms pause.
`LifeToken` caches Keychain credentials in process, invalidated on save, clear and a 401 reload.
Only list page one persists, through encrypted `ReadCache`, protected with complete file protection and excluded
from backup. Its key derives from the install's Keychain secret and pairing; pairing changes, edit/marks/reread facts
and local hides clear it. Chat-file
HTTP responses use a separate memory-only URLCache, cleared on edit, marks and reread facts and a local hide.

The to-do reader folds only newly appended ledger lines. It keeps each backend's linked items, unresolved adds
and newest Life write in a process-local projection; a replaced ledger starts the fold again.

## The app

`Life.app` (`apps/mac/`, SwiftUI, menu bar) is how Life is installed. It runs the compiled helper (`scripts/packaging/helper.ts`): the
helper commands `life app` lists as supervised kept running, the nightly every 30 minutes, data and state under
`~/Library/Application Support/Life`, secrets as the files `SECRETS` names there (`core/secret.ts`). The app never reads
Life's files: it asks the helper (`app`, `computer`, `settings`, `init`, `ai`, `backup start`, `pair`, `sign-in`), so their
shape lives in one place. It starts Life at launch. Updates come through Sparkle, checking only while `updateChecks` is on (the helper's `app`
answer, read at launch).
The pure `Wire` and `LifeWire` modules live in `apps/ios/LifeWire`, shared by the Mac and phone packages.
They have no external dependencies and support macOS 14 independently of the phone runtime's Kit package.

Its menu bar and setup window are native SwiftUI, reading the integrations and running local messaging bridge sign-ins
against the gateway's local port (`apps/server/src/host/http/status-reads.ts` on `LOCAL_PORT` (`http.ts`), behind loopback
`Host` checks, no-`Origin` rejection, and its local key (`keyRefusal`, `local-key.ts`; `LIFE_STATE_DIR/local.key`, mode 600);
no tunnel ever points there): `docs/status-reads.md`.

The app shows no agents list or role names; agent health lives only in Settings' diagnostics (`docs/product.md`).

Setup retains an explicitly opened page even when configured, until navigation or close. The server page catalog is pinned against Swift and Windows setup; Windows links share `setupPageUrlOf`.

## The Windows host

`life.exe` (`apps/server/src/host/windows/`, built by `scripts/packaging/windows.ts`, packed by Velopack's `vpk` as the app `LifeApp`)
is the Windows app: started with no command it is the supervisor, its twin of Life.app's `Supervisor.swift`. It runs the
same helper commands as the Mac app (`life app` names them), keeps them running with the nightly on its interval, and
shows the tray (`tray.ps1`) where the Mac has a menu bar. Setup is a page it serves on `127.0.0.1` behind the local key
(`setup-server.ts`), opened in the browser; its compiled exe runs with no environment set, taking its code from the resources
folder beside it (`core/paths.ts`), and everything it writes of its own — data, state, logs, the tray's script and icons,
setup's address — under `%LOCALAPPDATA%\Life`, never the roaming AppData other apps share, nor the `LifeApp` folder
Velopack installed it in. Updates are Velopack's without its SDK: `life.exe` reads the release's
`releases.win.json`, downloads and checks the package, and `Update.exe` installs it (`host/windows/update.ts`).

## Pages

Life serves no web pages but Windows' setup (below). The gateway's server serves the connector, its issuer and the brand, and none of the owner's
data before a token. Every route is a Hono app; `server.ts` mounts one app per port and `Bun.serve` only listens. The web
app and the legacy portrait (`/me`) were removed on 8 Nov 2026; the server version will build what it needs.

One window on a page: on Windows, setup (`host/windows/setup-server.ts`, a Hono app) serves its own page from inside
`life.exe`, on `127.0.0.1` alone, every call but the page's files behind the local key and its own origin and `Host`
checked (the owner's ruling of 28 Nov 2026). It reads `life app`, the settings and the integrations in its own process,
and runs setup's allowlisted commands (`children.ts` starts them); nothing else of Life serves a page.

The phone's Debug component gallery and named screenshot routes share one registry of made-up samples.
The gallery ships its answer-block metadata from the server's catalog and model guide without a runtime server call.

His own apps (the iPhone app first) read Life as a client of the connector, never through a second API: paired like any
app (`bun life pair`, OAuth with PKCE), they call `/mcp`'s tools at the connector's origin (the iPhone app through the
Mac link) and read the same answers the
models read. The reads an app shows (`read_matters`, `read_matter`, `read_inbox`, `read_registered_agents`) answer
in JSON, sent once as text; it acts through the same tools (`answer_decision`, `change_registered_agent`,
`correct_memory`, `change_todo_item`).

- **The Mac link** (`mac-link.ts`): only a phone Life paired gets in. A phone proves the pairing code on `life/pair/1`
  first — one bi-stream with the code, then one endpoint id per app process, answered `ok` or `refused` — and those ids
  stay bound for good: no sign-in moves them, and nothing removes a phone yet. Every other endpoint id is closed with
  application code 401 before a byte is piped. On ALPN `life/1` the iPhone app sends one HTTP request per bi-stream,
  with `Connection: close`; the Mac pipes each stream's bytes to the public port and the answer back until the port
  closes it.
- **The voice server** (`voice-forward.ts`: `/voice/*`, with the `voice.url` setting or `VOICE_URL`): the phone's one origin. Each
  request goes to the voice server on loopback as it came, without the prefix, its body and answer streamed (up to
  65 MiB; Life's own routes keep 256 KiB) with no time limit for its long polls; the voice server's tokens are its only
  auth, and its map page is never served here.
- **The brand** (`apps/server/src/host/http/server.ts`: `/docs/brand.md`, `/assets/brand/tokens.css` and the files they link), open to all: Life's
  own files, nothing of the owner's, for his agent to style what it makes for him.

Everything Life shows follows Life's brand, one source in `assets/brand/tokens.css`: where each surface takes it is
`docs/brand.md`.

Messaging reads keep voice-note duration with the hearing in `FileEntry`; the chat page reads that ledger and never calls the voice server. A card stamps each recent chat message's source id; its card reads share `host/cards/decision-chat-files.ts` to mint sealed chat-file tokens after version checks (`read_inbox`, `read_matter`, `read_thread`), and `/chat-files` rechecks the source and deletions when opened. Neither a token nor an attachment path is written back into the card.

The permissions helper checks and requests Life's permission to control Messages before the iMessage live test. Its silent status and explicit ask use Apple's Automation API; bun never requests that grant itself.
