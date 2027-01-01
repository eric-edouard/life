import CaptureTypes
import PendantProtocol
import Capture
import Foundation
import Testing

@testable import Incidents

private let pendant = UUID()

@Test func pairingIsLookingUntilThePendantAnswersAndPairedOnceItCaughtUp() {
    #expect(PendantPairing.of(connection: .idle, found: pendant, hasCaughtUp: false, hasGivenUp: false) == .looking)
    #expect(PendantPairing.of(connection: .scanning, found: pendant, hasCaughtUp: false, hasGivenUp: false) == .looking)
    #expect(
        PendantPairing.of(connection: .connecting(pendant), found: pendant, hasCaughtUp: false, hasGivenUp: false)
            == .pairing)
    #expect(
        PendantPairing.of(connection: .discovering(pendant), found: pendant, hasCaughtUp: false, hasGivenUp: false)
            == .pairing)
    #expect(
        PendantPairing.of(connection: .ready(pendant), found: pendant, hasCaughtUp: false, hasGivenUp: false)
            == .pairing)
    #expect(
        PendantPairing.of(connection: .ready(pendant), found: pendant, hasCaughtUp: true, hasGivenUp: false) == .paired)
    let rest = PendantPairing.of(connection: .resting(pendant), found: pendant, hasCaughtUp: true, hasGivenUp: false)
    #expect(rest == .paired)
}

@Test func waitingForARememberedPendantNeverClaimsItWasFound() {
    for link in [ConnectionState.connecting(pendant), .disconnected(pendant, .connectFailed(nil))] {
        for found in [nil, UUID()] as [UUID?] {
            #expect(PendantPairing.of(connection: link, found: found, hasCaughtUp: true, hasGivenUp: false) == .looking)
            // It ends in "No pendant found", whose button scans again.
            #expect(
                PendantPairing.Failure.of(connection: link, found: found, hasCaughtUp: true, hasGivenUp: true)
                    == .nothingAnswered)
        }
    }
}

@Test func givingUpWithNothingFoundAndAnotherAppHoldingItAreFailures() {
    #expect(
        PendantPairing.of(connection: .scanning, found: pendant, hasCaughtUp: false, hasGivenUp: true)
            == .failed(PendantPairing.nothingAnswered))
    // Found but never paired, or found then lost: its own failure, never an endless spinner.
    #expect(
        PendantPairing.of(connection: .connecting(pendant), found: pendant, hasCaughtUp: false, hasGivenUp: true)
            == .failed(PendantPairing.didNotPair))
    #expect(
        PendantPairing.of(connection: .pairingPending(pendant), found: pendant, hasCaughtUp: false, hasGivenUp: true)
            == .failed(PendantPairing.didNotPair))
    // Paired and waiting for its first sync: never given up.
    #expect(
        PendantPairing.of(connection: .ready(pendant), found: pendant, hasCaughtUp: false, hasGivenUp: true) == .pairing
    )
    #expect(
        PendantPairing.of(connection: .busyElsewhere(pendant), found: pendant, hasCaughtUp: false, hasGivenUp: false)
            == .failed("It did not answer. Another app may hold it. Close that connection and try again."))
}

@Test func theChecksPassedCountFoundThenPairedThenTheFirstSync() {
    #expect(PendantPairing.foundCount(connection: .scanning, found: pendant, hasCaughtUp: false) == 0)
    #expect(PendantPairing.foundCount(connection: .connecting(pendant), found: pendant, hasCaughtUp: false) == 1)
    #expect(PendantPairing.foundCount(connection: .ready(pendant), found: pendant, hasCaughtUp: false) == 2)
    #expect(PendantPairing.foundCount(connection: .resting(pendant), found: pendant, hasCaughtUp: true) == 3)
}

@Test func anOmiTheFirmwareGateLetGoOfSaysToUpdateItNotThatAnotherAppHoldsIt() {
    let busy = ConnectionState.busyElsewhere(pendant)
    func phase(_ kind: DeviceKind?, _ revision: String?) -> PendantPairing {
        .of(
            connection: busy, found: pendant, hasCaughtUp: false, hasGivenUp: false, kind: kind,
            firmwareRevision: revision)
    }
    #expect(phase(.omi, "3.0.19") == .failed(PendantPairing.firmwareTooOld("3.0.19")))
    #expect(phase(.omi, nil) == .failed(PendantPairing.firmwareTooOld(nil)))
    #expect(PendantPairing.firmwareTooOld(nil).contains("couldn’t read this Omi’s firmware version"))
    #expect(!PendantPairing.firmwareTooOld("3.0.19").contains("Omi app"), "the Omi app can't always update it")
    // Only an Omi Life's update takes is told to update; below 3.0.6, or no CV1, it can't be used.
    #expect(PendantPairing.firmwareTooOld("3.0.19").hasSuffix(PendantPairing.updateFirmware))
    for (revision, model) in [("3.0.5", nil), ("3.0.19", "Omi Glass"), ("2.0.10", nil)] as [(String, String?)] {
        let words = PendantPairing.firmwareTooOld(revision, model: model)
        #expect(words.hasSuffix(PendantPairing.cantUpdate) && !words.contains("Update it"))
    }
    // Past the gate, a silent Omi or a Limitless Pendant is held by another app.
    let elsewhere = PendantPairing.failed(PendantPairing.Failure.busyElsewhere.words)
    #expect(phase(.omi, "3.0.21") == elsewhere)
    #expect(phase(.limitless, nil) == elsewhere)
    #expect(phase(nil, nil) == elsewhere)
}

@Test func aLimitlessPendantsVersionIsNeverAnOmisTooOld() {
    #expect(
        PendantPairing.Failure.of(
            connection: .busyElsewhere(pendant), found: pendant, hasCaughtUp: false, hasGivenUp: false,
            kind: .limitless,
            firmwareRevision: "1.1.5") == .busyElsewhere)
}

@Test func aFailedPairingHasOneReportedClass() {
    let of = { (c: ConnectionState, givenUp: Bool) in
        PendantPairing.Failure.of(connection: c, found: pendant, hasCaughtUp: true, hasGivenUp: givenUp)?.rawValue
    }
    #expect(of(.scanTimedOut, false) == "scan_timed_out")
    #expect(of(.scanning, true) == "nothing_answered")
    #expect(of(.pairingPending(pendant), true) == "did_not_pair")
    #expect(of(.busyElsewhere(pendant), false) == "busy_elsewhere")
    #expect(
        PendantPairing.Failure.of(
            connection: .busyElsewhere(pendant), found: pendant, hasCaughtUp: false, hasGivenUp: true, kind: .omi,
            firmwareRevision: "3.0.19") == .firmwareTooOld)
    #expect(of(.ready(pendant), true) == nil)
    #expect(of(.scanning, false) == nil)
    #expect(
        PendantPairing.of(connection: .scanning, found: pendant, hasCaughtUp: false, hasGivenUp: true)
            == .failed(PendantPairing.nothingAnswered))
    #expect(ConnectionState.pairingPending(pendant).caseName == "pairing_pending")
}

@Test func bluetoothBlockersFailImmediatelyInsteadOfSpinning() {
    for (connection, expected, needsSettings) in [
        (ConnectionState.bluetoothOff, PendantPairing.Failure.bluetoothOff, true),
        (.unauthorized, .bluetoothUnauthorized, true),
        (.unsupported, .bluetoothUnsupported, false),
    ] {
        let failure = PendantPairing.Failure.of(
            connection: connection, found: pendant, hasCaughtUp: true, hasGivenUp: false)
        #expect(failure == expected)
        #expect(failure?.needsBluetoothSettings == needsSettings)
        #expect(
            PendantPairing.of(connection: connection, found: pendant, hasCaughtUp: true, hasGivenUp: false)
                == .failed(expected.words))
    }
}

@Test func severalNearbyIsChoosingAndNeverGivenUp() {
    let heard = [DiscoveredPendant(id: UUID(), name: "Omi", rssi: -40), DiscoveredPendant(id: UUID(), name: "Omi")]
    for givenUp in [false, true] {
        #expect(
            PendantPairing.of(connection: .choosing(heard), found: pendant, hasCaughtUp: false, hasGivenUp: givenUp)
                == .choosing(heard)
        )
        #expect(
            PendantPairing.Failure.of(
                connection: .choosing(heard), found: pendant, hasCaughtUp: false, hasGivenUp: givenUp) == nil)
    }
    #expect(ConnectionState.choosing(heard).caseName == "scanning", "the heartbeat's enum has no such state")
}

@Test func setupDisplayKeepsActiveOmiUpdateVisibleEvenOnceKnownPendantMakesStatusAllowed() {
    // Real CoreBluetooth `.ready` on a 3.0.24 Omi sets `hasKnownPendant` (`isAllowed == true`) while
    // `omiUpdate.holdsPairing` hides the primary button: the update section must stay visible so onboarding never
    // deadlocks with zero actions on screen.
    let knownWithSetupUpdate = PendantPairing.SetupDisplay(
        hasStarted: true, isAllowed: true, hasFailure: false, holdsPairing: true, hasActiveUpdate: true)
    #expect(knownWithSetupUpdate.showsUpdateSection)
    #expect(!knownWithSetupUpdate.showsPairingBox)
    #expect(!knownWithSetupUpdate.showsPrimaryAction)

    // Completed/failed update after `.allowed` stays visible until dismissed, with primary action restored.
    let knownAfterUpdate = PendantPairing.SetupDisplay(
        hasStarted: false, isAllowed: true, hasFailure: false, holdsPairing: false, hasActiveUpdate: true)
    #expect(knownAfterUpdate.showsUpdateSection)
    #expect(!knownAfterUpdate.showsPairingBox)
    #expect(knownAfterUpdate.showsPrimaryAction)

    // Before tapping Pair with Bluetooth already off: pairing box shows the failure immediately.
    let bluetoothOff = PendantPairing.SetupDisplay(
        hasStarted: false, isAllowed: false, hasFailure: true, holdsPairing: false, hasActiveUpdate: false)
    #expect(bluetoothOff.showsPairingBox)
    #expect(bluetoothOff.showsPrimaryAction)

    // Idle before starting and with no failure/update: nothing extra shown.
    let idle = PendantPairing.SetupDisplay(
        hasStarted: false, isAllowed: false, hasFailure: false, holdsPairing: false, hasActiveUpdate: false)
    #expect(!idle.showsPairingBox && !idle.showsUpdateSection && idle.showsPrimaryAction)
}

@Test func onboardingSeparatesTheKnownPendantFromItsLiveLinkAndSync() {
    var status = CaptureStatus()
    status.deviceKind = .omi
    status.sync = .caughtUp(at: .now)
    status.connection = .connecting(pendant)
    #expect(PendantPairing.setupStatus(status, paired: nil, kind: .omi) == nil)
    func line() -> String? { PendantPairing.setupStatus(status, paired: pendant, kind: .omi) }
    for link in [ConnectionState.connecting(pendant), .disconnected(pendant, .linkLost(nil)), .ready(UUID()), .idle] {
        status.connection = link
        #expect(line()?.contains("No current connection confirmed") == true)
    }
    status.connection = .resting(pendant)
    #expect(line()?.contains("resting between syncs") == true)
    status.sync = .idle
    status.connection = .ready(pendant)
    #expect(line() == "Omi is paired and connected to this iPhone.")
    status.deviceKind = .limitless
    #expect(line()?.contains("No current connection confirmed") == true)
    #expect(
        PendantPairing.setupStatus(status, paired: pendant, kind: .limitless)
            == "Limitless is paired and connected to this iPhone.")
}
