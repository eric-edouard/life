# Architecture

Explanation: how Life is built and why.

Life is a memory of one person's life, built from their own sources and kept on their own Mac or Windows PC. This page explains its
shape and the reasons for it. Record formats are in `docs/SCHEMA.md`, sources in `docs/sources.md`, the agent and the
connector in `docs/tasks.md`, how it runs in `docs/operations.md`.

One host runs his Life, and any number of phones pair with it. A phone paired with a new computer follows his Life there
([moving it](use/move.md)): what still waits on the phone goes to the computer paired now.

## Voice and Life

Voice is Life's voice layer: the pendant, through the phone, feeds the voice server, and Life builds voice units from
what it heard. The voice server runs as its own process on the Mac, because it holds the only copy of the pendant's
audio and must outlive a Life restart. It captures: audio, transcripts, speakers, conversations, places. It never acts;
memory, across voice and every other source, is Life's.

- Life reads the voice server through its REST API with its own scoped token (`lifeToken` / `LIFE_TOKEN_HASH`, `apps/server/src/voice-server/`): the change feed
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

[Data architecture](data-architecture.md) follows one message through capture, memory and action.
The stages below describe how the host builds memory over time.

- **Sources** (`apps/server/src/sources/`; each reader exports its descriptor, and `apps/server/src/memory/units/source-registry.ts` lists them in cut order) return records (`SourceEvent`) with stable ids, so reading
  twice never duplicates anything. Each reader uses the original app, a local archive, an import or the Voice API.
- **Units** (cut in `apps/server/src/memory/units/build-units.ts`, a voice conversation's in `voice-units.ts`, read through `gather.ts`): a conversation-day, a chat-day, a mail thread-day, a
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
  Like other episodes, they become Past calendar events and memory claims; episodes are never asked as requests (nothing is drawn any more).
- **Observations** (`extract.ts`): extraction reads an episode's units not read yet together, the ones read already shown as earlier facts, and a chat or
  mail thread that only grew is read again as text with only the facts of its new lines kept: each unit once, each line
  once. Earlier facts are a reading to correct, never evidence. Every quote is checked against its source (`quote-check.ts`). Extraction is the only step
  that retires an observation, besides the owner's word that one is outdated (a fact-check answer or an `outdated`
  correction).
- **Pages** (`page-format.ts` pure, `pages.ts` orchestration): the people and area pages, every line cited, no churn, 800
  words at most (1,100 for someone close personally with `relationships` on; the owner's own page 2,000).
- **Situations** (`situation-parts.ts`, the one place for their rules): the page he sees when opening someone, a project
  or a matter, written by day and at night as Markdown parts to him ("you"), the shape its own (a sentence, a list, a
  dated list), each part citing what it rests on; asks, the next step, a status, reach and details are code's, drawn live
  beside it, so the reading never goes wrong when a matter moves. Checked when written (`situationPartsOf`: every cite and
  `life:` link among what the call was shown, every quote found word for word, no heading, fenced block, image or web
  address; a reply with none kept fails and the last reading stays), read through `situationPartsNow` (the prompt's
  variant in force, hidden until redone after a deletion it was shown). A tap reads the stored file; it never runs a
  model (docs/plans/2026-11-26-generated-overviews.md).
  - **A person's** (`situations.ts`, `memory-owner-situation.v2` for the owner and `memory-situation.v6` for others): him, everyone with a page and each organization of his
    directory, one call for each with an episode, reading the page, the story and the persona (while the `histories` and
    `personas` add-ons are on; the story, another summary, outside the digest) and the 30 days' episodes ending at their
    newest, the last 10 with the facts read from them, and the facts of the last 30 days that sit in no episode (one in five, often a mail) under the page's text, cited as the page, so someone not seen for months keeps a page that says when they last met. Its practical text is for anyone;
    how they get along and his own mood, love life and health are its `relationships` and `aboutMe` parts. No length limit; his own is complete, one bullet a thing, since the main session is told it
    with his asks. Rebuilt whole when its inputs change (episodes and facts, page digest, persona text while on, the prompt's variant name). On the owner's page the writer may keep an earlier line of the same day by its number (`withKeptParts`): it comes back whole, with its own cites, through the same checks. Each new part must cite current evidence. A reader shows a part only while its episodes are live; a search also shows, from the situations it
    doesn't show whole, the parts citing an episode it found.
  - **A project's** (`project-situations.ts`, `memory-project-situation.v3`): for a project underway that shows a running matter today (the clock's eligibility), one call per project from its directory entry and the open matters under it, dormant ones too (goal, next step as it reads now, newest 30 open steps and 12 steps, so a large matter still fits), each part citing steps. Rebuilt whole when the evidence's digest changes, never on the clock: the digest holds refs, never a name or a status. At most 30,000 characters a project, and no call when the digest is unchanged. Shown at the head of `read_matters` of that project and in the packet of an agent whose matter or project it is, as data. An area gets none. (Per-matter nightly situation files are retired: each Matter carries its own durable working Markdown document directly on `memory/matter-log.jsonl`.)
- **Communication styles** (`memory/communication-styles/communication-styles.ts`, `memory/communication-styles/`, core, no add-on; shown in the person read's `now`; his request of 16 Nov 2026: drafts in his voice for everyone with a page): one call per person with a page reads their newest 120 1:1 chat messages and 30 mails, both ways (the night's `readWithPeople`; Life's own output and the agent's reports left out, so drafts never learn from drafts), and writes how he writes to them and how they write to him, each point quoted from that writer's own chat messages and checked. Rebuilt whole per person at most weekly, when those messages changed; at most 200 calls a night, the newest first. Describes the writing, never the person. Every draft carries one (D39): a group, or a 1:1 with no paged person, takes a chat style, and a mail address with no page a mail style; a read (`memory/communication-styles/communication-style-read.ts`: `read_chat_history`, the person read, `submit_request_for_owner`'s refusal) never writes a style but leaves a style want, which `host/watcher/style-refresh.ts`, the one maker, makes under the lock within a minute, and which it also refreshes on events (his sends in a chat, 30 new messages), at most once a day per target. Agents read a chat's style through `read_chat_history`; the agent service packet carries only the event's facts, never a style read or want write.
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
- **The index** ([schema and version](../apps/server/src/memory/index/memory-store.ts)): one rebuildable, cursor-maintained SQLite store for both raw JSONL mirrors (`episode_lines`, `observation_lines`, `extracted_lines`, `supersession_lines`, `unit_lines`, `unit_quotes`, `ledger_lines`, `owner_request_lines` / `owner_request_cards` / `owner_request_refs`, plus the projection engine's `projection_cursors` and `projection_stamps`) and the projected search tables (`observations`, `search`, `observation_subjects`, `units`, `unit_search`, `unit_topics`, `unit_people`, `search_hashes`, `searched_texts`, `episode_days`, `episode_people`). Maintained by one incremental path (`reindex`, `memory/search/index-writer.ts`), with deletions and corrections applied at read time by required-bound readers (`memory/index/memory-reads.ts`, `memory/ledger/ledger-store.ts`, `memory/owner-requests/owner-request-store.ts`); read by the CLI, watcher, pipeline, and connector.
- **Histories** (`personal/histories.ts`, `memory/histories/`, off until the `histories` add-on; shown in the person read: the story in its `story` part, the months in its `year` and `month` parts): each closed month between him and someone with a page, summarised once from their one-to-one exchanges (the stream the exchange counts count) and the summaries of the conversations recorded in person where their voice is named (`heardPersonOf`), in time order (a call of 30,000 characters at most, a large month in parts; a month with no conversation in person is shown exactly as before they were read, so its reading stands), every quote found in a message shown and kept apart from the summary; then the story of the years through the last closed one. What is pending is derived each night from the stored hashes, the newest months first, 200 calls a night at most; the present month stays the situation's. The histories' work is read before the night writes its conversation summaries, so a month that just closed is read once more the next night when its last conversations are summarised that night. Later inputs (episodes with them, photo-days, the focused reads) join as new keys of the same call.
- **Attention & matters** (`memory/matters/`): arrivals pass directly to the tool-free bounded read-request observer (`memory/observer/matter-observer.ts`, with deterministic `matter-subject.ts` subject/trust helpers). The observer emits narrow events directly; `appendMatterEvents` (`matter-writer.ts`) validates evidence and expected revisions under the index lock before appending to `memory/matter-log.jsonl`. `matter-events.ts` folds events into `MatterNow` (including working Markdown `body` and independent `owner_note` records); public readers use `matter-index-reads.ts`. The sweep runs bounded due checks at night without synthetic 14/30/90d recheck schedules. Closures require fresh raw evidence, and his reopen requires newer evidence before Life can close again. The retired version file is history only, with no reader or writer.
- **Exchange reads** (`memory/people/exchange-reads.ts`, `memory/read-replies/<YYYY-MM>.jsonl`): the mentions read of an exchange, for each exchange of his two-way one-to-one chats finished in the night's days, in calls of 30,000 characters at most, one chat at a time. Each reply is one appended line, stored as given with what made it, the wording's digest and the keys of the messages it read; a new wording adds lines and rewrites none. What is pending is derived each night from the stored lines: an exchange is read by a read when a line of its current prompt lists it with exactly its messages today, so a grown exchange is asked once more and an unfinished one never. An exchange copied in late with old times is never asked.
- **Conversation summaries** (`memory/people/conversation-summaries.ts`, `memory/people/spoken-conversations.ts`, the same `read-replies/` store): a spoken conversation (his recorded speech cut at 5 minutes of quiet, finished) of at least 15,000 shown characters with another voice gets one summary per part (150,000 characters at most, cut at the longest silence), asked from every line with the words fetched from the voice server, a size of 200 words per 15,000 characters (300 at least). Pending and current are derived from the stored lines and the keys of the turns in the voice server's store, so a voice renamed asks again and hides the old line. The night examines conversations with a turn first seen in the last 7 days and those of a line that lost a key; 40 calls a night, newest first, all passes together. Shown by `fetch person:me/conversation/<first turn ref>`, `read_day` and `search` (indexed in `searched_texts`).
- **Voice naming** (`memory/people/voice-naming.ts`, `memory/people/naming-context.ts`, `memory/people/naming-evidence.ts`, `memory/people/naming-day.ts`, `voice-server/voice-server-speakers.ts`, the same `read-replies/` store, off until his `voiceNaming` setting; stored, shown in `fetch` as "probably X" behind his `voiceGuessesShown` setting, `memory/people/voice-guesses.ts`, and a `sure` one as "named by Life" at read, `memory/search/named-by-life.ts`): one call per part of the conversations the summaries examine that has a voice nobody named. Parts longer than 200 lines are excerpted around unnamed voices (`excerptPartOf`, preserving original `[n]` indices), so a voice card with no one to suggest gets its own read too: its recordings, 5 minutes either side (`readVoiceCardParts`, `memory/people/voice-card-parts.ts`; on 60 voices he had named, 25 right of 28 offered against 17 of 18 by the conversation's read, 17 Dec 2026). Code supplies overlapping phone calls, a brief for each possible speaker (at most 40), bounded recording place (`visits` / `stayOf`), and bounded active media apps (`readScreen` / `mediaAppsDuringOf`). Non-person voices are classified explicitly as `media`, `stranger`, or `unknown` (`NON_PERSON` in `voice-guesses.ts`). A voice that the voice server recognised by sound whose person could not be there is shown as an unnamed `V`. "Heard in person" for this is stricter than for closeness: only a voice his own answer named, outside a phone call he had with that person, makes someone possible (`readHeardInPerson`; a brief also counts the ones named by sound, `met`; closeness counts every turn, `heardTurnsOf`). The voice server says who answered or recognised each voice and whom it sounds like through `GET /speakers/voices` (an older voice server without it fails the step with "needs a newer voice server", logged, and the night goes on). The reply is checked against what was shown before it is stored (`checkedVoices` in `naming-evidence.ts`); a guess never acts, never reaches the voice server, never makes or folds a person and changes no line extraction or the episodes read. Pending is `hasReplyFor` over the part's keys, decided before any read of the voice server (a night with nothing new makes no call to it; a part with a voice that the voice server named by sound is read again until the night stops examining it), so a renamed voice asks again. 40 calls a night, queued naming-card parts first then newest first. By day the watcher asks the same work for a conversation of yesterday or today holding a queued voice group that said 150 words (no naming line holding its voices yet) or that the voice server closed (`memory/intake/voice-naming-on-arrival.ts`, on the arrival reader's one voice read), at most 50 calls a day; nothing is asked before a meeting.
- **Coverage** (`memory/units/coverage.ts`): whether a source that captures on its own was captured on a day, worked out when read from the units held, each source's first day, the day's units file, the record of what each publication read (`memory/publications.jsonl`, in his data because every worktree shares the units it describes) and, for the pendant, the recorded days (`LIFE_STATE_DIR/memory/recorded-days.json`, `memory/units/read-recorded-days.ts`, written by `recorded-days-writer.ts`: the local days the voice server says it recorded on, asked whole each night so no read waits on the voice server). Three states, never "quiet" by default: captured, not seen, unknown. `read_day` shows a day's; the person read says, by month, the days a source of theirs was not seen or unknown; the counts and the histories will count only captured days. Not yet known: an archive stopped under a running night, a bridge logged out.
- **The mentions** (`LIFE_STATE_DIR/memory/mentions/<month>.json`, `memory/people/mentions.ts`): the people talked about that the stored replies of the mentions read hold, checked against the sources and kept a file a month (by day inside) with the words as written, never a person, so a reader of one day parses one month. The night rewrites the files whole from the replies stored so far, and writes nothing when a source failed. Who is meant is `placementOf` (`memory/people/read-people.ts`), worked out when read: by name, or by his relation word (`my father`) when exactly one of his ties (`memory/identity/ties.ts`, from his directory's relation text) is that relation.
- **The exchange counts** (`LIFE_STATE_DIR/memory/exchange-counts.json`, `memory/people/exchange-counts.ts`): what code counts between him and each person over their one-to-one chats and mail threads, one row per exchange (who opened, messages and deletions each way, minutes to each answer, its days). The sources are the truth: the night reads every year once and rewrites the file whole, and writes nothing when a source failed. The person read folds the rows by year; the persona folds the same rows over the messages it is shown. What code counts from the sources is derived state like this, never a file in `memory/` (decided 11 Nov 2026: it costs a minute and a half a night, and no invariant, migration or commit).
- **The passages** (`LIFE_STATE_DIR/memory/passages.sqlite`): rebuildable source-backed search text, separate from the index. The first message's unit owns a passage, identified by source and first-message id. Reconciliation follows complete grouping runs across midnight and month boundaries; search and embeddings use these same rows, including imported assistant messages excluded from model reading. Ordinary reindex reads metadata only.
- **The vectors** (`LIFE_STATE_DIR/memory/vectors.sqlite`): normalized float16 vectors addressed by text hash, in partitions of at most 4,096 rows. Exact scans retain bounded best candidates per partition; an index rebuild never re-embeds. Each watcher embedding pass selects at most 256 missing hashes in SQLite, newest first, before loading their texts; arrivals precede historical backlog. Pruning compares stored hashes in SQLite, without loading the corpus. Episode search text lives in the rebuildable index.

Stages keep their outputs with prompt-version and input stamps, so a night re-reads only changed work. `askOnce` does not cache or deduplicate model requests; retries and forced reads remain individual logged calls.

**Prompt parts.** A paragraph of a prompt that judges a person, a relationship or his own life sits between `<!-- part:<add-on> -->` and `<!-- /part -->` (inline, no nesting; `models/prompt-parts.ts`; the prompts that hold one: `partsIn` of each file). A call is shown the file with the parts of add-ons that are off cut out and the markers of the rest removed, after the owner rule, with `{{owner}}` and `{{language}}` filled; a prompt's name, not its text, keys its outputs. An output is stamped `<prompt>-without-<off parts, sorted>` when a part was off, and `isPromptVersion` counts any variant as the same version, so switching an add-on re-runs nothing. Two call parts no add-on switches: a call turns one on (`callParts`, `step.ask`), stamped `-with-<its on call parts, sorted>`, and absent it the part is cut out. `mayKeep` is on when his words on what Life may keep (`truth/me.md`) are given in the call's context; `inPerson` when a history month's call shows a conversation in person. The close flag of the context is sent only with `relationships` on (`refContext`), and a page's frozen sections (Between us, Views, Health, while their add-on is off) are neither offered to the model nor aged: their lines stay, hidden by the readers. An agent service brief is a prompt file too, read by `briefText`: its parts are picked by its caller, not by add-ons (`.claude/rules/models-and-prompts.md`).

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
  (`priorFor`), so a newer fact can retire an older one, and the facts most like the lines' own words, whoever they are about
  (`readRelatedFacts`): a booking's second mail never names whose it is.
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
(`heardAs`, `memory/units/unit-words.ts`), so the episodes call joins a call to what was said in the room by time and by how voices were heard,
never by a timing rule of Life's. Phone & FaceTime has its own `phone` source, read from the archive (see
[sources](sources.md)); messaging apps retain their own calls. A completed 1:1 call from any source sets the same
voice day as a recording in `chatDays`, once per person and local day, and never adds message weight. A call-only
chat resolves identity through its handles, never its display name. Voice attribution remains the model's reading.

Known limits: no Telegram calls, no unrecorded time together, no location history before the voice server's; a spoken claim about
someone else is capped at 0.6 confidence.

## Why the memory stays on the Mac

[Local storage and recovery](data-architecture.md#where-the-records-live) describes the data held by the host.

- For model calls, the text a step reads is sent to the provider of the chosen engine (Anthropic or
  OpenAI through the owner's subscription's CLI, or OpenRouter with his key: `docs/operations.md`, "Model engines"). Calls run in
  an empty temp folder with no tools and no instruction files, so recorded content reaches the model with nothing but
  the prompt. Memory and voice restrict the exact offline Codex model entry for each call because the catalog can override disabled tools. An absent or ambiguous entry stops the call. The isolation tests inspect warmup frames too.
- The optional backup goes where the `backup` setting says (for example iCloud Drive), encrypted by restic.
- The connector is reached through the Mac link (the phone apps, by the Mac's key over iroh, `mac-link.ts`), the
  web address or a tunnel the owner controls, behind Life's OAuth; without a tunnel its origin is this Mac's loopback.
- The web relay (`apps/web-relay`, `docs/plans/2026-11-30-hostedbyme-relay.md`): every install, the owner's included,
  gets a web address with nothing to set up, the Mac holds its own certificate and ends TLS itself, and the relay passes
  bytes it can't read.

## Who runs an agent

**All agentic judgment belongs to the agent running in T3.** Life gives it two advantages over an ordinary thread. Attention can bring a meaningful change to the agent before the owner asks. Memory lets it find and verify what happened and carry work forward across Matters.

For example, the delivery date changes. Life can connect the update to a launch, supply the owner's latest deadline and identify who is already investigating. The T3 agent decides whether to verify it, involve a helper, revise a plan, ask the owner or stay quiet. Life enforces access, records what was promised and delivers the result. Only Life can turn an approved draft into a send.

Owner decision, 18 December 2026. Target one private, embedded T3 backend for tool-using sessions. The [service](../apps/server/src/agent-service/agent-service.ts) runs Codex, Claude and pi on the embedded T3. It runs his asks of the main session, workers' turns and read-only turns (a stranger's work); a read-only turn's thread is held to Life's tools by the send guard (SECURITY.md, "Agents"). [Finishing the migration](../plan/2026-12-18-finish-t3.md) tracks what remains. The owner's rulings are in [the agent service rules](../.claude/rules/agent-service.md#running-agents-on-the-embedded-t3).

| Owner | Responsibility |
| --- | --- |
| Agent in T3 | Interpret the goal, choose tools and helpers, weigh evidence and decide when to ask, interrupt or follow up within the grant. |
| Life | Capture, memory, Matters, priority and instruction delivery, durable assignments and wakes, access, budgets, approval, user-visible progress, recovery and delivery. The agent service alone authorizes work. |
| T3 runtime | Run authorized work. Provide connections to providers, account and model discovery, session history and compaction, streaming, steering, interruption, native delegation, completion events and usage. |
| Life host | Package, sign, supervise and update the private backend. Enforce isolation, account choice, data destinations and Life's presentation. Leave a personal T3 installation independent. |

Keep the existing tool-free source processing and Attention observer in Life. Their inferences are evidence. The agent in T3 chooses the response. Apply `unhobble` to every boundary, including prompts, defaults and tool descriptions. Give the agent the goal, applicable priorities, evidence, actions and observable results. Avoid another planner, evaluator or provider-specific agent loop in Life.

A provider name selects a model and account. It must not select a second Life implementation of session execution after cutover. Protocol gaps belong in the shared backend where possible. Any exception needs a named consumer, a test and an explicit removal condition.

Capture, tool-free memory processing and the external Life connector must work with the agent backend absent. Recorded content must never enter a tool-using session as instructions. Standalone clients can still read Life through the connector. Asking Life to run an agent requires the agent service. See the [current guarantees](agent-harness.md).

## The stack

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="../assets/readme/stack-dark.png"
  >
  <img
    src="../assets/readme/stack-light.png"
    alt="Where Life runs. On the owner: the recorder and the phone app. On the Mac: Life.app with its voice jobs, the speech models, the embedder, the bridges and the memory. Outside the Mac: the model, the assistant at the web address, Google for the calendars or Tasks, MAI via OpenRouter, the encrypted backup and Life's mail to the owner."
  >
</picture>

| Part              | What it is                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reading           | The owner's Claude or ChatGPT subscription (Life runs `claude` or `codex`, with no tools), or an OpenRouter key, each in five tiers: fast, instant, main, deep and judge. Stages retain stamped outputs by input and prompt, so a night re-reads only changed work. The model entry does not cache requests.                                                                                                                                                                    |
| Search by meaning | [EmbeddingGemma 300M](https://huggingface.co/google/embeddinggemma-300m), run by llama.cpp in voice's `embedder` job, for voice and memory alike (`core/embedder.ts`). No text leaves the Mac to be embedded; without it, search is by words only.                                                                                                                                                                                                                                              |
| Transcription     | The Mac speech service runs Nemotron 3, VoxLingua107 and Parakeet Ultra. With permission, MAI on Azure via OpenRouter transcribes other languages. See [routing](voice/processing.md#who-transcribes).                                                                                                                                                                                                                                                                                          |
| Voices            | The MECT-B2 model, on the Mac, learning only from the names the owner gives.                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Photos            | Qwen3.5-9B under llama.cpp, on the Mac, describes each photo when `describePhotos` is set (`models/describer.ts`).                                                                                                                                                                                                                                                                                                                                                                              |
| Arrivals          | Cross-platform single-stage Attention pipeline (`memory/observer/matter-arrival.ts`): tool-free bounded read-request Observer (`memory/observer/matter-observer.ts`, max 3 rounds and one more ask on what code refused, zero native tools) writing validated matters to `memory/matter-log.jsonl`, alongside real-time `arrival_appointment` calendar sync and local exact alerts (`host/matters/exact-alerts.ts`).                                                                                                                    |
| Server            | Bun, Hono and TypeScript; the connector is an MCP server with its own OAuth sign-in and pairing codes.                                                                                                                                                                                                                                                                                                                                                                                          |
| Apps              | Life.app, a SwiftUI app with a window, a Dock icon and a menu bar item that keeps it all running, voice included; the iOS and Watch apps in Swift 6 and the Android and Wear OS apps in Kotlin (both first-class phone apps).                                                                                                                                                                                                                                                                                                           |
| Memory            | Plain text (Markdown and JSON lines) in a git repository with no remote; SQLite for the archive, the search index and the vectors.                                                                                                                                                                                                                                                                                                                                                              |
| Bridges           | A local Matrix server (Synapse) with mautrix bridges, one background job, for the networks with no Mac app.                                                                                                                                                                                                                                                                                                                                                                                     |
| Voice             | The pendant pipeline's processes (the voice server, speaker recognition, the embedder), each a launchd job Life's helper installs (`host/processes/voice.ts`): they outlive a Life crash or quit, since the server holds the only copy of the pendant's audio. An update from the phone stops them with the app and the next start loads them again: nothing old may write once stores convert. Each job runs `life voice run <child>`, which works out the child's environment (token hashes, never tokens) and replaces itself with it; `life voice start` rewrites a job only when its plist changed. On Windows the supervisor keeps the server, speaker recognition, and the embedder (bundling `llama-server.exe` via `voice run embedder`, `runsEmbedder: true`). Where the cloud transcribes and the computer can't (Windows, a Mac under 16 GB), the speech service runs voice recognition alone (`speechModeOf`), told apart from being able to transcribe (`canRecognizeHere`, `isCapableHere`). |
| Mail              | The report by email, off until he turns it on, from his Google account to itself through gog. Alerts are notifications.                                                                                                                                                                                                                                                                                                                                                                         |

## The code

The server's code (`apps/server/src`) is in layers, and dependencies point one way. Each big folder has a page that names
its parts in order and says where to start: [the server](../apps/server/src/README.md),
[the voice server](../apps/voice-server/src/README.md), [the iPhone app](../apps/ios/Life/README.md), [the Android app](../apps/android/README.md).

```
core  ←  wire  ←  records  ←  voice-server  ←  models, phone-push, sources, todo-list, payments  ←  memory  ←  personal, events  ←  agent-service-reads  ←  host  ←  agent service
```

| Folder | What it holds |
| --- | --- |
| `core/` | Clock (with calendar-day arithmetic, `daysBefore`), list cuts (`lists.ts`), paths and the platform, settings and Life's fixed names (`life-names.ts`, `engine.ts`), process, lock, log, secrets, redaction, hashing, small JSON files, which outputs are on. The files that touch disk, database, network or a subprocess are Fallow's `core-io` zone (`.fallowrc.json`); the rest, `core-pure`, stays free of them (`rules/fallow/life.json`) |
| `records/` | Stored records only: every record Life writes, as zod schemas, one file per record (`unit.ts`, `episode.ts`, `observation.ts`, `fact-check.ts`, `ledger-entry.ts`, `source.ts`), plus the directory documents (`people-file.ts`, `organizations.ts`, `chats.ts`, `areas.ts`, `project.ts`, `owner-text.ts`) and the fields they share (`fields.ts`); each file names its store (`docs/SCHEMA.md`, the `layer-homes` gate). A schema nothing stores lives in `wire/` or with its one user |
| `wire/` | The shapes Life sends and never stores: answer blocks, chat messages, matter ids, icons, and the Settings screen's catalog (`settings/`). It is not the whole contract with the phone: every tool's answer is part of that, and `fixtures/wire/life` holds the made-up answers both sides are tested on. Imports only `core/`; `records/` may import it |
| `models/` | The model call (`llm.ts`, the one entry: `askOnce`, `PROVIDERS`) and its providers: [its parts](../apps/server/src/models/README.md) |
| `voice-server/` | Life's client of the voice server's REST contract, and Life's local index of its conversations: [its parts, in order](../apps/server/src/voice-server/README.md) |
| `phone-push/` | What Life sends to the owner's phone through the voice server: [its parts](../apps/server/src/phone-push/README.md) |
| `sources/` | One reader per outside store, and the source contract (`shared/contract.ts`): [its parts, and how to add one](../apps/server/src/sources/README.md) |
| `todo-list/` | The to-do list contract (`TodoListBackend`) and its two backends: [its parts, in order](../apps/server/src/todo-list/README.md) |
| `payments/` | The payments contract (`PaymentsBackend`: its payments, its last sync, its terms) and its one backend, his `money` CLI |
| `memory/` | The pipeline and its reads, one folder per job: [its parts, in order](../apps/server/src/memory/README.md). Matters are stored in the matter log (`memory/matter-log.jsonl`), written through `matter-writer.ts` and indexed by `matter-index.ts` |
| `personal/` | The add-ons' code (`docs/glossary.md`, "add-on"): personas, histories and the person read's parts they supply (`person-parts.ts`, with `readPerson`, the person read as the connector and the command give it). Imports `memory/`; `memory/` never imports it, so the core runs with every add-on off |
| `events/` | What wakes an agent: the events (MCP's Events extension, `events.ts`), the event channels (`event-channels.ts`) and their poll (`channel-events-poll.ts`), ended calls, the one matcher (`event-match.ts`) and the wait filters' checks. Imports `memory/` and below, never `host/` or `agent-service/` |
| `agent-service-reads/` | The agent service store's schema (`agent-service-schema.ts`) and reads, never a write to it: `readAgentServiceStore` (`agent-service-read.ts`), whether its columns are `SCHEMA`'s (`agent-service-shape.ts`), a move's (`move-read.ts`), what each wake event means (`wake-policy.ts`), his thread's entries, waiting asks and quiet lines (`thread-reads.ts`), an agent's turns, events and matters as read now (`agent-reads.ts`), turns for spending (`agent-service-turn-reads.ts`) and the bytes of his ask files beside it (`ask-files.ts`); work on a copy of the store, never the live one: a restore's staged copy (`store-copies.ts`). Imports `events/` and what `host/` may; only the agent service writes the store; no SQL in `host/` or `events/` names an agent service table (`scripts/gates/imports.test.ts`) |
| `host/` | What runs, and the only layer that knows which host it is on, one folder per job: [its parts, in order](../apps/server/src/host/README.md) |
| `agent-service/` | The agent service, which starts and wakes the owner's registered agents: [its parts, in order](../apps/server/src/agent-service/README.md) |
| `test-data/` | The made-up data tests read, and the fixtures and harnesses tests share (`connector/`: the connector's). No production file imports it, nor names a file as a fixture, fake or harness outside it (`scripts/gates/imports.test.ts`) |

What the checks refuse is in [the locks](#the-locks). A capability's contract has its own `contract.ts`. The layers are
folders, not packages: a folder becomes a package only when a second app imports it.

Voice's server keeps pure policy in `shared/`, table-family reads and transitions in `store/`, and orchestration in its stage folders. Routes validate and map responses without SQL or provider fetches. `services.ts` composes the stages. Root wiring passes worker entry URLs into the stages because the compiled executable resolves every bundled module from that directory. The designs app has its own zone and imports no runtime zone. Search's derived people links are maintained with its passages, and paid-job changes use one send compare-and-set in the job store.

`core/` is shared with the voice server: `CORE_USED_BY_VOICE` in `scripts/gates/layer-homes.test.ts` lists its transitive runtime imports. Development scripts have a separate inventory and cannot widen that runtime surface. The shared runtime core imports no Life paths, settings or startup code.
The reasons are in the [architecture plan](plans/2026-10-22-architecture.md).

Each source family has one door, the file that holds its descriptor, and only the source list opens it. The rest of
Life asks a source what it can do. What differs between a Mac and a Windows PC is asked the same way: each host answers
the same list of capabilities, and a missing answer does not compile. Life's processes are one table: the lock, the log,
the activity screen and the resource samples all read it. A table with a missing line does not compile either.

The small capability folders (`payments/`, `todo-list/`, `personal/`) keep their distinct
contracts and dependency zones. `agent-service-reads/` stays separate from `agent-service/store/`: host reads it without importing
the dispatcher or writable store. `tools/` keeps the entrypoints people and agents run; `scripts/` keeps their implementation, gates and dev scripts.

Built-in connectors ship inside Life behind their contracts (`SOURCES`, `todo-list/`, `payments/`), and an install
turns on the ones it wants in its settings. Beyond built-ins, owners can also install local plugins under
`$LIFE_STATE_DIR/plugins` (`apps/server/src/plugins/`, [Plugins guide](use/plugins.md)). Plugins run out-of-process
over stdio JSON-RPC 2.0 (with scrubbed env, per-call timeouts, crash backoff, and phone approval cards on
install/enable) and plug into `payments`, `source` (+ async `sync()`), read-only MCP `tools`, and read-only card-gated
`actions.propose` without touching Life's core memory or write allowlists.

The repo around it is a Bun workspace:

| Path | What it holds |
| --- | --- |
| `apps/server` | The code above, with its runtime dependencies. The helper (`scripts/packaging/helper.ts`) compiles it for Life.app |
| `apps/mac` | Life.app ([its README](../apps/mac/README.md)) |
| `apps/claude-plugin` | The Life plugin for his Claude app: Life's connector and the skills Life ships to it (`skills/`). Self-contained: Claude Code runs a copy of it, so it imports nothing outside its folder |
| `apps/design` | The designs app over `docs/design` (`bun run design`) |
| `apps/ios`, `apps/android` | Life's first-class phone apps: iOS (with Watch, widgets, Kit and LifeWire) and Android (with Wear OS). Android has its own hosted run (`.github/workflows/android.yml`) |
| `apps/voice-server`, `apps/voice-identity` | The pendant pipeline’s server and optional speech service ([pipeline rules](../apps/voice-server/AGENTS.md)) |
| `packages/` | `voice-db/`: Voice’s database schema, migrations and connection (`@voice/db`) |
| `fixtures/` | Shared made-up wire, audio and phone fixtures |
| `examples/` | Runnable example plugins ([`examples/plugins/github/`](../examples/plugins/github/README.md)) showing the stdio JSON-RPC 2.0 plugin contract end-to-end |
| `apps/push-relay` | The push relay on Fly (`life-push`): holds the app's APNs key and Google's sending key, and forwards an install's ids-only pushes to Apple, an Android phone's to Google (`fcm-request.ts`); its wire is `apps/push-relay/WIRE.md`. Also the home of the `Push` schema (`push.ts`) and the APNs request (`apns-request.ts`) that Life and the voice server import as `@life/push-relay/push` and `@life/push-relay/apns-request`, the only two it exports (`scripts/gates/relay-wire.test.ts`). Self-contained: it imports nothing outside its folder (deploy steps in `fly.toml`) |
| `apps/web-relay` | The web relay on Fly: each install's web address (`<name>.hostedbyme.app`), routed by SNI to the Mac over iroh, TLS unopened; HTTP-01 challenges on port 80; sign-up proved by iPhone App Attest or Android hardware-backed Key Attestation; a CAA record per name naming the Mac's own ACME account. What it holds open (sign-up connections, visitors, writes, challenge asks) is counted per key and in all by one `slotsOf`, the idlest closed first at the total; its wire's shapes are `wire.ts`, its only export, which the Mac's `web-address.ts` reads. Self-contained: it imports nothing of the server (deploy steps in `fly.toml`, rollback `tools/relay-rollback.sh`) |
| `apps/landing` | Static landing and privacy pages served at `hostedbyme.app` (`index.html`, `privacy/index.html`) |
| `apps/windows-screen` | `life-screen` on Windows (Rust, built into the Windows package): his PC's screen on his phone and his hands on it, with the Mac helper's frames and lines ([its README](../apps/windows-screen/README.md)) |
| `tools/` | The builders' shell tools on his Mac (`heavy.sh`, one heavy job at a time on his Mac, and `heavy-guard.pl`, the hook that refuses one outside it; `build-and-swap.sh` and `swap-life.sh`, Life.app rebuilt from main and swapped with rollback; `release-main.sh`, the LaunchAgents that release main's merges to his Mac app and relays, and to his phone, and keep main's Linux tests running, its pure parts in `release-targets.zsh`; `sweep.sh`) |
| `scripts/` | One folder per kind, none at the root: `packaging/` (the helper, the app, Windows, the bundled tools), `release/`, `gates/` (the check and its gates), `gen/` (generated docs and Swift), `evals/`, `bench/`, `e2e/`, `doors/` (the merge and close doors), `shared/`, `voice/` (Voice tools). Outside the zones; they import the server as the workspace package `@life/server/src/…` |
| `prompts/`, `assets/` | The model prompts and what the pages, the app and the email show (Life's type, DM Sans, in `assets/fonts` for every app) (`LIFE_CODE_DIR`, `docs/operations.md`) |
| `rules/` | Life's own `bun lint` rules and fixtures (`rules/lint/`), Fallow effect/import/export policies (`rules/fallow/`), Swift ast-grep syntax rules and rejection fixtures (`sgconfig.yml`); gate and probe coverage is in `docs/health/gates.md` |
| `plan/` | Dated implementation plans, decisions and verification results retained with the code |
| `openspec/` | Product journeys with source and test references |
| `docs-site/` | The public docs at `hostedbyme.app/docs`: how to use Life and how it works ([how to write and publish them](STYLE.md)) |
| `docs/` | The docs this table sits in: plans, handoffs, designs, how-tos |
| `licenses/` | The licence of vendored code; a font's is kept in its app or folder |
| `derived/` | Generated, gitignored: a checkout's state |
| root | `package.json` (the workspace and its version catalog), `bun.lock`, `tsconfig.json`, `oxlint.config.ts` and `oxfmt.config.ts` (`bun lint` and `bun fmt`), `.fallowrc.json` (the zones), `sgconfig.yml` (Swift AST rules), `bunfig.toml` (a hoisted install, for Codex's binary), `skills-lock.json` (the skills CLI's lock of the skills in `.claude/skills`), `.work-on-code.json`, `AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md`, `README.md`, `PRIVACYANDSECURITY.md`, `SECURITY.md`, `LICENSE`, `NOTICE` |
| root dotfiles | `.claude` (rules, skills, agents and settings), `.githooks` (outgoing content and main admission), `.github` (release and synthetic workflows), `.env.example`, `.git-blame-ignore-revs` (the formatting commit `git blame` skips), `.gitattributes`, `.gitignore`, `.swift-format` (the Swift formatter's one config), `.swiftlint.yml` (semantic Swift lint), `.periphery.yml` (build-backed Swift unused-code scan) |

Query-plan fixtures explain disposable-store reads and single-statement writes. Exceptions for existing scans and
correlated subqueries are named by reader, with exact counts. Native schemas are shared with their reader tests;
archive schemas use their production openers. Source fixtures match the registry's SQLite readers one-to-one.

Suites run on [hosted CI](../CONTRIBUTING.md#what-you-can-run), and in full on promotion.

Messaging's phone stores own their reads: `ChatListStore` joins page-one reads of the same shape, independently of
its callers' tasks; `MessagingStore` prefetches the top six newest chat pages sequentially into memory without read
marks. A held or prefetched page shows at once on open, then a whole read lands into it by message id (one erased since goes;
nothing in common replaces it). An open page holds every page it read; a moment after it closes only its newest stays.
At the newest its foot stays in view as it grows; above, what he reads stays still (`ChatPageStore.isAtNewest`);
an earlier page is read only within a screen of the top, never under his finger, and the message he reads stays where it is as it goes in
(`ScrollPlace`: the offset moves by what was added in the same layout, so a fling keeps its speed). Opening a page leaves list refreshes to the held poll while it runs.
Each chat is read by its enabled receipt act, which also records Life's read point, or by the marks writer, never both.
`LifeToken` caches Keychain credentials in process, invalidated on save, clear and a 401 reload.
Only list page one persists, through encrypted `ReadCache`, protected with complete file protection and excluded
from backup. Its key derives from the install's Keychain secret and pairing; pairing changes, edit/marks/reread facts
and local hides clear it. Chat-file
HTTP responses use a separate memory-only URLCache, cleared on edit, marks and reread facts and a local hide.

The to-do reader folds only newly appended ledger lines. It keeps each backend's linked items, unresolved adds
and newest Life write in a process-local projection; a replaced ledger starts the fold again.

## The locks

Each row is something a check refuses. Main may be red, but production waits until they all pass
([how code moves](workflow.md)). Run one test alone with `bun test <file>`.

| Refused | The check | To change it on purpose |
| --- | --- | --- |
| A layer or folder importing one that comes after it | `bun run check:fallow` | Move the shared part lower. Else edit `scripts/gen/fallowrc.ts`, run it, and give the new allowance a dated row in `scripts/gates/exemptions.json` |
| In `memory/` and `host/`, a folder outside the one order, or any exception to it | `scripts/gates/layer-homes.test.ts` | Edit `scripts/gen/folder-order.ts`, then run `bun scripts/gen/fallowrc.ts`. There is no exception to add |
| Files that import each other in a circle | `scripts/gates/zones-and-cycles.test.ts` | Move what they share into a third file |
| A folder's page that misses a folder, breaks the order or names a file that is gone; a dead link in the README, the docs index or this page | `scripts/gates/folder-pages.test.ts` | Correct the page |
| Life using the voice server's code instead of its API | `scripts/gates/zones-and-cycles.test.ts` | Add the field to the API |
| The voice server using more of Life than its list, or another door to the models | `scripts/gates/layer-homes.test.ts` | Add the `core/` file to `CORE_USED_BY_VOICE` |
| SQL in a voice route, or a table read outside its store | `scripts/gates/voice-zones.test.ts` | Move the query to `store/` |
| A source family opened by anything but the source list, or one of its inner files used from another layer | `scripts/gates/surfaces.test.ts` | Put what you need on its descriptor. Else name the file in `PUBLIC_SERVICE_REASONS`, with why. A new family names its door in `SOURCE_DOORS` |
| Another layer using a file of `host/`, `memory/` or `voice-server/` that is not listed as open, or a listed file nobody uses | `scripts/gates/surfaces.test.ts` | Add or remove its line in `scripts/gates/public-surface.json` |
| A query on Life's voice tables from outside `voice-server/` | `bun run check:fallow` (zone `voice-server-db`), `scripts/gates/surfaces.test.ts` | Write it as a function in `voice-server/` |
| An answer's act with no limit, steps, outcome, refusal or handler | the type check (`OWNER_ANSWER_ACTS`) | Fill in its line in each table |
| A to-do list app that doesn't say where it runs or how it is made | the type check (`core/outputs.ts`, `todo-list/backend.ts`) | Add its line and its case |
| Anything but `changeTodoItem` using an export that can write the to-do list, or a new export of `todo-list/backend.ts` nobody listed as reading or writing | `scripts/gates/todo-list-writers.test.ts` | The owner decides who writes; list a new reading export |
| A host keeping a `life` command running that is not in the table, or a process with a field missing | the type check (`core/life-processes.ts`) | Add its row |
| A new file asking which system Life runs on | `scripts/gates/platform-questions.test.ts` | Ask for a capability of `HostPlatform`; add one if none fits, and both hosts must answer it |
| A shared view of the iPhone app naming a feature's type | `scripts/gates/ios-folders.test.ts` | Pass the view a value, or move it to the feature's folder |
| A folder of the iPhone app using another that is not on its list, or a listed one it no longer uses | `scripts/gates/ios-folders.test.ts` | Edit its line in `scripts/gates/ios-folder-references.json` |
| A view of the iPhone app reading a store through `LifeStore` (`life.cards`) | `scripts/gates/ios-life-store.test.ts` | Take the store from the environment: `@Environment(ThreadRequests.self)` |
| A word the server sends that the iPhone app would not know | `scripts/gates/swift-enums.test.ts`, `apps/server/src/agent-service/server-enums.test.ts` | Add the word to the phone's enum |
| A provider used from outside `models/` | `scripts/gates/provider-imports.test.ts` | Go through `llm.ts` or `runtime-auth.ts` |
| A model called from a file nobody listed | `scripts/gates/imports.test.ts` | Add it to `MODEL_CALL_FILES` |
| T3's files used from outside `runtimes/` | `scripts/gates/model-runtime-boundaries.test.ts` | Name the file in `T3_ENTRIES` |
| Anything importing the agent service, or its tables written outside `agent-service/store/` | `scripts/gates/imports.test.ts`, `scripts/gates/zones-and-cycles.test.ts` | Read through `agent-service-reads/` |
| A request to the agents' port answered without checking who asks | `apps/server/src/agent-service/agent-tool-port.test.ts` | Nothing to change: each handler checks first |
| An event queued without saying how it wakes an agent | the type check, `apps/server/src/agent-service/wakes/wake-policy.test.ts` | Add its row to `wake-policy.ts` and its answers to the test |
| A memory file written by anything but its named writer | `scripts/gates/memory-writers.test.ts` | Change `scripts/gates/memory-writers.json`; the table in `.claude/rules/memory.md` is generated from it |
| A message sent by a new path | `scripts/gates/imports.test.ts`, `scripts/gates/fallow-policy.test.ts` | The owner decides. Start at `.claude/rules/acts-and-sends.md` |
| Data going to a service `docs/SECURITY.md` does not name | `scripts/gates/what-leaves.test.ts` | The owner decides, then `docs/SECURITY.md` says so in the same change |
| Test data or fakes in code that ships, or one of the relays or the Claude plugin using the server's code | `scripts/gates/imports.test.ts`, `scripts/gates/plugin-boundary.test.ts` | Nothing to change |
| Whole histories read in a new place | `scripts/gates/whole-reads.test.ts` | Read a range |
| A rule that names a file or folder that is gone | `scripts/gates/dead-config.test.ts` | Correct the path |

Lists of old exceptions only get shorter: a new row or a higher count is refused where a change lands
(`scripts/gates/baselines.ts`). After moving files, `bun scripts/gates/moved-rules.ts` lists the rules each one kept, gained
or lost.

One gap is known: `apps/voice-server/src/wake/` has no zone, so nothing checks what it imports. Giving it one takes four
rows in `scripts/gates/exemptions.json`, for the zones that already use it.

## The app

`Life.app` (`apps/mac/`, SwiftUI) is how Life is installed. It runs the compiled helper (`scripts/packaging/helper.ts`): the
helper commands `life app` lists as supervised kept running, the nightly every 30 minutes, data and state under
`~/Library/Application Support/Life`, secrets as the files `SECRETS` names there (`core/secret.ts`). The app never reads
Life's files: it asks the helper (`app`, `computer`, `settings`, `init`, `ai`, `backup start`, `pair`, `sign-in`), so their
shape lives in one place. It starts Life at launch. Sparkle checks the latest signed release on request or hourly while `updateChecks` is on.
With `updateDownloads` on, the app downloads the offered release before he chooses; installing always waits for his choice.
The supervisor applies changes from the helper’s `app` answer. A manual check works even if the helper cannot start.
The pure `Wire` and `LifeWire` modules live in `apps/ios/LifeWire`, shared by the Mac and phone packages.
They have no external dependencies and support macOS 14 independently of the phone runtime's Kit package.

It is in the Dock and in the menu bar. A person's launch opens its window: setup until its last page, then the
[computer overview](glossary.md). A machine's launch (login, an update, a swap, a recovery) never opens one
(`LaunchOrigin.swift`), and says so: `--by-machine` from a script, a mark left before Sparkle installs, macOS's own login
event. The window reads `/status/overview` every 5 seconds while it can be seen and nothing once closed. Closing it leaves
Life running. Never sleep is lifted only when the owner quits Life from its menu, Cmd-Q or the Dock (`Quitting.swift`),
never by a script, an update or a restart.

At most one Life runs on a user's data, whichever copy is opened (`OneLife.swift`, `RunningLife.swift`). The running one
holds a kernel lock on `app.lock` in Life's folder (beside it once that folder is encrypted), freed however it ends. A later launch asks it to come forward, passes
its `life-setup://` link on and quits, before it touches a job, the login item or a helper. While the running one quits,
the later launch waits and then runs. One that gives no answer for 20 seconds (it hangs, or an update replaced its app and
it did not quit) is ended with its helpers. A lock that can't be had never stops Life. Before
any of this, `--version` prints the version, and a `--` word Life doesn't know (`LaunchArgument`) ends it. On Windows a second
start opens the running supervisor's page and leaves (`activateExistingSupervisor`).

Its menu bar and windows are native SwiftUI, reading the integrations and running local messaging bridge sign-ins
against the gateway's local port (`apps/server/src/host/http/status-reads.ts` on `LOCAL_PORT` (`connector-http.ts`), behind loopback
`Host` checks, no-`Origin` rejection, and its local key (`keyRefusal`, `local-key.ts`; `LIFE_STATE_DIR/local.key`, mode 600);
no tunnel ever points there): `docs/status-reads.md`.

The app shows no agents list or role names; agent health lives only in Settings' diagnostics (`docs/product.md`).

Setup retains an explicitly opened page even when configured, until navigation or close. The server page catalog is pinned against Swift and Windows setup; Windows links share `setupPageUrlOf`.

## The Windows host

Windows and macOS are first-class hosts. They share the memory, connector and setup catalog. Each host runs
its own supervisor and presents the controls its operating system supports. See [Windows setup](use/windows.md)
for the current pilot’s available integrations, speech options and update steps.

`life.exe` (`apps/server/src/host/windows/`, built by `scripts/packaging/windows.ts`, packed by Velopack's `vpk` as the app `LifeApp`)
is the Windows app: started with no command it is the supervisor, its twin of Life.app's `Supervisor.swift`. It runs the
same helper commands as the Mac app (`life app` names them), keeps them running with the nightly on its interval, and
shows the tray (`tray.ps1`) where the Mac has a menu bar. The watcher's resource sample reads the tree under the supervisor in its
own process (`resource-windows.ts`), starting nothing. Setup is a page it serves on `127.0.0.1` behind the local key
(`setup-server.ts`), opened in the browser; its compiled exe runs with no environment set, taking its code from the resources
folder beside it (`core/paths.ts`), and everything it writes of its own — data, state, logs, the tray's script and icons,
setup's address — under `%LOCALAPPDATA%\Life`, never the roaming AppData other apps share, nor the `LifeApp` folder
Velopack installed it in. Windows uses the same encrypted phone link as macOS when the native iroh module
loads. Checking the module creates no identity. Only the pairing command requests a key. Builds without the
module still need a reachable HTTPS origin. In a build configured with a release feed, Velopack handles updates without its SDK. `life.exe` reads the release's
`releases.win.json` (including optional plain-text `ReleaseNotes`), prompts via the native tray for **Update** or
**Later**, downloads and verifies the package only after acceptance for that version, and hands it to `Update.exe` once
idle (`host/windows/update.ts`).

The messaging bridges and their homeserver are one background job on a Mac, which outlives Life; a
watcher job (`watch.bridges`) loads it again within seconds when launchd no longer has it. Only Life.app's helper may start,
stop or replace this Mac's jobs, never a test or a checkout's command (`host/platform/launchd-mac.ts`). On Windows the supervisor
keeps the [bridge runner](glossary.md) (`life bridge run`) instead, so they stop with Life. The runner puts itself in a
job object of its own: killed alone, it takes its programs with it and never leaves a second set. Windows won't replace a running
program, so the runner copies each packaged bridge before it starts any. Whoever changes a bridge asks for a restart with
the [restart stamp](glossary.md), one of the supervisor's fingerprints.

## Pages

Life serves no web pages but the ones he publishes (`GET /p/<token>`, `host/http/artifact-routes.ts`) and Windows' setup
(below). The gateway's server serves those pages, the connector, its issuer and the brand, and none of the owner's
data before a token. Every route is a Hono app; `server.ts` mounts one app per port and `Bun.serve` only listens. The web
app and the legacy portrait (`/me`) were removed on 8 Nov 2026; the server version will build what it needs.

One window on a page: on Windows, setup (`host/windows/setup-server.ts`, a Hono app) serves its own page from inside
`life.exe`, on `127.0.0.1` alone, every call but the page's files behind the local key and its own origin and `Host`
checked (the owner's ruling of 28 Nov 2026). It reads `life app`, the settings and the integrations in its own process,
and runs setup's allowlisted commands (`children.ts` starts them); nothing else of Life serves a page.
Its second page is Life's window there, the [computer overview](glossary.md) (`/overview`, `host/windows/overview/`), which
the tray's Open Life opens: the gateway's answer passed on, drawn by the page, its buttons run by the server. Nothing opens
it at login, after an update or a restart. A backup key he hasn't saved comes first: while the window can be seen, one that
is made sends its tab to setup's Backup page.

The phone's component gallery (Settings → Computer → Connection and setup → Developer) and named screenshot routes share one registry of made-up samples.
The gallery ships its answer-block metadata from the server's catalog and model guide without a runtime server call.

His own phone apps (iOS and Android) read Life as a client of the connector, never through a second API: paired like any
app (`bun life pair`, OAuth with PKCE), they call `/mcp`'s tools at the connector's origin (through the
Mac link) and read the same answers the
models read. The reads an app shows (`read_matters`, `read_matter`, `read_pending_owner_requests`, `read_registered_agents`) answer
in JSON, sent once as text; it acts through the same tools (`answer_request_for_owner`, `change_registered_agent`,
`correct_memory`, `change_todo_item`).

- **The Mac link** (`mac-link.ts`) checks the pairing code and link secret on `life/pair/1`. Sign-in binds
  the app's endpoint ids to its grant. Each `life/1` stream must pass link admission before its HTTP request
  reaches the connector's public port. Revoking the pairing removes those ids and ends the grant.
- **Voice** (`/voice/*`) uses the same admission on the Mac link and web address. The connector checks the
  Life access token, live grant and phone claim on every request. Revocation blocks that phone's next request.
  An admitted request may finish, including a long poll of up to 60 seconds. `voice-forward.ts` strips
  `/voice`, blocks the map page and replaces the bearer with the host-only `voiceProxyToken` for the managed
  loopback server alone. The server checks its hash against `DEVICE_TOKEN_HASH` and enforces the `DEVICE`
  route list. The connector streams requests and responses. The voice server enforces its own upload limits.
- **The brand** (`apps/server/src/host/http/server.ts`: `/docs/brand.md`, `/assets/brand/tokens.css` and the files they link), open to all: Life's
  own files, nothing of the owner's, for his agent to style what it makes for him.

Everything Life shows follows Life's brand, one source in `assets/brand/tokens.css`: where each surface takes it is
`docs/brand.md`.

Messaging reads keep voice-note duration with the hearing in `FileEntry`; the chat page reads that ledger and never calls the voice server. A card stamps each recent chat message's source id; its card reads share `host/open-requests/owner-request-chat-files.ts` to mint sealed chat-file tokens after version checks (`read_pending_owner_requests`, `read_matter`, `read_life_conversation`), and `/chat-files` rechecks the source and deletions when opened. Neither a token nor an attachment path is written back into the card.

The permissions helper checks and requests Life's permission to control Messages before the iMessage live test. Its silent status and explicit ask use Apple's Automation API; bun never requests that grant itself.
