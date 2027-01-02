// Public store surface; other zones import only this entry. Workers use their narrow leaves.
export { readAppleHealth, storeAppleHealth } from "./audio/apple-health";
export {
  archivedAudioDigests,
  archiveFile,
  assertEmptyArchive,
  OccupiedError,
  readArchiveCounts,
  readLiveRanges,
  readReferencedAudioKeys,
  rowsIn,
  settleArchive,
} from "./housekeeping/archive";
export {
  type Assignment,
  assignmentSamples,
  assignmentsByJob,
  clipTurnRefs,
  conversationsHoldingJob,
  expireVoiceSamples,
  isRejected,
  jobAssignmentRows,
  liveConversationsIn,
  mergeSpeakerAssignments,
  openVoiceSamplesIn,
  readJobAssignments,
  readNamedVoiceSamples,
  readOwnTurns,
  readSplitAssignments,
  recognitionSamples,
  replaceRecognizedAssignments,
  sampledTurnIndexes,
  speakerOf,
  speakerRowsByVoice,
  speakerSamplesByVoice,
  splitVoiceSamples,
  storeCandidateGroups,
  voicedIn,
  voiceId,
  voiceLabelsIn,
  writeOwnerAssignment,
} from "./people/assignments";
export {
  type AudioStore,
  audioKey,
  audioStore,
  blockKey,
  byteRange,
  clearAudioParts,
  fragmentKey,
  isBlockKey,
  keyPath,
  memoryAudioStore,
  pagesKey,
  storeAudio,
} from "./audio/audio-store";
export {
  clearImportAudioStaged,
  markImportAudioStaged,
  persistPendingPurgeManifest,
  removeComputerCallAudio,
  stampImportId,
} from "./audio/import-staging";
export {
  archiveKeptOn,
  backupHeld,
  backupsForSource,
  deleteBackupRows,
  dueColdPacks,
  insertBackup,
  latestResticSnapshot,
  latestSourceSnapshot,
  markPacksColdPruned,
  packCounts,
  recordResticSnapshot,
  resticKeptOn,
  sameSourceBackups,
} from "./housekeeping/backups";
export { setServerBuild } from "./housekeeping/build-state";
export {
  type ChangeKind,
  latestSeq,
  latestSeqOf,
  logChange,
  logPlacedIn,
  touchedSince,
  turnKey,
  VOICE_CHANGE_KINDS,
} from "./housekeeping/change-log";
export {
  readConversation,
  readJobsIn,
} from "./conversations/conversation-reads";
export { storeTurnsFingerprint } from "./conversations/conversation-rows";
export {
  CONVERSATION_FACTS_PAGE,
  openConversations,
  readConversationFacts,
  updateConversationState,
} from "./conversations/conversation-state";
export {
  Diagnostic,
  DiagnosticUpload,
  listDiagnostics,
  storeDiagnostic,
} from "./housekeeping/diagnostics";
export {
  logged,
  reportError,
  storeServerError,
} from "./housekeeping/error-reporting";
export {
  AppEvent,
  Event,
  type Fields,
  lastSteps,
  listEvents,
  record,
  recordedOn,
  storeAppEvent,
  tokenPrefix,
} from "./housekeeping/events";
export {
  changePage,
  conversationsByIds,
  feedOwner,
  feedTurns,
  holdersAroundInstants,
  liveOwnerEdits,
  loadAll,
  neighboursOf,
} from "./conversations/feed-rows";
export { fragmentFailures } from "./conversations/fragments";
export {
  clearSourceDirty,
  closeAndClassify,
  conversationsBefore,
  conversationsOver,
  dirtySources,
  groupingConversations,
  groupingSource,
  groupingSpans,
  liveGroupingEdits,
  nextClosedConversation,
  readGroupingWords,
  retireGroupedConversation,
  upsert,
} from "./conversations/grouping";
export {
  latestHeartbeatPerPhone,
  latestHeartbeats,
  pendantHolder,
  type PendantHolder,
  pendantRecording,
  pendantRecords,
  refreshOwnerTimeZone,
  storeHeartbeat,
} from "./housekeeping/heartbeats";
export { heldAlready, wasHeld } from "./jobs/held-pages";
export {
  closeHeldBlock,
  type HeldBlock,
  heldAudio,
  heldBlocks,
  type HeldRecording,
  heldSince,
  type HeldVoice,
  markHeldChecked,
  ownerHeardAt,
  saveLetGo,
  saveOwnerHeard,
  saveHeldVoices,
  waitingRecordings,
} from "./jobs/held-recordings";
export {
  eraseSettled,
  hold,
  releaseHeld,
  recoverHolding,
  speechKey,
  settleHeld,
  withdrawHeld,
} from "./jobs/holding";
export {
  RAW_PAGE_GONE,
  deleteHeldRaw,
  doneRawFiles,
  forgetLostPages,
  heldRawPagesKey,
  isRawGone,
  letGoOfStuckPages,
  keepPlacedPages,
  letGoOfRawPages,
  readRawFile,
  partOf,
} from "./jobs/held-raw-pages";
export { sweepLater, withHeldAudio } from "./jobs/holding-sweep";
export { HELD, inHolding, isInHolding, PLAIN } from "./jobs/held-keys";
export {
  dropMisnamedClips,
  forgetJobAudio,
  jobsWithHeldAudio,
  mergeVoiceClips,
  type PersonClip,
} from "./jobs/held-job-audio";
export { inTransaction } from "./in-transaction";
export {
  claimDueJobs,
  coversWake,
  overlapsWake,
  type WakeMark,
} from "./jobs/job-claim";
export {
  insertJobTranscript,
  markExcerptAttempted,
  settleInterruptedSends,
} from "./jobs/job-lifecycle";
export { heldSpeech, jobPipeline } from "./jobs/job-status";
export {
  type AdmissionPrice,
  admit,
  atMai,
  type BlockIdentity,
  bought,
  changeUnbilledSend,
  claimForSpeech,
  completedJobTimes,
  completeJobRow,
  coverFragment,
  earliestBusyCapture,
  findJob,
  fragmentRow,
  fragmentWithObject,
  hasJobAudio,
  holderOf,
  insertFragment,
  type Job,
  jobAudioMap,
  jobTranscriptRow,
  onSend,
  openFragments,
  type ProviderMatch,
  readJobExcerptAudio,
  readJobObjectKey,
  readJobsByIds,
  recordJobWake,
  readPendingJobExcerpts,
  releaseCreditWaits,
  type Send,
  type SubmittedPosition,
  settledSpendingJobs,
  sourcePages,
  storedJobAudioOfSource,
  submittedJobs,
  takeOpenFragment,
  unsettledSpendingJobs,
  withdrawJob,
  withdrawRows,
} from "./jobs/jobs";
export {
  insertLocationFixes,
  insertLocationVisits,
  locationRowsBetween,
  namedFixConversations,
  namedFixes,
  namedLocationCircles,
} from "./audio/location";
export {
  liveNamingConversations,
  readNamingChanges,
} from "./people/naming-rows";
export { loadChapters } from "./conversations/old-chapters";
export { ownerClock } from "./housekeeping/owner-clock";
export {
  allLabeled,
  commitPages,
  firstPieceFrom,
  heldWindowPages,
  highestLabeledPage,
  ingestState,
  labeledUntil,
  lastPagePiece,
  nearbyPagePieces,
  newestPageReceived,
  pageCutCursor,
  pageObjectHeld,
  pagesForPiece,
  piecesFrom,
  rawPageSources,
  readUnlabeledPages,
  saveLabeledPages,
  savePageCutCursor,
  saveSourceProgress,
  sourceHeardThrough,
  spansOf,
  unstored,
} from "./conversations/pages";
export {
  clustersOf,
  deleteConversationPassages,
  invalidatePassages,
  latestIndexedSeq,
  lexicalPassageIds,
  meaningCandidates,
  nearestCluster,
  passageEmbeddings,
  passageRows,
  replaceConversationPassages,
  staleConversations,
  trainClustersIfDue,
} from "./conversations/passages";
export {
  createNamedPerson,
  deleteMergedPerson,
  dismissSamePersonPair,
  existingPerson,
  mergePersonNames,
  mergingPeople,
  moveVoiceProfiles,
  personById,
  readDismissedSamePersonPairs,
  readOwnerPerson,
  readPeople,
  readPeopleByIds,
  readPeopleByName,
  updatePersonName,
} from "./people/people";
export {
  pendingPressesForSource,
  pressesByIds,
  recordPress,
  settlePendingPresses,
} from "./audio/presses";
export {
  type Clip,
  ensureOwnerPerson,
  type EvidenceRow,
  evidenceRows,
  profileCacheToken,
  profileInputsChanged,
  readOwnerEvidence,
  readOwnerIds,
  samplesOf,
  saveOwnerVoice,
  strangerRows,
} from "./people/profiles";
export {
  activityCountOf,
  askIdOfWake,
  readWakeStartsInRange,
  clearHeyLifeTokens,
  deleteStartToken,
  dropHeyLifeToken,
  closeHeyLifeAsk,
  followUpPendingOf,
  HEY_LIFE_LONGEST_LISTENING_MS,
  hasNewerAsk,
  heyLifeJoinsUntilOf,
  heyLifeNow,
  keepHeyLifeState,
  listStartTokens,
  markHeyLifeOver,
  markHeyLifeSent,
  markHeyLifeWake,
  owedTokensOf,
  pendingHeyLifeAskIds,
  pruneHeyLifeAsks,
  readHeyLifeAsk,
  storeHeyLifeToken,
  storeStartToken,
} from "./conversations/hey-life-asks";
export {
  deletePushToken,
  deletePushTokens,
  latestPushToken,
  listPushTokens,
  storePushToken,
} from "./housekeeping/push-tokens";
export {
  addQuietRange,
  dictationRanges,
  heldBack,
  quietForTurns,
  quietIn,
  quietOf,
  quietRangeInput,
  quietRangesByIds,
  quietView,
  touchesQuiet,
} from "./audio/quiet-ranges";
export {
  type ExcerptJobMeta,
  jobsInConversations,
  jobsSharingLiveConversation,
  nearbyAssignmentSamples,
  readExcerptJob,
  readFollowingSampledPeers,
  readPrecedingWakePeers,
  sampledLiveJobs,
  unnamedAssignmentSamples,
} from "./people/recognition";
export {
  type ConversationPosition,
  dueConversations,
  fingerprint,
  insertIntelligenceRun,
  latestRun,
  liveConversationBatch,
  type Run,
  readIntelligenceCall,
  readValidRun,
  resumeInterruptedRuns,
  resumeWaitingRun,
  storeIntelligenceCall,
  updateIntelligenceRun,
  waitRunningRun,
} from "./housekeeping/runs";
export {
  hasVoiceProfileEvidence,
  holdingConversationForTurn,
  holdingConversations,
  keepServerSamples,
  loadTranscript,
  modelKey,
  readTurnSample,
  replaceTurnSample,
  type Sample,
  setEvidence,
} from "./people/samples";
export { markDirty, phoneHeardThrough } from "./audio/sources";
export {
  MAC_PROVIDERS,
  modelSpending,
  unsettledModels,
  voiceNoteSpending,
} from "./housekeeping/spending";
export {
  diagnosticsSince,
  latestValidSummary,
  runningSummaries,
} from "./housekeeping/status-reads";
export {
  loadSwitches,
  type Switches,
  setSwitches,
  switches,
} from "./housekeeping/switches";
export {
  AUDIO_TIER_COLD,
  type DueAudioTierJob,
  dueAudioTierJobs,
  markJobAudioTierOnly,
  updateJobAudioTier,
} from "./housekeeping/tiering";
export { recorded, saveTimeline } from "./conversations/timeline-spans";
export { updateTitle } from "./conversations/titles";
export {
  jobTurns,
  conversationIdsOf,
  listenedAtOf,
  newestTurns,
  readTurn,
  RECENT_TURNS,
  storedTranscript,
  ownRecorderJobs,
  turnsIn,
} from "./conversations/transcript-rows";
export {
  deleteJobTurns,
  insertJobTurns,
  landedEarlier,
  updateParsedTranscript,
} from "./conversations/turn-rows";
export {
  blockKeyterms,
  Keyterm,
  setVocabulary,
  vocabularyTerms,
} from "./people/vocabulary";
export {
  claimNewHearing,
  deleteUnsentHearing,
  readHeardNote,
  saveHeardNote,
} from "./conversations/voice-note-hearings";
export {
  jobAudioOf,
  settledCompletedJobs,
  turnsOfJobs,
  wakeShadowEvents,
} from "./conversations/wake-reads";
export {
  chooseRecording,
  everKeptLess,
  everKeptOnlySomeVoices,
  everKeptWordsOnly,
  keepsLess,
  keepsOnlySomeVoices,
  loadRecordingChoices,
  recordingChoice,
  stretchesKeptLess,
} from "./audio/recording-choices";
