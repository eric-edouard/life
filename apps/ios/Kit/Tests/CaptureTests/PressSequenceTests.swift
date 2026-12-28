@testable import Capture
import Foundation
import Testing
import Timeline

@Test func pressSequenceCountsFromTheLastAcceptedButton() throws {
    var presses = PressSequence()
    let at = CaptureInstant(millis: 1_800_000_000_000)
    let initial = presses.take(at: at, paused: false)
    let first = try #require(initial)
    #expect(presses.take(at: at.advanced(by: 2_999), paused: false) == nil)
    let next = presses.take(at: at.advanced(by: 4_000), paused: false)
    let second = try #require(next)
    #expect(second.id != first.id)
    #expect(second.previous == at)
}

@MainActor @Test func pressWaitsUnderWakeUntilDecidedEvenAfterRestart() throws {
    let file = URL.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: file) }
    let at = Date.now
    let press = ShortPress(id: UUID().uuidString, at: CaptureInstant(at), isPausedAtPress: false)
    let store = WakePresses(file: file)
    try store.hold(press, wake: at, pairing: "first")
    let restart = WakePresses(file: file)
    #expect(try restart.resolve(pairing: "first", liveOnly: true) { _ in true }.isEmpty)
    #expect(try restart.resolve(pairing: "first") { _ in nil }.isEmpty)
    #expect(try restart.resolve(pairing: "first") { $0 == at } == [press])
    #expect(try restart.resolve(pairing: "first") { _ in true }.isEmpty)
    let interrupted = WakePresses(file: file)
    #expect(try interrupted.resolve(pairing: "first") { _ in nil } == [press])
    try interrupted.queued(press.id, success: true)
    #expect(try WakePresses(file: file).resolve(pairing: "first") { _ in true }.isEmpty)
}

@MainActor @Test func pressDropsWhenWakeAskedOrPairingGoesAway() throws {
    let file = URL.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: file) }
    let store = WakePresses(file: file)
    let press = ShortPress(id: UUID().uuidString, at: CaptureInstant(.now), isPausedAtPress: false)
    try store.hold(press, wake: .now, pairing: "one")
    #expect(try store.resolve(pairing: "one") { _ in false }.isEmpty)
    #expect(try store.resolve(pairing: "one") { _ in true }.isEmpty)
    try store.hold(press, wake: .now, pairing: "one")
    #expect(try store.resolve(pairing: "two") { _ in true }.isEmpty)
    try store.hold(press, wake: .now, pairing: "one")
    try store.clear()
    #expect(try WakePresses(file: file).resolve(pairing: "one") { _ in true }.isEmpty)
}
