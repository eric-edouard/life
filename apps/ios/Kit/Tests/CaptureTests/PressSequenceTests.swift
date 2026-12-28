@testable import Capture
import Foundation
import Testing
import Timeline

private let at = CaptureInstant(millis: 1_800_000_000_000)

private func button(_ ms: Int64 = 0, elapsed: UInt64 = 0, paused: Bool = false) -> PressEvent {
    PressEvent(at: at.advanced(by: ms), paused: paused, stamp: UInt64(at.millis + ms), counter: 1, elapsed: elapsed)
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

private let mark = WakePresses.Mark(start: at.date.addingTimeInterval(-5), end: at.date.addingTimeInterval(-3),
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

@MainActor @Test(arguments: [false, true]) func pressRetriesOnlyTheRecordingUntilAcknowledged(paused: Bool) throws {
    let file = URL.temporaryDirectory.appending(path: UUID().uuidString)
    let store = WakePresses(file: file)
    let press = try #require(try store.accept(button(paused: paused), wake: nil, pairing: "one"))
    #expect(press.isPausedAtPress == paused)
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
