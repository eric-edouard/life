import Foundation
@testable import FieldDictation
@testable import ServerAPI
import Testing

private let kSampleLevel: Float = 0.2
private let kHalfSecondBytes: Int = 16_000
private let kQuickStopFillByte: UInt8 = 9
private let kLocalQuickStopFillByte: UInt8 = 7

@MainActor @Test func recoveryStorePreservesAudioAcrossFailuresSuspendAndRestartUntilConfirmedLandOrDiscard()
    async throws
{
    let fileManager = FileManager()
    let dir: URL = fileManager.temporaryDirectory.appending(path: "dictation-recovery-\(UUID().uuidString)")
    defer { do { try fileManager.removeItem(at: dir) } catch { /* ignore cleanup error */  } }
    let store = DictationRecoveryStore(directory: dir)
    let created = Date.now
    let started: (recording: DictationRecoveryStore.PendingRecording, pcmURL: URL) = try store.begin(
        target: "composer", createdAt: created)
    let entry: DictationRecoveryStore.PendingRecording = started.recording
    let pcm = Data([10, 20, 30, 40])
    try pcm.write(to: started.pcmURL)

    // Failure on substantive audio keeps it on disk and offers Try again.
    let failedAudio = Data(repeating: kQuickStopFillByte, count: kHalfSecondBytes)
    let run = Dictation(
        begin: { _ in
            DictationRun(level: { kSampleLevel }, recoveryID: entry.id, finish: { failedAudio })
        },
        words: { _ in .init(text: "") },
        refused: { false })
    run.composes()
    run.recoveryStore = store
    run.start()
    try await until { run.phase == .listening }
    run.pause()
    try await until { run.phase == .rest }
    #expect(run.problem == .notWrittenRetry(failedAudio))
    #expect(store.latestPending(forTarget: "composer")?.id == entry.id)

    // Suspend (navigation / routing change) never deletes the recovery file.
    run.suspend()
    #expect(store.latestPending(forTarget: "composer")?.id == entry.id)

    // Simulate relaunch with a fresh Dictation instance restoring the pending recovery file without auto-uploading.
    let relaunched = Dictation(
        begin: { _ in throw Dictation.StartFailure.notStarted },
        words: { _ in .init(text: "recovered prompt") },
        refused: { false })
    relaunched.composes()
    relaunched.recoveryStore = store
    let pending: DictationRecoveryStore.PendingRecording = try #require(store.latestPending(forTarget: "composer"))
    relaunched.restorePendingRecovery(id: pending.id, pcm: try store.loadPCM(id: pending.id))
    #expect(relaunched.problem == .notWrittenRetry(pcm))
    #expect(relaunched.landed == nil)

    // Explicit Try again succeeds, and recovery file stays until confirmLanded is called.
    relaunched.fix { /* no-op */  }
    try await until { relaunched.landed != nil }
    #expect(relaunched.landed?.words == "recovered prompt")
    #expect(store.latestPending(forTarget: "composer")?.id == entry.id)
    relaunched.confirmLanded(relaunched.landed?.recoveryID)
    #expect(store.latestPending(forTarget: "composer") == nil)

    // Explicit cancel deletes a pending recording.
    let secondStarted: (recording: DictationRecoveryStore.PendingRecording, pcmURL: URL) = try store.begin(
        target: "composer", createdAt: created)
    try pcm.write(to: secondStarted.pcmURL)
    relaunched.restorePendingRecovery(id: secondStarted.recording.id, pcm: pcm)
    relaunched.cancel()
    #expect(store.latestPending(forTarget: "composer") == nil)
}

@Test func aRecordingNotLandedWithinAWeekIsDeletedFromDisk() throws {
    let fileManager = FileManager()
    let dir: URL = fileManager.temporaryDirectory.appending(path: "dictation-recovery-\(UUID().uuidString)")
    defer { do { try fileManager.removeItem(at: dir) } catch { /* ignore cleanup error */  } }
    let store = DictationRecoveryStore(directory: dir)
    let now = Date.now
    let old = try store.begin(
        target: "composer",
        createdAt: now.addingTimeInterval(-DictationRecoveryStore.keptFor - 1))
    try Data([1, 2]).write(to: old.pcmURL)
    let recent = try store.begin(
        target: "composer", createdAt: now.addingTimeInterval(-60))
    try Data([3, 4]).write(to: recent.pcmURL)

    #expect(store.pending(now: now).map(\.id) == [recent.recording.id])
    #expect(!fileManager.fileExists(atPath: old.pcmURL.path))
    #expect(try fileManager.contentsOfDirectory(atPath: dir.path).count == 2, "the recent one's audio and metadata")
}

/// A recording left by an app that still had dictation modes names one: any mode wrote the same audio, so it is offered.
@Test func recoveryStoreKeepsChatsApartAndReadsARecordingThatNamesAMode() throws {
    let fileManager = FileManager()
    let dir: URL = fileManager.temporaryDirectory.appending(path: "dictation-isolation-\(UUID().uuidString)")
    defer { do { try fileManager.removeItem(at: dir) } catch { /* ignore cleanup error */  } }
    let store = DictationRecoveryStore(directory: dir)
    let chatA = try store.begin(target: "composer:chatA", createdAt: .now)
    try Data([1, 2, 3, 4]).write(to: chatA.pcmURL)
    #expect(store.latestPending(forTarget: "composer:chatB") == nil)
    #expect(store.latestPending(forTarget: "composer:chatA")?.id == chatA.recording.id)

    struct Earlier: Encodable {
        var id = UUID()
        var mode = "remote"
        var pairingScope = "pair1"
        var target = "composer:chatB"
        var createdAt = Date.now
    }
    let earlier = Earlier()
    try PropertyListEncoder().encode(earlier).write(to: dir.appending(path: "\(earlier.id.uuidString).plist"))
    try Data([1, 2]).write(to: dir.appending(path: "\(earlier.id.uuidString).pcm"))
    #expect(store.latestPending(forTarget: "composer:chatB")?.id == earlier.id)
}

@MainActor @Test func suspendClearsProblemWithoutDeletingSavedAudioAndEmptyFieldLandLeavesDirectoryEmpty() throws {
    let fileManager = FileManager()
    let dir: URL = fileManager.temporaryDirectory.appending(path: "dictation-empty-field-\(UUID().uuidString)")
    defer { do { try fileManager.removeItem(at: dir) } catch { /* ignore cleanup error */  } }
    let store = DictationRecoveryStore(directory: dir)
    let created = Date.now
    let pcm = Data([10, 20, 30, 40])
    let noopBegin: Dictation.Begin = { _ in DictationRun(level: { 0 }, finish: { Data() }) }

    // 1. Composer failure followed by navigation/chat switch clears the visible problem but keeps saved audio on disk.
    let started: (recording: DictationRecoveryStore.PendingRecording, pcmURL: URL) = try store.begin(
        target: "composer:chat:whatsapp|alice", createdAt: created)
    try pcm.write(to: started.pcmURL)
    let composer = Dictation(begin: noopBegin, words: { _ in .init(text: "") }, refused: { false })
    composer.recoveryStore = store
    composer.restorePendingRecovery(id: started.recording.id, pcm: pcm)
    #expect(composer.problem?.hasSavedAudio == true)
    composer.suspend(clearProblem: true)
    #expect(composer.problem == nil)
    #expect(
        store.latestPending(
            forTarget: "composer:chat:whatsapp|alice")?.id
            == started.recording.id)

    // 2. Confirming an empty field land cleans up any recovery entry so nothing orphans on disk.
    let fieldStarted: (recording: DictationRecoveryStore.PendingRecording, pcmURL: URL) = try store.begin(
        target: "field", createdAt: created)
    try pcm.write(to: fieldStarted.pcmURL)
    let field = Dictation(begin: noopBegin, words: { _ in .init(text: "") }, refused: { false })
    field.recoveryStore = store
    field.confirmLanded(fieldStarted.recording.id)
    #expect(store.pending(forTarget: "field").isEmpty)
}

@MainActor @Test func accidentalQuickStopClearsRecoveryEntryWhileExplicitRetryKeepsShortSavedAudio() async throws {
    let fileManager = FileManager()
    let dir: URL = fileManager.temporaryDirectory.appending(path: "dictation-quickstop-\(UUID().uuidString)")
    defer { do { try fileManager.removeItem(at: dir) } catch { /* ignore cleanup error */  } }
    let store = DictationRecoveryStore(directory: dir)
    let created = Date.now
    let pcm = Data([10, 20, 30, 40])

    // A quick stop (< 16_000 bytes) with empty words returns to rest and deletes recovery.
    let localStarted: (recording: DictationRecoveryStore.PendingRecording, pcmURL: URL) = try store.begin(
        target: "composer", createdAt: created)
    try pcm.write(to: localStarted.pcmURL)
    let shortLocalAudio = Data(repeating: kLocalQuickStopFillByte, count: kHalfSecondBytes - 2)
    let quickLocal = Dictation(
        begin: { _ in
            DictationRun(level: { kSampleLevel }, recoveryID: localStarted.recording.id, finish: { shortLocalAudio })
        },
        words: { _ in .init(text: "") },
        refused: { false })
    quickLocal.composes()
    quickLocal.recoveryStore = store
    quickLocal.start()
    try await until { quickLocal.phase == .listening }
    quickLocal.pause()
    try await until { quickLocal.phase == .rest }
    #expect(quickLocal.problem == nil && quickLocal.landed == nil)
    #expect(store.latestPending(forTarget: "composer") == nil)

    // Stopped too soon to hold a word: its recording goes with it, whether or not the microphone had opened.
    for opensFirst in [true, false] {
        let dropped: (recording: DictationRecoveryStore.PendingRecording, pcmURL: URL) = try store.begin(
            target: "composer", createdAt: created)
        try pcm.write(to: dropped.pcmURL)
        let tooShort = Dictation(
            begin: { _ in
                DictationRun(level: { kSampleLevel }, recoveryID: dropped.recording.id, finish: { pcm })
            },
            words: { _ in .init(text: "never asked") },
            refused: { false })
        tooShort.recoveryStore = store
        tooShort.start()
        if opensFirst { try await until { tooShort.phase == .listening } }
        tooShort.stop(at: tooShort.runStarted)
        #expect(tooShort.phase == .rest)
        try await until { store.latestPending(forTarget: "composer") == nil }
        #expect(tooShort.landed == nil)
    }

    // Explicit retry of short saved audio with empty words preserves audio instead of silently discarding it.
    let retryStarted: (recording: DictationRecoveryStore.PendingRecording, pcmURL: URL) = try store.begin(
        target: "composer", createdAt: created)
    try pcm.write(to: retryStarted.pcmURL)
    let shortAudio = Data([5, 6])
    let retried = Dictation(
        begin: { _ in throw Dictation.StartFailure.notStarted },
        words: { _ in .init(text: " ") },
        refused: { false })
    retried.composes()
    retried.recoveryStore = store
    retried.restorePendingRecovery(id: retryStarted.recording.id, pcm: shortAudio)
    retried.fix { /* no-op */  }
    try await until { retried.phase == .rest }
    #expect(retried.problem == .notWrittenRetry(shortAudio))
    #expect(store.latestPending(forTarget: "composer")?.id == retryStarted.recording.id)
}
