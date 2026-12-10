@testable import LifeWire
import Foundation
import Testing

private let mac = PairedLife(origin: URL(string: "https://life.example")!, clientID: "client-1", generation: 2)
private let send = AnswerRequest(ref: "obs_1", options: ["send"])

private func route(
    _ request: AnswerRequest = send, for target: PairedLife? = mac, pairing: Int = 2, isRunning: Bool = false,
    running: AnswerRequest? = nil, mayQueue: Bool = true, isOutOfReach: Bool = false
) -> AnswerRoute {
    .of(
        request, for: target, pairing: pairing, isRunning: isRunning, running: running,
        delivery: mayQueue ? .queueIfOutOfReach : .sendNow,
        isOutOfReach: isOutOfReach)
}

/// Regression case answer-route-decision-table: every branch of `LifeStore.answer`'s gate, as it stood in the app.
@Test func anAnswerIsRefusedUnpairedAndNotPairedOnAStalePairing() {
    #expect(route(for: nil) == .refused)
    // Decided for no Life while one runs: the running answer's card is left as it is.
    #expect(route(for: nil, isRunning: true) == .notPaired)
    #expect(route(pairing: 3) == .notPaired)
    #expect(route(pairing: 3, isRunning: true, running: send) == .notPaired)
}

/// A send in flight is never replaced or queued over: the same answer gets its state, another is refused.
@Test func anAnswerRunningOnItsCardIsNeverSentTwiceOrQueuedOver() {
    #expect(route(isRunning: true, running: send) == .sameAnswerRunning)
    #expect(route(isRunning: true, running: .later("obs_1")) == .anotherAnswerRunning)
    // Running with no answer known on the card (its refusal as not paired): another.
    #expect(route(isRunning: true, running: nil) == .anotherAnswerRunning)
    #expect(route(isRunning: true, running: send, isOutOfReach: true) == .sameAnswerRunning)
}

/// Out of reach, a screen's tap is kept for the Mac it names; an Undo, a notification's answer, or a Life with no
/// client id is sent at once.
@Test func onlyAScreensAnswerToANamedMacIsQueuedWhileOutOfReach() {
    #expect(route(isOutOfReach: true) == .queued(mac, clientID: "client-1"))
    #expect(route(.undoing("obs_1"), isOutOfReach: true) == .sendNow(mac))
    #expect(route(mayQueue: false, isOutOfReach: true) == .sendNow(mac))
    let unnamed = PairedLife(origin: mac.origin, clientID: "", generation: 2)
    #expect(route(for: unnamed, isOutOfReach: true) == .sendNow(unnamed))
    let none = PairedLife(origin: mac.origin, generation: 2)
    #expect(route(for: none, isOutOfReach: true) == .sendNow(none))
    #expect(route() == .sendNow(mac))
}
