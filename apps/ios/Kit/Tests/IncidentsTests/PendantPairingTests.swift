import CaptureTypes
import Capture
import Foundation
import Testing

@testable import Incidents

private let pendant = UUID()

@Test func pairingIsLookingUntilThePendantAnswersAndPairedOnceItCaughtUp() {
    #expect(PendantPairing.of(connection: .idle, hasCaughtUp: false, hasGivenUp: false) == .looking)
    #expect(PendantPairing.of(connection: .scanning, hasCaughtUp: false, hasGivenUp: false) == .looking)
    #expect(PendantPairing.of(connection: .connecting(pendant), hasCaughtUp: false, hasGivenUp: false) == .pairing)
    #expect(PendantPairing.of(connection: .discovering(pendant), hasCaughtUp: false, hasGivenUp: false) == .pairing)
    #expect(PendantPairing.of(connection: .ready(pendant), hasCaughtUp: false, hasGivenUp: false) == .pairing)
    #expect(PendantPairing.of(connection: .ready(pendant), hasCaughtUp: true, hasGivenUp: false) == .paired)
    let rest = PendantPairing.of(connection: .resting(pendant), hasCaughtUp: true, hasGivenUp: false)
    #expect(rest == .paired)
}

@Test func givingUpWithNothingFoundAndAnotherAppHoldingItAreFailures() {
    #expect(
        PendantPairing.of(connection: .scanning, hasCaughtUp: false, hasGivenUp: true)
            == .failed(PendantPairing.nothingAnswered))
    // Found but never paired, or found then lost: its own failure, never an endless spinner.
    #expect(
        PendantPairing.of(connection: .connecting(pendant), hasCaughtUp: false, hasGivenUp: true)
            == .failed(PendantPairing.didNotPair))
    #expect(
        PendantPairing.of(connection: .pairingPending(pendant), hasCaughtUp: false, hasGivenUp: true)
            == .failed(PendantPairing.didNotPair))
    // Paired and waiting for its first sync: never given up.
    #expect(PendantPairing.of(connection: .ready(pendant), hasCaughtUp: false, hasGivenUp: true) == .pairing)
    #expect(
        PendantPairing.of(connection: .busyElsewhere(pendant), hasCaughtUp: false, hasGivenUp: false)
            == .failed("It did not answer. Another app may hold it. Close that connection and try again."))
}

@Test func theChecksPassedCountFoundThenPairedThenTheFirstSync() {
    #expect(PendantPairing.foundCount(connection: .scanning, hasCaughtUp: false) == 0)
    #expect(PendantPairing.foundCount(connection: .connecting(pendant), hasCaughtUp: false) == 1)
    #expect(PendantPairing.foundCount(connection: .ready(pendant), hasCaughtUp: false) == 2)
    #expect(PendantPairing.foundCount(connection: .resting(pendant), hasCaughtUp: true) == 3)
}

@Test func anOmiTooOldToAnswerSaysToUpdateItNotThatAnotherAppHoldsIt() {
    #expect(
        PendantPairing.of(
            connection: .busyElsewhere(pendant), hasCaughtUp: false, hasGivenUp: false, firmwareRevision: "3.0.19")
            == .failed(PendantPairing.firmwareTooOld("3.0.19")))
    // 3.0.21 answers: still another app.
    #expect(
        PendantPairing.of(
            connection: .busyElsewhere(pendant), hasCaughtUp: false, hasGivenUp: false, firmwareRevision: "3.0.21")
            == .failed("It did not answer. Another app may hold it. Close that connection and try again."))
}
