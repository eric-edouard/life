# The helper for each job

Reference: the existing helper for each need in the server. Search this page before adding a helper. One way to do each thing: [`.claude/rules/one-way.md`](../.claude/rules/one-way.md).

## In `core/`

| Need | Helper | File |
| --- | --- | --- |
| Byte stream line by line | `linesFrom` | `core/line-stream.ts` |
| Keys with highest scores; newest within cap; size-based batching | `topKeys`, `newestWithin`, `packed` | `core/lists.ts` |
| Atomic whole-file rewrites | `writeWhole` | `core/files.ts` |
| Refuse outward acts in a replay copy; record intents | `refuseOutwardInCopy`, `recordIntent` | `core/replay.ts` |
| Run a job on file change (debounced watch, no fast polling) | `onFileChange`, `fileAt` | `core/file-trigger.ts` |
| Normalize a caught value to `Error` | `thrownErrorOf` | `core/thrown-error.ts` |
| Structured log lines (Life & Voice) and error formatting | `log`, `record`, `logWriter`, `errorOf`, `fromModel` | `core/log.ts`, `core/log-line.ts` |
| Current time (never `Date.now()`), durations, ISO stamps, calendar days | `clock`, `MIN`, `HOUR`, `DAY`, `iso`, `daysBefore` | `apps/server/src/core/clock.ts` |
| Read/append JSONL and line files (cursor folds, reverse reads) | `readAppended`, `readLogSince`, `rowsOf`, `readLines`, `readLinesReverse`, `openProjection`, `syncFile`, `syncFolder` | `core/jsonl.ts`, `core/file-lines.ts`, `memory/store/projection.ts` |
| Decode JSONL lines (strict by default; lenient only for legacy queues) | `parseJsonlLine`, `parseJsonlLines`, `parseLenientJsonlLines` | `core/jsonl.ts` |
| Character-to-token ceiling | `CHARS_PER_TOKEN` | `core/engine.ts` |
| Text embeddings for semantic search (Life & Voice) | embedder config & client | `apps/server/src/core/embedder.ts` |
| Reciprocal rank fusion (semantic + lexical) | `fuse` | `apps/server/src/core/fusion.ts` |
| Google CLI (`gog`) and account sign-in | `gogCall`, `readGoogleAccounts`, `connectGoogle` | `core/gog.ts`, `host/setup/connect-google.ts` |
| Run ahead of, or behind, the Mac's other work (never `nice`: macOS ignores it) | `runAheadOfOtherWork`, `behindOtherWork` | `core/platform.ts` |
| Spawn external processes | process runner | `apps/server/src/core/proc.ts` |
| Run Windows PowerShell safely (built-in copy/modules only) | `powershellCommandOf`, `WINDOWS_POWERSHELL`, `WINDOWS_MODULES_ONLY` | `core/windows-powershell.ts` |
| Serialize overlapping calls (in-process or cross-process) | `oneAtATime`, `oneAtATimeAcross` | `core/lock.ts` |
| Open SQLite (writable WAL, read-only, kept handle per process) | `openWritable`, `openReadOnly`, `readOnlyKept`, `readStoreStamp`, `withReadOnlyDb` | `apps/server/src/core/sqlite.ts`, `sources/shared/chat-reads.ts` |
| Retain immutable file reads by stamp | `keptReader`, `keptOver` | `core/file-read-cache.ts`, `core/file-stamp.ts` |
| Check macOS Full Disk Access before touching protected paths | `hasFullDiskAccessFor`, `fullDiskErrorOf`, `unreadable`, `FULL_DISK` | `apps/server/src/core/file-access.ts` |
| Slash-normalized paths and tracked repo files | `slashed`, `repoFiles` | `apps/server/src/core/platform.ts`, `apps/server/src/core/git.ts` |
| Typed refusals (`notDone`, `notAsked`, `notSent`, `mayHaveGone`, …) | `refusalKindOf`, `refusalOfWords`, `refusalWordsOf` | `core/refused.ts` |
| Write/locate secret files (kept out of exports) | `writeSecret`, `secretIn`, `SECRETS` | `core/secret.ts` |
| Check whether an output is enabled | `isOn`, `off` | `apps/server/src/core/outputs.ts` |
| Strip non-digits from a phone handle | `digitsOf` | `core/phone-digits.ts` |
| Bounded LRU cache for reads and JSONL folds | `BoundedCache`, `cached`, `FOLDS_BYTES_MAX`, `readAppendedMatching` | `core/cached.ts`, `core/jsonl.ts` |
| macOS vs Windows platform differences | platform helpers, `macOnly` | `apps/server/src/core/platform.ts` |

## In `records/`

| Need | Helper | File |
| --- | --- | --- |
| Matter state & event log (`MatterNow`, `MatterEvent`) | `readMatterById`, `readUnmergedMatters`, `appendMatterEvent`, `projectMatterEvents`, `uncarriedOpenMattersOf` | `records/matter-event.ts`, `memory/matters/matter-index-reads.ts`, `memory/matters/matter-writer.ts` |
| Cross-source event key and messages grouped by chat | `eventKey`, `chatGroups` | `records/source.ts` |
| Importance thresholds | `SEARCHABLE_AT`, `KEEP_AT`, `TOP_AT` | `records/unit.ts` |
| Parse directory entries, frontmatter, and `me.md` | `parseOwnerEntry`, `parseFrontmatter`, `parseOwnerText`, `ownerSection` | `records/people-file.ts`, `core/markdown-frontmatter.ts`, `records/owner-text.ts` |

## In `models/`

| Need | Helper | File |
| --- | --- | --- |
| Check whether the owner's model provider is reachable | `isModelProviderReachable` | `models/llm.ts` |
| Provider registry and batched model calls | `PROVIDERS`, `inBatches` | `models/llm.ts`, `models/providers/`, `memory/runs/run.ts` |

## In `sources/`

| Need | Helper | File |
| --- | --- | --- |
| Exact-thread deep link to a chat's original app | `Descriptor.chatOpenOf`, `ChatOpenFacts` | `sources/shared/contract.ts`, `sources/shared/networks.ts` |
| Bridged messaging networks, homeserver rooms, sign-in & lifecycle | `NETWORKS`, `readHomeserverRooms`, `copyBridged`, `asReadOf`, `healBridges`, `RUN_BRIDGES` | `sources/shared/networks.ts`, `sources/matrix/matrix-homeserver.ts`, `sources/bridges/bridged-copy.ts`, `sources/bridges/bridged-reads.ts`, `host/bridges/bridges.ts`, `host/bridges/network-sign-in.ts` |
| Matrix-shaped chat archives and bridged source descriptors | `matrixArchive`, `SHOWN_VERSIONS`, `LATEST_VERSIONS`, `bridgedSource` | `sources/archive/archive-store.ts`, `sources/archive/archived.ts`, `sources/bridges/bridged.ts` |

## In `todo-list/`

| Need | Helper | File |
| --- | --- | --- |
| Reminders / Google Tasks backend (never call `life-eventkit reminders` or `gog tasks` directly) | `backend()` | `apps/server/src/todo-list/backend.ts` |

## In `payments/`

| Need | Helper | File |
| --- | --- | --- |
| Payments backend (never call `money` directly) | `payments()` | `apps/server/src/payments/backend.ts` |
| Payment sync freshness and health | `readSync`, `readPayments` | `payments/contract.ts`, `host/integrations/integrations.ts` |

## In `memory/`

| Need | Helper | File |
| --- | --- | --- |
| Language name to ISO code | `languageCodeOf` | `memory/identity/languages.ts` |
| Owner's stored communication styles | `styleForChat`, `communicationStylesOf` | `memory/communication-styles/communication-style-read.ts` |
| Draft messages in send order | `bubblesOf` | `memory/asks/draft.ts` |
| Typed card request | `typedRequestOf` | `memory/owner-requests/request-submission.ts` |
| Indexed open/unmerged matters | `readOpenMatters`, `readUnmergedMatters`, `readMatterById` | `memory/matters/matter-index-reads.ts` |
| Resolve matter from step/matter refs | `matterOfSteps`, `matterFinderOf` | `memory/matters/matter-steps.ts` |
| Matter goal and next step | `GoalText`, `NextStep`, `nextStepNow` | `records/matter.ts`, `memory/matters/matters.ts` |
| Unattended matter dispatch authorization | `isMatterAuthorizedForUnattendedWork`, `automaticAssignmentBlockOf`, `isHeldOf` | `memory/matters/matter-subject.ts`, `agent-service/wakes/wake-due.ts`, `memory/needs-owner/matter-list.ts`, `memory/matters/held-matters.ts` |
| Choose worker agent for a matter | `selectWorkerOf`, `agentForMatterOf` | `memory/matters/held-matters.ts`, `memory/needs-owner/matter-list.ts` |
| Check whether an agent holds a matter | `isHeldOf`, `heldStampOf`, `HOLD_DAYS`, `MATTER_OVER_OUTCOME` | `memory/matters/held-matters.ts`, `agent-service-reads/agent-service-read.ts` |
| Matter importance and project membership | `MatterView.important`, `projectMatter`, `withOverridesOf`, `rankedItems`, `rankedMattersOf`, `MatterView.projects`, `projectOf` | `memory/matters/matters.ts`, `memory/lookups/open-items.ts`, `memory/lookups/read-open-items.ts`, `memory/pages/situation-parts.ts` |
| Matter and ask Lucide icons | `iconNow`, `readIconPicks`, `pickIcons`, `withIconPicks` | `memory/ledger/icon-picks.ts`, `memory/ledger/pick-icons.ts` |
| Matter lifecycle (open, closing, reviewable, awaiting owner) | `isOpenMatter`, `isClosingMatter`, `isEligibleForMatterReview`, `isAwaitingHisWord`, `readMatterBook` | `memory/matters/matter-events.ts`, `memory/matters/matter-steps.ts`, `memory/matters/matters.ts` |
| Matter chronological thread (cited messages, calls, voice, events) | `readMatterThread`, `readMessageById` | `memory/reads/matter-thread.ts` |
| Observation status (hidden, gone, replaced, retired) and new-since | `observationStatusOf`, `readObservationsNewSince` | `memory/corrections/status-folds.ts`, `memory/index/observations-new-since.ts` |
| Person, matter, or project situation page (night-written) | `situationPartsOf`, `situationPartsNow` | `memory/pages/situation-parts.ts`, `situations.ts`, `project-situations.ts` |
| Who has a page, personal closeness, and 1:1 chats | `pagedNow`, `personallyClose`, `directChats`, `directOf` | `closeness.ts` |
| Normalize person/project names (read-time vs stored) | `nameKey`, `normalize` | `memory/identity/unit-names.ts` |
| Resolve names, handles, contacts, WhatsApp `@lid`, and voice IDs | `readPeople`, `meant`, `readingOf`, `writtenContactKeyOf`, `foldsOf`, `voicePersonOf`, `readVoiceNames`, `voiceIdOf`, `readWhatsappLidPhones` | `memory/people/read-people.ts`, `memory/people/who.ts`, `memory/people/contact-people.ts`, `memory/people/name-reading.ts`, `memory/people/voice-guesses.ts`, `sources/whatsapp/whatsapp.ts` |
| Person directory/Contacts details and birthday | `detailsOf` | `memory/people/details.ts` |
| Owner-request card parts, rules, validation, and `life:` refs | `needLineOf`, `Ask`, `OwnerRequestSubmission`, `OWNER_REQUEST_RULES`, `parseRef`, `findRef` | `memory/asks/needs.ts`, `memory/owner-requests/request-submission.ts`, `memory/owner-requests/owner-request-pages.ts`, `memory/owner-requests/owner-request-problems.ts`, `memory/refs/refs.ts`, `memory/lookups/find-refs.ts` |
| Parse monetary amounts, IBANs, and payment app | `parseAmount`, `parseIban`, `needsShownOf`, `withPayeeAccountsOf` | `memory/asks/needs.ts`, `core/redact.ts`, `memory/needs-owner/your-move.ts` |
| Arrival matter observation and wake routing | `runMatterArrival`, `arrivalsDue`, `matterConfirmedUnitIds`, `routeMatterWakes`, `recordMatterDelivered` | `memory/observer/matter-arrival.ts`, `memory/observer/matter-observer.ts`, `memory/units/matter-confirmed-units.ts`, `host/matters/exact-alerts.ts`, `agent-service/wakes/arrival-route.ts` |
| Agent questions to the owner | `submitOwnerRequest`, `answerSubmittedRequest`, `agentQuestionsNow`, `readRequestsForOwner` | `memory/needs-owner/submit-owner-request.ts`, `memory/owner-requests/submitted-requests.ts`, `memory/needs-owner/answer-submitted-request.ts`, `memory/needs-owner/owner-request-model.ts` |
| Owner's next-move cards on matters | `yourMoveOf`, `yourMovesOf` | `memory/needs-owner/your-move.ts` |
| Waiting-on-owner filter, request order, and badge counts | `isWaitingOnOwner`, `requestOrderOf`, `waitingCountOf`, `requestCountsOf`, `requestsForOwnerOf` | `memory/asks/what-waits.ts`, `memory/needs-owner/owner-request-model.ts` |
| Open requests scoped to one matter or one party | `requestsOnMatterOf`, `requestsWithoutMatterByPartyOf`, `readOpenRequestsAndKey` | `memory/needs-owner/owner-request-model.ts`, `memory/needs-owner/owner-request-views.ts`, `host/open-requests/open-requests.ts` |
| Open-requests cache key and voice naming queue | `ownerRequestsKeyOf`, `CHECKS_READ`, `readChangeStamp`, `readNamingQueue`, `readNamingQueueNow`, `voiceTurn` | `memory/needs-owner/owner-request-model.ts`, `memory/needs-owner/owner-request-poll-slices.ts`, `core/file-stamp.ts`, `voice-server/voice-server-speakers.ts`, `answer-owner-request.ts` |
| Send progress steps and post-card chat activity check | `sendStepsOf`, `STEP`, `isChat`, `wroteSince`, `sinceOf` | `memory/owner-requests/draft-send-parts.ts`, `memory/owner-requests/draft-send.ts`, `memory/owner-requests/owner-request-send.ts` |
| Draft shape, validation, resolution, and sending (iMessage / Matrix) | `MessageDraft`, `StoredDraft`, `draftProblemOf`, `isSendable`, `draftWords`, `resolveDraft`, `sendDraft`, `Descriptor.send`, `messagesAppSend`, `matrixSend`, `roomFeaturesOf`, `featureProblemOf`, `ghostOf` | `memory/asks/draft.ts`, `memory/owner-requests/draft-ask.ts`, `memory/owner-requests/draft-send.ts`, `sources/shared/chat-contract.ts`, `sources/imessage/imessage-app.ts`, `sources/matrix/matrix-send.ts`, `sources/matrix/matrix-content.ts` |
| Delete from memory (preview + digest) and cascade to to-do items | `deleteFromMemory`, `deletionsOf`, `deletionsNow`, `deletedWordsOf`, `deletedReadOf`, `dependentsOf`, `deleteFromMemoryAndTodoItems`, `changeMatterTodoItems` | `memory/delete-from-memory.ts`, `memory/corrections/deletions.ts`, `memory/corrections/corrections.ts`, `host/acts/deletion-door.ts` |
| Source capture coverage by day or month | `readCoverage`, `capturesOnItsOwn`, `notCapturedOf` | `memory/units/coverage.ts`, `memory/units/read-recorded-days.ts`, `recorded-days-writer.ts` |
| Exchange counts between owner and a person | `exchangeCountsOf`, `pairCountsOf`, `readExchangeCounts` | `memory/people/exchange-counts.ts` |
| Validate and apply matter closure events | `buildObserverAction`, `appendMatterEvents`, `recordMatterControl` | `memory/observer/matter-observer-actions.ts`, `memory/matters/matter-writer.ts`, `memory/matters/matter-controls.ts` |
| Suggest directory person-to-organization links from Contacts | `readAtOrganizationPairs`, `detailRefOf` | `memory/people/at-organization.ts` |
| Ref kinds (organization, known, guess) and canonical folds | `isOrganization`, `isKnownToHim`, `isGuess`, `directoryPartiesOf`, `readPeople().canon` | `memory/refs/ref-kinds.ts`, `memory/identity/read-truth.ts`, `memory/people/read-people.ts`, `memory/people/who.ts` |
| Wire `Party` shape and profile pictures | `partyOf`, `read_people_and_organization_pictures` | `memory/identity/party.ts`, `host/http/tools/memory-read-tools.ts` |
| Unresolved person names (excluding agent report headers) | `readUnresolvedPeople` | `memory/people/read-people.ts` |
| Message speaker resolution | `speakerOf`, `unitNow` | `memory/units/units.ts`, `memory/units/unit-now.ts` |
| Owner's local day, time ranges, and timezone math | `localDate`, `dayStart`, `time`, `localTime`, `dayRanges`, `windowRanges`, `wallMinuteRanges`, `dayRange`, `zoneAt`, `dayNow`, `zoneNow`, `episodeSpanOf` | `memory/time/zone-store.ts`, `memory/units/episode-span.ts` |
| Source descriptors and capability checks (never branch on name) | `REGISTERED_SOURCES`, `tablesOf`, `enabledSources` | `apps/server/src/memory/units/source-registry.ts`, `memory/units/sources.ts`, `scripts/gates/source-names.test.ts` |
| Gather units and daytime watcher arrival steps | `gather`, `syncVoiceUnits`, `publishTodayUnits`, `describeFilesOnArrival`, `nameVoicesOnArrival`, `pickIconsOnArrival` | `gather.ts`, `memory/units/unit-writer.ts`, `memory/intake/voice-naming-on-arrival.ts`, `memory/ledger/pick-icons.ts` |
| Screen Time stint splitting | `screenDayStints` | `memory/units/activity-days.ts` |
| Render unit lines and message file attachments | `voiceLines`, `chatLines`, `unitLines`, `showFiles`, `describeFiles`, `hearVoiceNotes` | `unit-words.ts`, `words.ts`, `memory/units/read-files.ts`, `memory/units/message-files.ts` |
| Split message/speech streams into exchanges and call batches | `exchangesOf`, `EXCHANGE_ENDS_AFTER`, `batchesOf`, `batchLines`, `isFinished`, `CONVERSATION_ENDS_AFTER` | `memory/people/exchanges.ts`, `core/quiet.ts` |
| Paginated person/subject reads and People list order | `person`, `PART_CHARS`, `nextReads`, `personNowOf`, `readLatest`, `openById`, `peopleListOf`, `rowOf`, `closerOf` | `memory/reads/read-person-page.ts`, `memory/refs/read-part.ts`, `memory/reads/person-now.ts` |
| Indexed units for one person, newest first | `readPersonUnits` | `memory/people/person-units.ts` |
| Contact channels and deep links for someone | `reachOf`, `readSeenAccounts`, `chatLinkOf`, `deepLinkOf` | `memory/people/reach.ts` |
| Prompt-input cache keys and exchange reply storage | `inputsOf`, `hasReplyFor`, `readReplies`, `storeReply`, `callOf` | `memory/runs/run.ts`, `memory/people/read-replies.ts`, `memory/people/store-reply.ts`, `memory/people/exchange-reads.ts` |
| Spoken conversations and their summaries | `spokenConversationsOf`, `readSpokenParts`, `turnLines`, `conversationSummaries`, `currentSummaries`, `conversationSummaryPart`, `summaryOfKeys` | `memory/people/spoken-conversations.ts`, `conversation-summaries-writer.ts`, `memory/people/conversation-summaries.ts` |
| Unnamed voice guessing, evidence, and consensus | `voiceNaming`, `overlappingPhoneCallsOf`, `possibleSpeakersOf`, `namingBriefOf`, `companyMessagesOf`, `excerptPartOf`, `unnamedTurnKey`, `voiceTokensOf`, `readVoiceGuessesOfMonths`, `voiceGuessesNow`, `withGuessesShown`, `withVoiceGuesses`, `voiceGroupConsensusOf`, `voiceSuggestionOf` | `memory/people/voice-naming.ts`, `memory/people/naming-context.ts`, `memory/people/naming-evidence.ts`, `memory/units/units.ts`, `memory/people/voice-guesses.ts`, `scripts/evals/voice-naming-score.ts`, `voice-server/voice-server-speakers.ts` |
| Grade a reply against true/false fact points | `judge`, `tally` | `memory/runs/tally.ts` |
| Memory semantic vector search and embedder loopback | `embedQuery`, `readNearest`, `embedNew`, `EMBEDDER_URL` | `memory/search/vectors.ts` |
| Phone/FaceTime calls, ended-call events, and recorded spans | `phoneCall`, `callLine`, `callSpanOf`, `readEndedCalls`, `readSettledCallsWithRecordings` | `call-line.ts`, `events/ended-calls.ts` |
| Import owner exports (assistants, Instagram) | `exports`, `importFolder`, `unpackExport`, `assistantImportNow`, `copyInstagramExport`, `readBridged` | `memory/intake/imports.ts`, `sources/assistants/assistants-unpack.ts`, `host/backups/assistant-import.ts`, `host/integrations/unfinished-imports.ts`, `sources/instagram/instagram-export.ts`, `sources/instagram/instagram-export-copy.ts` |
| Memory write locks (interactive vs scheduled) | `lockedWhenFree`, `locked`, `nightLocked` | `memory/store/memory-lock.ts` |
| Memory index store and incremental reindex | `readIndex`, `withMemoryStore`, `reindex` | `memory/index/memory-store.ts`, `memory/search/index-writer.ts`, `memory/index/memory-reads.ts`, `memory/ledger/ledger-store.ts`, `memory/owner-requests/owner-request-store.ts` |
| Logged runs, model-call attribution, and source cost | `recordRun`, `readsOf`, `dayUnitId`, `voiceUnitId`, `askOnce`, `modelCallsOf`, `useOf`, `MODEL_CALL_FILES` | `apps/server/src/memory/runs/run.ts`, `memory/units/unit-ids.ts`, `memory/runs/run-log.ts`, `memory/reads/source-use.ts`, `scripts/gates/imports.test.ts` |
| Model and metered spending rollup | `spendsOfLine`, `spendsOfVoice`, `priceOn`, `read_model_spending` | `memory/runs/spends.ts`, `core/prices.ts`, `host/health/spending.ts`, `host/status/spending-read.ts` |
| Arrival appointments and event sheet reads | `arrivalAppointmentsOf`, `ARRIVAL_APPOINTMENT_DAYS`, `arrivalsCitedBy`, `readAppointmentSheet` | `memory/appointments/arrival-appointments.ts`, `memory/appointments/build-appointments.ts`, `memory/lookups/read-appointments.ts` |
| Display names for Life-named voices (read-time only) | `lifeNamesOfTurns`, `lifeNamesOfUnits`, `lifeNamesOfEpisodes`, `namedByLife`, `lifeNameWords` | `memory/search/named-by-life.ts`, `scripts/gates/imports.test.ts` |

## In `personal/`

| Need | Helper | File |
| --- | --- | --- |
| Person persona (psychology stays here, not on factual pages) | `readPersona` | `personal/personas.ts` |
| Closed-month relationship history (`histories` add-on) | `readHistory`, `heardPersonOf` | `personal/histories.ts` |

## In `events/`

| Need | Helper | File |
| --- | --- | --- |
| Agent event poll/stream, payment/arrival channels, and event matcher | `EVENT_CHANNELS`, `matcherOf`, `Matchable` | `events/events.ts`, `events/event-channels.ts`, `host/http/event-poll.ts`, `host/http/event-stream.ts` |

## In `host/`

| Need | Helper | File |
| --- | --- | --- |
| Owner's content-free chat act (tap only) | `actInChatByHisWord` | `host/messaging/chat-acts.ts` |
| Connector & agent MCP tools and shared writes | `ToolDefinition`, `tool()`, `lifeServerOf`, `connectorTool`, `CONNECTOR_TOOLS`, `CONNECTOR_WRITES`, `isHisOnly`, `SharedWrite`, `WriteCaller`, `hisWords`, `connectorWriteOf` | `host/http/mcp-tool.ts`, `host/http/tools/`, `mcp.ts`, `apps/server/src/host/http/tools/shared-write.ts` |
| Matter rows with open-request counts and `needsYou` | `matterRowsNowOf`, `readMatterRowsNow`, `needsYouOf` | `host/matters/matter-rows.ts` |
| Detect payment-card completion against payments channel | `doneSeenFilterOf`, `isToPayee`, `isOnOrAfter`, `readSeenDone`, `lookForDone`, `lookForPaymentsDone`, `recordDoneSeen` | `host/owner-requests/done-seen.ts`, `memory/needs-owner/answer-submitted-request.ts` |
| Open owner requests with agent-anchored steps | `readOpenRequests`, `readOpenRequestForOwner` | `host/open-requests/open-requests.ts` |
| Single-flight background job guard and health | `supervisedJob` | `host/health/job-status.ts` |
| Night processing step order and runner | `PROCESSING_STEPS`, `runNightProcessing` | `host/night/processing-steps.ts` |
| Push notifications for new owner requests and push IDs | `pushNewRequestsForOwner`, `pushNewRequestsIfChanged`, `requestSubjectOf`, `pushIdOf`, `pushLevelOf` | `host/owner-requests/owner-request-push.ts`, `memory/people/voice-guesses.ts`, `core/push-id.ts` |
| Match matter watches against messages and event channels | `matcherOf` | `host/matters/matter-waits.ts` |
| Integration health (sources, networks, AI, voice) | `integrationHealthOf`, `integrationFactsOf` | `host/integrations/integration-health.ts`, `host/integrations/integrations.ts` |
| Owner answer with durable proof and idempotent replay | `answerWithResult`, `report` | `apps/server/src/host/owner-requests/answer-result.ts`, `host/http/mcp-tool.ts` |
| Paused export zero-PII shape-report draft cards | `offerPausedImportReports`, `pausedImportsNow` | `host/integrations/paused-import-requests.ts` |
| Registered agent and agent-service health | `agentHealthOf`, `agentServiceHealthOf`, `agentsNow` | `host/agents/agent-health.ts`, `host/agents/agents-now.ts` |
| Life's Google Calendar sync (Past calendar, appointments, screen blocks) | `googleCalendar`, `heldOf`, `reconcile`, `syncAppointments`, `inTurn`, `screenLine` | `host/outputs/google-calendar.ts`, `host/outputs/appointments-calendar.ts`, `memory/appointments/calendar-events.ts`, `memory/reads/screen-blocks.ts`, `owner-request-event-calendar.ts` |
| Error-as-result wrapper for status reads | `safe` | `host/health/safe-read.ts` |

## In `agent-service/`

| Need | Helper | File |
| --- | --- | --- |
| Close assignments when a matter closes, merges, or goes missing | `matterEndOutcomeOf`, `canonicalAssignmentOf`, `MATTER_DONE_OUTCOME`, `MATTER_OVER_OUTCOME`, `MATTER_MISSING_OUTCOME`, `MATTER_MERGED_DUPLICATE_OUTCOME` | `agent-service/wakes/close-over-matter-assignments.ts` |
| Capability contracts (implementations import contract, never back) | `contract.ts` | `sources/`, `todo-list/`, `payments/` |
| Agent service store schema, writes, and read-only views | `readAgentServiceStore`, `agentsNow`, `parkedSessionOf`, `requestOwnersOf`, `PARKED_FOR` | `agent-service/store/agent-service-writes.ts`, `agent-service/store/store-step.ts`, `agent-service-reads/agent-service-schema.ts`, `agent-service-reads/agent-service-shape.ts`, `agent-service-reads/agent-service-read.ts`, `agent-service-reads/agent-reads.ts`, `agent-service-reads/agent-service-turn-reads.ts`, `agent-service-reads/move-read.ts`, `host/agents/agents-now.ts` |
| Wake rules, due checks, and tick cycle | `assignmentWakeOf`, `dueOf`, `readRegisteredAgents` | `agent-service/contracts/wake-rule.ts`, `wakes/wake-due.ts`, `agent-service-cycle.ts`, `host/agents/registered-agents.ts` |
| Agent turn lifecycle (run, settle, recover) | turn runners | `agent-service/agent-turns/run-agent-turn.ts`, `agent-service/agent-turns/settle-agent-turn.ts`, `agent-service/agent-turns/recover-agent-turns.ts` |
| Assignments, agent packets, owner-request asks, and tool server | assignment & tool lifecycle | `agent-service/assignments/assignment-writes.ts`, `agent-packet.ts`, `agent-service/owner-requests/owner-request-asks.ts`, `agent-tool-mcp.ts`, `agent-tool-server.ts` |
| Embedded T3 runtime, session resume/switch, and model selection | `runtimeFor`, `startFresh`, `selectionOf`, `requireT3Selection` | `agent-service/contracts/contract.ts`, `agent-service/runtimes/t3/t3-runtime.ts`, `agent-service-reads/agent-service-read.ts`, `agent-moves.ts`, `t3-catalog.ts` |

## In the apps and scripts

| Need | Helper | File |
| --- | --- | --- |
| Whether a chat's language needs translation | `ChatLanguage.isTranslated`, `baseLanguageOf` | `apps/ios/LifeWire/Sources/LifeWire/Messaging/ChatLanguage.swift`, `fixtures/wire/life/language-rule.json`, `memory/identity/languages.ts` |
| File line-count cap (800 lines; legacy exceptions only shrink) | `CAPS` | `scripts/gates/imports.test.ts` |
