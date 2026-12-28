// Public store surface; other zones import only this entry. Workers use their narrow leaves.
export { readAppleHealth, storeAppleHealth } from "./apple-health";
export {
  archivedAudioDigests,
  archiveFile,
  assertEmptyArchive,
  lastArchiveCheck,
  OccupiedError,
  readArchiveCounts,
  readLiveRanges,
  readReferencedAudioKeys,
  rowsIn,
  settleArchive,
} from "./archive";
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
} from "./assignments";
export {
  type AudioStore,
  audioKey,
  audioStore,
  blockKey,
  byteRange,
  clearAudioParts,
  clearImportAudioStaged,
  fragmentKey,
  isBlockKey,
  keyPath,
  markImportAudioStaged,
  memoryAudioStore,
  pagesKey,
  persistPendingPurgeManifest,
  removeComputerCallAudio,
  stampImportId,
  storeAudio,
} from "./audio-store";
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
} from "./backups";
export { setServerBuild } from "./build-state";
export {
  type ChangeKind,
  latestSeq,
  latestSeqOf,
  logChange,
  logPlacedIn,
  touchedSince,
  turnKey,
  VOICE_CHANGE_KINDS,
} from "./change-log";
export { readConversation, readJobsIn } from "./conversation-reads";
export { storeTurnsFingerprint } from "./conversation-rows";
export {
  CONVERSATION_FACTS_PAGE,
  openConversations,
  readConversationFacts,
  updateConversationState,
} from "./conversation-state";
export {
  Diagnostic,
  DiagnosticUpload,
  listDiagnostics,
  storeDiagnostic,
} from "./diagnostics";
export { logged, reportError, storeServerError } from "./error-reporting";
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
} from "./events";
export {
  changePage,
  conversationsByIds,
  feedOwner,
  feedTurns,
  holdersAroundInstants,
  liveOwnerEdits,
  loadAll,
  neighboursOf,
} from "./feed-rows";
export { fragmentFailures } from "./fragments";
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
} from "./grouping";
export {
  latestHeartbeatPerPhone,
  latestHeartbeats,
  pendantHeartbeat,
  pendantHolder,
  type PendantHolder,
  pendantRecording,
  pendantRecords,
  refreshOwnerTimeZone,
  storeHeartbeat,
} from "./heartbeats";
export { heldAlready, wasHeld } from "./held-pages";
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
} from "./held-recordings";
export {
  eraseSettled,
  hold,
  releaseHeld,
  recoverHolding,
  speechKey,
  settleHeld,
  withdrawHeld,
} from "./holding";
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
} from "./held-raw-pages";
export { sweepLater, withHeldAudio } from "./holding-sweep";
export { HELD, inHolding, isInHolding, PLAIN } from "./held-keys";
export {
  dropMisnamedClips,
  forgetJobAudio,
  jobsWithHeldAudio,
  mergeVoiceClips,
  type PersonClip,
} from "./held-job-audio";
export { inTransaction } from "./in-transaction";
export {
  claimDueJobs,
  coversWake,
  overlapsWake,
  type WakeMark,
} from "./job-claim";
export {
  insertJobTranscript,
  markExcerptAttempted,
  settleInterruptedSends,
} from "./job-lifecycle";
export { heldSpeech, jobPipeline } from "./job-status";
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
} from "./jobs";
export {
  insertLocationFixes,
  insertLocationVisits,
  locationRowsBetween,
  namedFixConversations,
  namedFixes,
  namedLocationCircles,
} from "./location";
export { liveNamingConversations, readNamingChanges } from "./naming-rows";
export { loadChapters } from "./old-chapters";
export { ownerClock } from "./owner-clock";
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
} from "./pages";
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
} from "./passages";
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
} from "./people";
export {
  pendingPressesForSource,
  pressesByIds,
  recordPress,
  settlePendingPresses,
} from "./presses";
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
} from "./profiles";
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
} from "./hey-life-asks";
export {
  deletePushToken,
  latestPushToken,
  listPushTokens,
  storePushToken,
} from "./push-tokens";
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
} from "./quiet-ranges";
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
} from "./recognition";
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
} from "./runs";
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
} from "./samples";
export { markDirty, phoneHeardThrough } from "./sources";
export {
  MAC_PROVIDERS,
  modelSpending,
  unsettledModels,
  voiceNoteSpending,
} from "./spending";
export {
  diagnosticsSince,
  latestValidSummary,
  runningSummaries,
} from "./status-reads";
export { loadSwitches, type Switches, setSwitches, switches } from "./switches";
export {
  AUDIO_TIER_COLD,
  type DueAudioTierJob,
  dueAudioTierJobs,
  markJobAudioTierOnly,
  updateJobAudioTier,
} from "./tiering";
export { recorded, saveTimeline } from "./timeline-spans";
export { updateTitle } from "./titles";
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
} from "./transcript-rows";
export {
  deleteJobTurns,
  insertJobTurns,
  landedEarlier,
  updateParsedTranscript,
} from "./turn-rows";
export {
  blockKeyterms,
  Keyterm,
  setVocabulary,
  vocabularyTerms,
} from "./vocabulary";
export {
  claimNewHearing,
  deleteUnsentHearing,
  readHeardNote,
  saveHeardNote,
} from "./voice-note-hearings";
export {
  jobAudioOf,
  settledCompletedJobs,
  turnsOfJobs,
  wakeShadowEvents,
} from "./wake-reads";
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
} from "./recording-choices";
