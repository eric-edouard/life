@testable import Capture
import Foundation
import Testing
import Timeline

private let at = CaptureInstant(millis: 1_800_000_000_000)

private func button(_ ms: Int64 = 0, elapsed: UInt64 = 0, mode: PressMode = .recording) -> PressEvent {
    PressEvent(at: at.advanced(by: ms), mode: mode, stamp: UInt64(at.millis + ms), counter: 1, elapsed: elapsed)
}

@Test func pressSequenceCountsFromTheLastAcceptedButton() throws {
    var sequence = PressSequence()
    let initial = sequence.take(button())
    let first = try #require(initial)
    #expect(sequence.take(button(999, elapsed: 999)) == nil)
    let next = sequence.take(button(1_000, elapsed: 1_000))
    let second = try #require(next)
    #expect(second.id != first.id)
    #expect(second.previous == at)
}

@Test func pressAfterBackwardClockStepUsesElapsedTimeAndStartsFreshAudio() throws {
    var sequence = PressSequence()
    _ = sequence.take(button())
    #expect(sequence.take(button(-60_000, elapsed: 500)) == nil)
    let next = sequence.take(button(-59_000, elapsed: 4_000))
    let press = try #require(next)
    #expect(press.previous == nil)
    #expect(sequence.take(button(-55_000, elapsed: 8_000))?.previous == press.at)
}

private let mark = WakePresses.Mark(
    start: at.date.addingTimeInterval(-5), end: at.date.addingTimeInterval(-3),
    ask: UUID(), hasActivity: true)

@MainActor @Test func pressReceiptSurvivesAcknowledgementAndRejectsFirstStatusReplay() throws {
    let file = URL.temporaryDirectory.appending(path: UUID().uuidString)
    let store = WakePresses(file: file)
    let first = try #require(try store.accept(button(), wake: nil, pairing: "one"))
    store.queued(first.id, success: true)
    let restarted = WakePresses(file: file)
    #expect(try restarted.accept(button(elapsed: 6_000), wake: nil, pairing: "one") == nil)
    let next = try #require(try restarted.accept(button(7_000, elapsed: 7_000), wake: nil, pairing: "one"))
    #expect(next.previous == first.at)
    #expect(try restarted.accept(button(), wake: nil, pairing: "two") != nil)
    try restarted.clear()
}

@MainActor @Test func pressWaitsUnderWakeUntilDecidedEvenAfterRestart() throws {
    let file = URL.temporaryDirectory.appending(path: UUID().uuidString)
    let store = WakePresses(file: file)
    let press = try #require(try store.accept(button(), wake: mark, pairing: "first"))
    let restart = WakePresses(file: file)
    #expect(try restart.resolve(pairing: "first", liveOnly: true) { _ in true }.isEmpty)
    #expect(try restart.resolve(pairing: "first") { _ in nil }.isEmpty)
    let registration = try #require(try restart.unconfirmed(pairing: "first").first)
    #expect(registration.0 == mark)
    #expect(registration.1 == press.at.date)
    #expect(try restart.unconfirmed(pairing: "first").isEmpty)
    restart.retryMark(mark.start)
    #expect(try restart.unconfirmed(pairing: "first").first?.0 == mark)
    #expect(try restart.resolve(pairing: "first") { $0 == mark.start } == [press])
    #expect(try restart.resolve(pairing: "first") { _ in true }.isEmpty)
    let interrupted = WakePresses(file: file)
    #expect(try interrupted.resolve(pairing: "first") { _ in nil } == [press])
    interrupted.queued(press.id, success: true)
    #expect(try WakePresses(file: file).resolve(pairing: "first") { _ in true }.isEmpty)
    try interrupted.clear()
}

@MainActor @Test func pressDropsWhenWakeAskedOrPairingGoesAway() throws {
    let file = URL.temporaryDirectory.appending(path: UUID().uuidString)
    let store = WakePresses(file: file)
    _ = try store.accept(button(), wake: mark, pairing: "one")
    #expect(try store.resolve(pairing: "one") { _ in false }.isEmpty)
    #expect(try store.resolve(pairing: "one") { _ in true }.isEmpty)
    _ = try store.accept(button(4_000, elapsed: 4_000), wake: mark, pairing: "one")
    #expect(try store.resolve(pairing: "two") { _ in true }.isEmpty)
    _ = try store.accept(button(), wake: mark, pairing: "one")
    try store.clear()
    #expect(try WakePresses(file: file).resolve(pairing: "one") { _ in true }.isEmpty)
}

@MainActor @Test(arguments: [PressMode.recording, PressMode.unknown])
func pressRetriesRecordingUntilAcknowledged(mode: PressMode) throws {
    let file = URL.temporaryDirectory.appending(path: UUID().uuidString)
    let store = WakePresses(file: file)
    let press = try #require(try store.accept(button(mode: mode), wake: nil, pairing: "one"))
    #expect(press.mode == mode)
    #expect(try store.resolve(pairing: "one") { _ in nil } == [press])
    #expect(store.takeLive(press.id))
    store.queued(press.id, success: false)
    #expect(try store.resolve(pairing: "one") { _ in nil } == [press])
    #expect(!store.takeLive(press.id))
    let restart = WakePresses(file: file)
    #expect(try restart.resolve(pairing: "one") { _ in nil } == [press])
    #expect(!restart.takeLive(press.id))
    restart.queued(press.id, success: true)
    #expect(try restart.resolve(pairing: "one") { _ in nil }.isEmpty)
    try restart.clear()
}

@MainActor @Test func pausedPressPersistsThroughRestartOfflineAndFalseWakeUntilAcknowledged() throws {
    let file = URL.temporaryDirectory.appending(path: UUID().uuidString)
    let store = WakePresses(file: file)
    let press = try #require(try store.accept(button(mode: .paused), wake: mark, pairing: "one"))
    #expect(press.mode == .paused)
    // Held under wake until false-wake release.
    #expect(try store.resolve(pairing: "one") { _ in nil }.isEmpty)
    let released = try store.resolve(pairing: "one") { $0 == mark.start }
    #expect(released == [press])
    #expect(store.takeLive(press.id))
    // Offline send fails: stays saved for retry after restart.
    store.acknowledged(press.id, success: false)
    let restarted = WakePresses(file: file)
    #expect(try restarted.resolve(pairing: "one") { _ in nil } == [press])
    #expect(!restarted.takeLive(press.id))
    // Crash between server creating entry and ack: history reconciles it without re-sending.
    let crashed = WakePresses(file: file)
    try crashed.reconcileHistory([press.id], pairing: "one")
    #expect(try crashed.resolve(pairing: "one") { _ in nil }.isEmpty)
    try crashed.clear()
}

@MainActor @Test func unknownPressQueuesAtOnceAndResolvesOnFirstModeEvidenceOrExpiresAfterDay() throws {
    let file = URL.temporaryDirectory.appending(path: UUID().uuidString)
    let store = WakePresses(file: file)
    let press = try #require(try store.accept(button(mode: .unknown), wake: nil, pairing: "one"))
    // Goes to recording route at once.
    #expect(try store.resolve(pairing: "one") { _ in nil } == [press])
    store.queued(press.id, success: true)
    // Survives restart waiting for first mode evidence.
    let restarted = WakePresses(file: file)
    #expect(try restarted.resolve(pairing: "one", now: at.date.addingTimeInterval(60)) { _ in nil }.isEmpty)
    // Paused evidence turns it into a paused press under the same id.
    let becamePaused = try restarted.applyMode(.paused, pairing: "one", now: at.date.addingTimeInterval(60))
    #expect(becamePaused.count == 1)
    #expect(becamePaused[0].id == press.id)
    #expect(becamePaused[0].mode == .paused)
    restarted.acknowledged(press.id, success: true)
    #expect(try restarted.resolve(pairing: "one") { _ in nil }.isEmpty)

    // Recording evidence clears a queued unknown press with nothing more to do.
    let second = try #require(
        try restarted.accept(button(5_000, elapsed: 5_000, mode: .unknown), wake: nil, pairing: "one"))
    _ = try restarted.resolve(pairing: "one") { _ in nil }
    restarted.queued(second.id, success: true)
    #expect(try restarted.applyMode(.recording, pairing: "one", now: at.date.addingTimeInterval(60)).isEmpty)
    #expect(try restarted.applyMode(.paused, pairing: "one", now: at.date.addingTimeInterval(65)).isEmpty)

    // Unknown with no evidence is dropped after 24 h.
    let third = try #require(
        try restarted.accept(button(10_000, elapsed: 10_000, mode: .unknown), wake: nil, pairing: "one"))
    _ = try restarted.resolve(pairing: "one") { _ in nil }
    restarted.queued(third.id, success: true)
    let afterDay = third.at.date.addingTimeInterval(WakePresses.unknownMaxAge + 1)
    #expect(try restarted.applyMode(.paused, pairing: "one", now: afterDay).isEmpty)
    try restarted.clear()
}

@MainActor @Test(arguments: [false, true]) func pressFoundPausedWhileItsUploadIsQueuedIsKept(uploaded: Bool) throws {
    let file = URL.temporaryDirectory.appending(path: UUID().uuidString)
    let store = WakePresses(file: file)
    let press = try #require(try store.accept(button(mode: .unknown), wake: nil, pairing: "one"))
    #expect(try store.resolve(pairing: "one") { _ in nil } == [press])
    #expect(try store.applyMode(.paused, pairing: "one").map(\.id) == [press.id])
    // The upload answers only now: the press is still owed to Life as paused, once.
    store.queued(press.id, success: uploaded)
    #expect(try store.resolve(pairing: "one") { _ in nil }.isEmpty)
    #expect(try WakePresses(file: file).resolve(pairing: "one") { _ in nil }.map(\.mode) == [.paused])
    store.acknowledged(press.id, success: true)
    #expect(try WakePresses(file: file).resolve(pairing: "one") { _ in nil }.isEmpty)
    try store.clear()
}

@MainActor @Test func pressWriteFailureKeepsTheOriginalEventInMemory() throws {
    let directory = URL.temporaryDirectory.appending(path: UUID().uuidString)
    var errors = 0
    let store = WakePresses(file: directory.appending(path: "buttons"), onWriteError: { _ in errors += 1 })
    let press = try #require(try store.accept(button(), wake: nil, pairing: "one"))
    #expect(errors == 1)
    #expect(try store.resolve(pairing: "one") { _ in nil } == [press])
    #expect(store.takeLive(press.id))
    let next = try #require(try store.accept(button(4_000, elapsed: 4_000), wake: mark, pairing: "one"))
    #expect(next.previous == press.at)
    #expect(try store.resolve(pairing: "one") { _ in nil }.isEmpty)
    #expect(try store.resolve(pairing: "one") { _ in true } == [next])
}

@MainActor @Test func pressRepeatReplayedAtRestartDoesNotMoveTheBoundary() throws {
    let file = URL.temporaryDirectory.appending(path: UUID().uuidString)
    let store = WakePresses(file: file)
    _ = try store.accept(button(), wake: nil, pairing: "one")
    #expect(try store.accept(button(900, elapsed: 900), wake: nil, pairing: "one") == nil)
    let restart = WakePresses(file: file)
    #expect(try restart.accept(button(900, elapsed: 5_000), wake: nil, pairing: "one") == nil)
    let next = try #require(try restart.accept(button(6_000, elapsed: 6_000), wake: nil, pairing: "one"))
    #expect(next.previous == at)
    try restart.clear()
}

@MainActor @Test func pressRefusalEndsRestoredHoldWithoutAskingTwice() throws {
    let file = URL.temporaryDirectory.appending(path: UUID().uuidString)
    _ = try WakePresses(file: file).accept(button(), wake: mark, pairing: "one")
    let restart = WakePresses(file: file)
    #expect(try restart.unconfirmed(pairing: "one").count == 1)
    restart.retryMark(mark.start)
    #expect(try restart.unconfirmed(pairing: "one").count == 1)
    try restart.refused(mark, pairing: "one")
    let again = WakePresses(file: file)
    #expect(try again.unconfirmed(pairing: "one").isEmpty)
    #expect(try again.resolve(pairing: "one") { _ in true }.isEmpty)
    try again.clear()
}

@MainActor @Test(arguments: ["one", "two"]) func pressHeldAcrossDisconnectFollowsComputer(server: String) throws {
    let file = URL.temporaryDirectory.appending(path: UUID().uuidString)
    let store = WakePresses(file: file)
    let press = try #require(try store.accept(button(), wake: mark, pairing: "one"))
    store.disconnect()
    #expect(try store.unconfirmed(pairing: server).count == (server == "one" ? 1 : 0))
    #expect(try store.resolve(pairing: server) { _ in true } == (server == "one" ? [press] : []))
    #expect(!store.takeLive(press.id))
    try store.clear()
}
