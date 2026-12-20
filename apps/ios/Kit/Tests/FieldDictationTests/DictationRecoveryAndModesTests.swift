import Foundation
@testable import FieldDictation
import LifeWire
@testable import ServerAPI
import Testing

private let kSampleLevel: Float = 0.2

@Test func remoteModeConsentIsPairingScopedAndRevokedWhenNarrowedToHostOrApple() throws {
    let suite: String = "PhoneDictationModeRemote.\(UUID().uuidString)"
    let defaults: UserDefaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }

    let pairA: PhoneDictationMode.Pairing = try #require(
        PhoneDictationMode.Pairing(lifeOrigin: "https://a.test", lifeClientID: "c1", voiceServerID: "v1"))
    let pairB: PhoneDictationMode.Pairing = try #require(
        PhoneDictationMode.Pairing(lifeOrigin: "https://a.test", lifeClientID: "c1", voiceServerID: "v2"))

    var coordinator = PhoneSettingsCoordinator(movedKeys: Set(PhoneSettingValues.keys), noPendantUnsent: false)
    let first: PhoneDictationMode.ReadOutcome = PhoneDictationMode.applyRead(
        phone: PhoneSettingValues(dictation: .remote), for: pairA,
        coordinator: &coordinator, in: defaults)
    #expect(!first.shouldResetHostOnLife)
    #expect(PhoneDictationMode.kept(for: pairA, in: defaults) == .remote)
    #expect(PhoneDictationMode.kept(for: pairB, in: defaults) == .appleOnDevice)

    // Narrowing remote -> host blocks stale read_settings returning remote.
    PhoneDictationMode.applyOwnerSelection(
        settingKey: PhoneDictationMode.settingKey, value: .string("host"),
        lifeOrigin: "https://a.test", lifeClientID: "c1", in: defaults)
    #expect(PhoneDictationMode.kept(for: pairA, in: defaults) == .pairedHost)
    let staleRemote: PhoneDictationMode.ReadOutcome = PhoneDictationMode.applyRead(
        phone: PhoneSettingValues(dictation: .remote), for: pairA,
        coordinator: &coordinator, in: defaults)
    #expect(!staleRemote.shouldResetHostOnLife)
    #expect(PhoneDictationMode.kept(for: pairA, in: defaults) == .pairedHost)

    // Voice server swap revokes consent and asks Life to reset.
    PhoneDictationMode.noteVoiceServerChanged(in: defaults)
    let afterSwap: PhoneDictationMode.ReadOutcome = PhoneDictationMode.applyRead(
        phone: PhoneSettingValues(dictation: .remote), for: pairB,
        coordinator: &coordinator, in: defaults)
    #expect(afterSwap.shouldResetHostOnLife)
    #expect(PhoneDictationMode.kept(for: pairB, in: defaults) == .appleOnDevice)
}

@MainActor @Test func recoveryStorePreservesAudioAcrossFailuresSuspendAndRestartUntilConfirmedLandOrDiscard()
    async throws
{
    let fileManager = FileManager()
    let dir: URL = fileManager.temporaryDirectory.appending(path: "dictation-recovery-\(UUID().uuidString)")
    defer { do { try fileManager.removeItem(at: dir) } catch { /* ignore cleanup error */  } }
    let store = DictationRecoveryStore(directory: dir)
    let created = Date.now
    let started: (recording: DictationRecoveryStore.PendingRecording, pcmURL: URL) = try store.begin(
        mode: .pairedHost, target: "composer", pairingScope: "scope", createdAt: created)
    let entry: DictationRecoveryStore.PendingRecording = started.recording
    let pcm = Data([10, 20, 30, 40])
    try pcm.write(to: started.pcmURL)

    // Failure keeps audio on disk and offers Try again.
    let run = Dictation(
        begin: { _ in
            DictationRun(level: { kSampleLevel }, recoveryID: entry.id, finish: { Data([9, 9]) })
        },
        words: { _ in "" },
        refused: { false })
    run.target = .composer
    run.recoveryStore = store
    run.start()
    try await until { run.phase == .listening }
    run.pause()
    try await until { run.phase == .rest }
    #expect(run.problem == .notWrittenRetry(Data([9, 9])))
    #expect(store.latestPending(forTarget: "composer")?.id == entry.id)

    // Suspend (navigation / routing change) never deletes the recovery file.
    run.suspend()
    #expect(store.latestPending(forTarget: "composer")?.id == entry.id)

    // Simulate relaunch with a fresh Dictation instance restoring the pending recovery file without auto-uploading.
    let relaunched = Dictation(
        begin: { _ in throw Dictation.StartFailure.notStarted },
        words: { _ in "recovered prompt" },
        refused: { false })
    relaunched.target = .composer
    relaunched.recoveryStore = store
    relaunched.prepareRecoveredAudio = { data in Data(data) }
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
        mode: .remote, target: "composer", pairingScope: "scope", createdAt: created)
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
    // A recording in a mode he since left: never offered again, so only its age can clear it.
    let old = try store.begin(
        mode: .remote, target: "composer", pairingScope: "pair1",
        createdAt: now.addingTimeInterval(-DictationRecoveryStore.keptFor - 1))
    try Data([1, 2]).write(to: old.pcmURL)
    let recent = try store.begin(
        mode: .appleOnDevice, target: "composer", pairingScope: nil, createdAt: now.addingTimeInterval(-60))
    try Data([3, 4]).write(to: recent.pcmURL)

    #expect(store.pending(now: now).map(\.id) == [recent.recording.id])
    #expect(!fileManager.fileExists(atPath: old.pcmURL.path))
    #expect(try fileManager.contentsOfDirectory(atPath: dir.path).count == 2, "the recent one's audio and metadata")
}

@Test func recoveryStoreIsolatesByChatModeAndPairingScope() throws {
    let fileManager = FileManager()
    let dir: URL = fileManager.temporaryDirectory.appending(path: "dictation-isolation-\(UUID().uuidString)")
    defer { do { try fileManager.removeItem(at: dir) } catch { /* ignore cleanup error */  } }
    let store = DictationRecoveryStore(directory: dir)
    let created = Date.now
    let pcm = Data([1, 2, 3, 4])

    // Chat A recording recorded on Apple never appears in Chat B or under Host/Remote.
    let chatA: (recording: DictationRecoveryStore.PendingRecording, pcmURL: URL) = try store.begin(
        mode: .appleOnDevice, target: "composer:chatA", pairingScope: "pair1", createdAt: created)
    try pcm.write(to: chatA.pcmURL)
    #expect(
        store.latestPending(forTarget: "composer:chatB", matchingMode: .appleOnDevice, pairingScope: "pair1") == nil)
    #expect(store.latestPending(forTarget: "composer:chatA", matchingMode: .pairedHost, pairingScope: "pair1") == nil)
    #expect(store.latestPending(forTarget: "composer:chatA", matchingMode: .remote, pairingScope: "pair1") == nil)
    #expect(
        store.latestPending(forTarget: "composer:chatA", matchingMode: .appleOnDevice, pairingScope: "pair1")?.id
            == chatA.recording.id)

    // Host recording bound to pair1 never appears under pair2.
    let hostA: (recording: DictationRecoveryStore.PendingRecording, pcmURL: URL) = try store.begin(
        mode: .pairedHost, target: "composer:ask", pairingScope: "pair1", createdAt: created)
    try pcm.write(to: hostA.pcmURL)
    #expect(store.latestPending(forTarget: "composer:ask", matchingMode: .pairedHost, pairingScope: "pair2") == nil)
    #expect(
        store.latestPending(forTarget: "composer:ask", matchingMode: .pairedHost, pairingScope: "pair1")?.id
            == hostA.recording.id
    )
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
        mode: .appleOnDevice, target: "composer:chat:whatsapp|alice", pairingScope: nil, createdAt: created)
    try pcm.write(to: started.pcmURL)
    let composer = Dictation(begin: noopBegin, words: { _ in "" }, refused: { false })
    composer.recoveryStore = store
    composer.restorePendingRecovery(id: started.recording.id, pcm: pcm)
    #expect(composer.problem?.hasSavedAudio == true)
    composer.suspend(clearProblem: true)
    #expect(composer.problem == nil)
    #expect(
        store.latestPending(
            forTarget: "composer:chat:whatsapp|alice", matchingMode: .appleOnDevice, pairingScope: nil)?.id
            == started.recording.id)

    // 2. Confirming an empty field land cleans up any recovery entry so nothing orphans on disk.
    let fieldStarted: (recording: DictationRecoveryStore.PendingRecording, pcmURL: URL) = try store.begin(
        mode: .appleOnDevice, target: "field", pairingScope: nil, createdAt: created)
    try pcm.write(to: fieldStarted.pcmURL)
    let field = Dictation(begin: noopBegin, words: { _ in "" }, refused: { false })
    field.recoveryStore = store
    field.confirmLanded(fieldStarted.recording.id)
    #expect(store.pending(forTarget: "field").isEmpty)
}
