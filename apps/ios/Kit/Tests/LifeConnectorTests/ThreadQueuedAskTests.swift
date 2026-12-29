@testable import LifeCache
@testable import LifeThreadState
@testable import LifeTransport
@testable import LifeWire
import Foundation
import Synchronization
import Testing
import Wire

private func replyJSON(entry: Int, text: String) -> String {
    #"{"kind":"reply","entry":\#(entry),"text":"\#(text)","refs":[],"acts":[]}"#
}

/// Regression: a message queued behind an active turn survives closing the app, never overtakes an earlier waiting
/// ask, and is sent once with its persisted askKey once the active turn settles.
@MainActor @Test func queuedAskSurvivesRelaunchAndSendsOnceAfterEarlierAsk() async throws {
    let dir = FileManager.default.temporaryDirectory.appending(path: "queued-ask-\(UUID())")
    defer { try? FileManager.default.removeItem(at: dir) }
    let cache = ReadCache(directory: dir)

    // Launch 1: first ask stays in flight; user queues a follow-up behind it, then closes the app.
    let firstGate = Mutex<CheckedContinuation<String, any Error>?>(nil)
    let life1 = FakeLife()
    life1.asked = { _ in
        try await withCheckedThrowingContinuation { cont in
            firstGate.withLock { $0 = cont }
        }
    }
    let written = Date(timeIntervalSince1970: 1_798_000_000)
    let thread1 = LifeThread(api: life1, cache: cache, now: { written })
    let firstID = try #require(thread1.ask("First question", screen: MainSessionScreen()))
    try await until { firstGate.withLock { $0 != nil } }
    let queuedID = try #require(thread1.queueAsk("Follow-up after restart", screen: MainSessionScreen()))
    let queuedKey = try #require(thread1.queuedAsks.first?.askKey)
    #expect(thread1.queuedAsks.map(\.id) == [queuedID])
    await thread1.savesWritten()
    // Release the blocked task cleanly after persisting so nothing leaks.
    firstGate.withLock { $0?.resume(throwing: CancellationError()) }

    // Launch 2: fresh LifeThread over the same cache restores the queued ask.
    let sentCount = Mutex<Int>(0)
    let life2 = FakeLife()
    life2.asked = { _ in
        let n = sentCount.withLock { value -> Int in
            value += 1
            return value
        }
        return replyJSON(entry: n + 10, text: "Answer \(n).")
    }
    let thread2 = LifeThread(api: life2, cache: cache, now: { written.addingTimeInterval(3 * 3600) })
    #expect(thread2.queuedAsks.map(\.id) == [queuedID])
    #expect(thread2.queuedAsks.first?.askKey == queuedKey)

    // Before the earlier ask settles, drainNextQueuedAskIfIdle must not let the queued ask overtake it.
    thread2.drainNextQueuedAskIfIdle()
    #expect(thread2.queuedAsks.map(\.id) == [queuedID])
    #expect(life2.askedRequests.withLock { $0 }.isEmpty)

    // sendWaiting finishes the earlier ask first, then drains the queued follow-up once with its persisted askKey.
    await thread2.sendWaiting(screen: MainSessionScreen())
    try await until {
        thread2.queuedAsks.isEmpty
            && thread2.entries.contains { $0.words == "Follow-up after restart" && $0.phase == .answered }
    }
    await thread2.savesWritten()

    let words = life2.askedRequests.withLock { $0.compactMap(\.words) }
    let keys = life2.askedKeys.withLock { $0 }
    #expect(words == ["First question", "Follow-up after restart"])
    #expect(keys.count == 2)
    #expect(keys[1] == queuedKey)
    // Life hears when he wrote it, not when it left.
    #expect(life2.askedRequests.withLock { $0.last?.wroteAt } == MainSessionRequest.instant(written))
    #expect(thread2.entries.first { $0.id == firstID }?.phase == .answered)

    // Launch 3: relaunching after drain must not restore or resend the queued ask.
    let thread3 = LifeThread(api: FakeLife(), cache: cache)
    #expect(thread3.queuedAsks.isEmpty)
}

@MainActor @Test func startOverClearsPersistedQueuedAsks() async throws {
    let dir = FileManager.default.temporaryDirectory.appending(path: "queued-startover-\(UUID())")
    defer { try? FileManager.default.removeItem(at: dir) }
    let cache = ReadCache(directory: dir)

    let gate = Mutex<CheckedContinuation<String, any Error>?>(nil)
    let life = FakeLife()
    life.asked = { _ in
        try await withCheckedThrowingContinuation { cont in
            gate.withLock { $0 = cont }
        }
    }
    let thread = LifeThread(api: life, cache: cache)
    _ = thread.ask("Busy", screen: MainSessionScreen())
    try await until { gate.withLock { $0 != nil } }
    _ = thread.queueAsk("Queued before re-pair", screen: MainSessionScreen())
    await thread.savesWritten()
    #expect(thread.queuedAsks.count == 1)

    thread.startOver()
    await thread.savesWritten()
    gate.withLock { $0?.resume(throwing: CancellationError()) }

    #expect(thread.queuedAsks.isEmpty)
    #expect(LifeThread(api: FakeLife(), cache: cache).queuedAsks.isEmpty)
}
