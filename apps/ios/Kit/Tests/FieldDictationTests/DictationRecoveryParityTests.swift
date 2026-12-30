import FieldDictation
import Foundation
import Synchronization
import Testing

/// Regression tests for Gaps 103, 70, and 73 on iOS/Mac (`FieldDictation`).
@MainActor @Test func ordinaryFieldKeepsFailedAudioForRetry() async throws {
    let dir = FileManager.default.temporaryDirectory.appending(path: "field-retry-\(UUID())")
    defer { try? FileManager.default.removeItem(at: dir) }
    let store = DictationRecoveryStore(directory: dir)
    let pcm = Data(repeating: 0x2A, count: 32_000)
    let attempts = Mutex<Int>(0)

    let dictation = Dictation(
        begin: { _ in
            let started = try store.begin(target: "field:Note", createdAt: Date())
            try pcm.write(to: started.pcmURL)
            return DictationRun(level: { 0.5 }, recoveryID: started.recording.id) { pcm }
        },
        words: { _ in
            let n = attempts.withLock { v -> Int in
                v += 1
                return v
            }
            return n == 1 ? .init(text: "") : .init(text: "Recovered note")
        },
        refused: { false }
    )
    dictation.recoveryStore = store
    dictation.recoveryTarget = "field:Note"
    dictation.configure(for: .field, begin: dictation.begin, words: dictation.words, suspending: false)

    dictation.start()
    while dictation.phase != .listening { try await Task.sleep(for: .milliseconds(1)) }
    dictation.pause()
    while dictation.phase != .rest { try await Task.sleep(for: .milliseconds(1)) }

    #expect(dictation.problem == .notWrittenRetry(pcm))
    #expect(store.latestPending(forTarget: "field:Note") != nil)

    dictation.fix(openSettings: {})
    while dictation.phase != .rest { try await Task.sleep(for: .milliseconds(1)) }
    let landed = try #require(dictation.landed)
    #expect(landed.words == "Recovered note")
    dictation.confirmLanded(landed.recoveryID)
    #expect(store.latestPending(forTarget: "field:Note") == nil)
}

@MainActor @Test func interruptedTapPreservesEarlierSavedDictationAndRetryBanner() async throws {
    let dir = FileManager.default.temporaryDirectory.appending(path: "interrupted-tap-\(UUID())")
    defer { try? FileManager.default.removeItem(at: dir) }
    let store = DictationRecoveryStore(directory: dir)
    let savedPCM = Data(repeating: 0x11, count: 32_000)
    let earlier = try store.begin(target: "thread", createdAt: Date())
    try savedPCM.write(to: earlier.pcmURL)

    let dictation = Dictation(
        begin: { _ in
            let started = try store.begin(target: "thread", createdAt: Date())
            return DictationRun(level: { 0.2 }, recoveryID: started.recording.id) { Data() }
        },
        words: { _ in .init(text: "") },
        refused: { false }
    )
    dictation.recoveryStore = store
    dictation.recoveryTarget = "thread"
    dictation.restorePendingRecovery(id: earlier.recording.id, pcm: savedPCM, createdAt: earlier.recording.createdAt)
    #expect(dictation.problem == .notWrittenRetry(savedPCM))

    dictation.start()
    while dictation.phase != .listening { try await Task.sleep(for: .milliseconds(1)) }
    dictation.abortInterruptedStart()

    #expect(dictation.phase == .rest)
    #expect(dictation.problem == .notWrittenRetry(savedPCM))
    #expect(dictation.activeRecoveryID == earlier.recording.id)
    #expect(store.latestPending(forTarget: "thread")?.id == earlier.recording.id)
}

@MainActor @Test func inMemoryProblemExpiresAfterSevenDaysEvenAcrossRetries() async throws {
    let dir = FileManager.default.temporaryDirectory.appending(path: "expiry-\(UUID())")
    defer { try? FileManager.default.removeItem(at: dir) }
    let store = DictationRecoveryStore(directory: dir)
    let pcm = Data(repeating: 0x33, count: 32_000)
    let baseTime = Date(timeIntervalSinceReferenceDate: 800_000_000)
    let clock = Mutex<Date>(baseTime)
    let calls = Mutex<Int>(0)

    let dictation = Dictation(
        begin: { _ in
            let started = try store.begin(target: "thread", createdAt: clock.withLock { $0 })
            try pcm.write(to: started.pcmURL)
            return DictationRun(level: { 0.4 }, recoveryID: started.recording.id) { pcm }
        },
        words: { _ in
            calls.withLock { $0 += 1 }
            return .init(text: "")
        },
        refused: { false },
        now: { clock.withLock { $0 } }
    )
    dictation.recoveryStore = store
    dictation.recoveryTarget = "thread"
    dictation.configure(for: .composer, begin: dictation.begin, words: dictation.words, suspending: false)

    dictation.start()
    while dictation.phase != .listening { try await Task.sleep(for: .milliseconds(1)) }
    dictation.pause()
    while dictation.phase != .rest { try await Task.sleep(for: .milliseconds(1)) }
    #expect(dictation.problem == .notWrittenRetry(pcm))
    #expect(calls.withLock { $0 } == 1)

    // Retry on day 6 fails again; original timestamp must NOT reset to day 6.
    clock.withLock { $0 = baseTime.addingTimeInterval(6 * 86_400) }
    dictation.fix(openSettings: {})
    while dictation.phase != .rest { try await Task.sleep(for: .milliseconds(1)) }
    #expect(dictation.problem == .notWrittenRetry(pcm))
    #expect(calls.withLock { $0 } == 2)

    // Advance past day 7 from original recording: Retry must prune and never transcribe.
    clock.withLock { $0 = baseTime.addingTimeInterval(DictationRecoveryStore.keptFor + 60) }
    dictation.fix(openSettings: {})
    #expect(dictation.phase == .rest)
    #expect(dictation.problem == nil)
    #expect(calls.withLock { $0 } == 2)
    #expect(store.pending(forTarget: "thread", now: clock.withLock { $0 }).isEmpty)
}
