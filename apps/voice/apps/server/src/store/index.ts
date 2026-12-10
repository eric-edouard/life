// Public store surface; other zones import only this entry. Workers use their narrow leaves.
// biome-ignore lint/performance/noBarrelFile: the zone boundary exposes named APIs and is enforced by voice-zones.
export { readAppleHealth, storeAppleHealth } from "./apple-health";
export {
  archiveFile,
  assertEmptyArchive,
  lastArchiveCheck,
  readArchiveCounts,
  readLiveRanges,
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
  fragmentKey,
  isBlockKey,
  keyPath,
  memoryAudioStore,
  pagesKey,
  storeAudio,
} from "./audio-store";
export {
  archiveKeptOn,
  backupHeld,
  backupsForSource,
  commitRawBackup,
  deleteBackupRows,
  insertBackup,
  latestResticSnapshot,
  latestSourceSnapshot,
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
  commitConversationStates,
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
  feedMacRows,
  feedOwner,
  feedTurns,
  holdersAroundInstants,
  liveOwnerEdits,
  loadAll,
  neighboursOf,
} from "./feed-rows";
export { commitFragment, fragmentFailures } from "./fragments";
export {
  clearSourceDirty,
  closeAndClassify,
  conversationsBefore,
  dirtySources,
  groupingConversations,
  groupingSource,
  groupingSpans,
  liveGroupingEdits,
  nextClosedConversation,
  readGroupingWords,
  retireGroupedConversation,
  upsert,
  writeSourceGrouping,
} from "./grouping";
export {
  latestHeartbeat,
  ownerZoneAt,
  pendantRecording,
  pendantRecords,
  refreshOwnerTimeZone,
  storeHeartbeat,
} from "./heartbeats";
export {
  claimJob,
  completeJob,
  insertJobTranscript,
  markExcerptAttempted,
} from "./job-lifecycle";
export { jobAudioCounts, jobPipeline } from "./job-status";
export {
  type AdmissionPrice,
  admit,
  atScribe,
  type BlockIdentity,
  bought,
  changeUnbilledSend,
  claimDueJobs,
  claimForSpeech,
  completedJobTimes,
  completeJobRow,
  coverFragment,
  earliestBusyCapture,
  findJob,
  fragmentRow,
  fragmentWithObject,
  getJob,
  hasJobAudio,
  holderOf,
  insertFragment,
  type Job,
  jobAudioMap,
  jobTranscriptRow,
  LOST_AFTER_MS,
  onSend,
  openFragments,
  type ProviderMatch,
  readJobExcerptAudio,
  readJobObjectKey,
  readJobsByIds,
  readPendingJobExcerpts,
  releaseCreditWaits,
  type Send,
  type SubmittedPosition,
  settledSpendingJobs,
  sourcePages,
  storeOldJobAudio,
  submittedJobs,
  takeOpenFragment,
  unsettledSpendingJobs,
  withdrawJob,
  withdrawRows,
} from "./jobs";
export {
  commitLocationFixes,
  insertLocationFixes,
  insertLocationVisits,
  locationRowsBetween,
  namedFixConversations,
  namedFixes,
  namedLocationCircles,
} from "./location";
export { logMacChanged } from "./mac-state";
export { liveNamingConversations } from "./naming-rows";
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
  existingPerson,
  mergePersonNames,
  mergingPeople,
  moveVoiceProfiles,
  personById,
  readOwnerPerson,
  readPeople,
  readPeopleByIds,
  readPeopleByName,
  updatePersonName,
  writeMergedPerson,
  writeOwnerAnswer,
  writePersonName,
} from "./people";
export {
  type Clip,
  type EvidenceRow,
  evidenceRows,
  profileInputsChanged,
  samplesOf,
  strangerRows,
} from "./profiles";
export {
  deletePushToken,
  latestPushToken,
  storePushToken,
} from "./push-tokens";
export {
  addQuietRange,
  dictationRanges,
  heldBack,
  macRow,
  quietForTurns,
  quietIn,
  quietRangeInput,
  quietRangesByIds,
  quietView,
  touchesQuiet,
  writeApplyMacEvent,
  writeBlockMac,
  writeSettleMac,
  writeStoreMacHeard,
} from "./quiet-ranges";
export {
  commitCandidateGroups,
  jobsInConversations,
  nearbyAssignmentSamples,
  recognizeOneJob,
  sampledLiveJobs,
  unnamedAssignmentSamples,
  writeRecognition,
} from "./recognition";
export {
  type ConversationPosition,
  dueConversations,
  fingerprint,
  finishIntelligenceRun,
  insertIntelligenceRun,
  latestRun,
  liveConversationBatch,
  pauseIntelligenceRun,
  type Run,
  readIntelligenceCall,
  readValidRun,
  resumeInterruptedRuns,
  resumeWaitingRun,
  storeIntelligenceCall,
  waitRunningRun,
} from "./runs";
export {
  holdingConversations,
  keepServerSamples,
  loadTranscript,
  modelKey,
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
export { recorded, saveTimeline } from "./timeline-spans";
export { updateTitle, writeTitle } from "./titles";
export { jobTurns, storedTranscript, turnsIn } from "./transcript-rows";
export {
  deleteJobTurns,
  insertJobTurns,
  landedEarlier,
  updateParsedTranscript,
} from "./turn-rows";
export { writeRebuiltTurns } from "./turn-writes";
export {
  blockKeyterms,
  Keyterm,
  setVocabulary,
  vocabularyTerms,
} from "./vocabulary";
export {
  claimNewHearing,
  claimOldHearing,
  deleteUnsentHearing,
  readHeardNote,
  restoreHeardNote,
  saveHeardNote,
} from "./voice-note-hearings";
