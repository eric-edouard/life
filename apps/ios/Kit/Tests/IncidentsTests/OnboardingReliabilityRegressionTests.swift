import Capture
import CaptureTypes
import Foundation
import PendantProtocol
import Testing

@testable import Incidents

/// Consolidated M2c onboarding & pendant replacement reliability regressions:
/// covers live replacement retry retaining the same device, older-phone reclaim with uncertainty preserved,
/// Bluetooth powered off vs permission denied, unknown accessory never implying Limitless LED advice,
/// firmware eligibility matrix, stale discovery evidence never reporting paired, and no unsolicited
/// "Did the light change?" confirmation in RootView.
@Suite struct OnboardingReliabilityRegressionTests {
    @Test func replacementRetryAfterPairingPendingRetainsSameDeviceAndRecoversWithoutRescanning() {
        var machine = ConnectionMachine()
        _ = machine.handle(.availability(.poweredOn))
        _ = machine.handle(.discover)
        let target = DiscoveredPendant(id: UUID(), name: "Omi", rssi: -48)

        // Discovered -> connecting -> linkUp -> pairingPending (iOS Bluetooth prompt / Not paired on timeout).
        #expect(machine.handle(.discovered([target])) == [.stopScan, .connect(target.id)])
        _ = machine.handle(.linkUp(target.id))
        _ = machine.handle(.pairingRequired(target.id))
        #expect(machine.state == .pairingPending(target.id))
        #expect(
            PendantPairing.of(connection: machine.state, found: machine.found, hasCaughtUp: true, hasGivenUp: true)
                == .failed(PendantPairing.didNotPair))
        #expect(
            PendantPairing.Failure.of(
                connection: machine.state, found: machine.found, hasCaughtUp: true, hasGivenUp: true)
                == .didNotPair)

        // Tapping Try again disconnects and reconnects the EXACT same device without scanning for another.
        #expect(machine.handle(.retryPairing(target.id)) == [.disconnect])
        let reconnect = machine.handle(.disconnected(target.id, .linkLost(nil)))
        #expect(reconnect == [.connect(target.id)])
        #expect(!reconnect.contains(.scan))
        #expect(machine.device == target.id)

        // On retry, link comes up and reaches .ready -> .paired on the same device.
        _ = machine.handle(.linkUp(target.id))
        _ = machine.handle(.ready(target.id))
        #expect(machine.state == .ready(target.id))
        #expect(
            PendantPairing.of(connection: machine.state, found: machine.found, hasCaughtUp: true, hasGivenUp: false)
                == .paired)
    }

    @Test func olderPhoneReclaimingOmiPreservesUncertaintyAndNeverSpins() {
        let omi = UUID()
        let phase = PendantPairing.of(
            connection: .busyElsewhere(omi), found: nil, hasCaughtUp: false, hasGivenUp: false,
            kind: .omi, firmwareRevision: "3.0.21")
        guard case .failed(let message) = phase else {
            Issue.record("Expected actionable failure when another phone holds Omi, got \(phase)")
            return
        }
        // BLE cannot prove which remote host holds the connection: wording preserves uncertainty ("may").
        #expect(message.contains("may hold it"))
        #expect(
            PendantPairing.Failure.of(
                connection: .busyElsewhere(omi), found: nil, hasCaughtUp: false, hasGivenUp: false,
                kind: .omi, firmwareRevision: "3.0.21") == .busyElsewhere)
    }

    @Test func bluetoothPoweredOffAndPermissionDeniedStayDistinctAndNeverSpin() {
        let off = PendantPairing.Failure.of(
            connection: .bluetoothOff, found: nil, hasCaughtUp: true, hasGivenUp: false)
        let denied = PendantPairing.Failure.of(
            connection: .unauthorized, found: nil, hasCaughtUp: true, hasGivenUp: false)
        #expect(off == .bluetoothOff)
        #expect(denied == .bluetoothUnauthorized)
        #expect(off != denied)
        #expect(off?.needsBluetoothSettings == true)
        #expect(denied?.needsBluetoothSettings == true)
        #expect(off?.words != denied?.words)
        #expect(off?.words.contains("Settings › Bluetooth") == true)
        #expect(denied?.words.contains("for Life") == true)
        #expect(PendantPairing.waitsForBluetooth(.bluetoothOff))
        #expect(PendantPairing.waitsForBluetooth(.unauthorized))
        #expect(!PendantPairing.waitsForBluetooth(.scanning))
    }

    @Test func unknownAccessoryNeverImpliesLimitlessLEDAdvice() {
        for moment in PendantLight.Moment.allCases {
            #expect(
                PendantLight.hint(moment, kind: nil) == nil,
                "unknown accessory must never emit Limitless or Omi LED hint for \(moment)")
        }
    }

    @Test func firmwareEligibilityMatrixCoversIneligibleEligibleLiveOmiAndLimitless() {
        let id = UUID()
        // Ineligible Omi firmware / non-CV1 model: explicit cantUpdate guidance, never tells user to update.
        for (revision, model) in [("3.0.5", nil), ("2.0.10", nil), ("3.0.19", "Omi Glass")]
            as [(String, String?)]
        {
            let msg = PendantPairing.firmwareTooOld(revision, model: model)
            #expect(msg.hasSuffix(PendantPairing.cantUpdate))
            #expect(!msg.contains("Update it"))
        }
        // Eligible older Omi firmware (3.0.19): offers Life's update, never sends user to Omi app.
        let eligible = PendantPairing.firmwareTooOld("3.0.19")
        #expect(eligible.hasSuffix(PendantPairing.updateFirmware))
        #expect(!eligible.contains("Omi app"))
        // Supported legacy (3.0.20 / 3.0.21) and custody live-capable (3.0.24) Omi never fail firmware gate.
        for supported in ["3.0.20", "3.0.21", "3.0.24"] {
            #expect(
                PendantPairing.Failure.of(
                    connection: .busyElsewhere(id), found: nil, hasCaughtUp: false, hasGivenUp: false,
                    kind: .omi, firmwareRevision: supported) == .busyElsewhere)
        }
        // Limitless firmware is never misclassified as Omi firmwareTooOld.
        #expect(
            PendantPairing.Failure.of(
                connection: .busyElsewhere(id), found: nil, hasCaughtUp: false, hasGivenUp: false,
                kind: .limitless, firmwareRevision: "1.1.5") == .busyElsewhere)
    }

    @Test func discoveryWithoutPacketsOrStaleEvidenceNeverReportsPaired() {
        let pairedID = UUID()
        var status = CaptureStatus()
        status.deviceKind = .omi
        status.sync = .caughtUp(at: .now)
        for stale in [
            ConnectionState.idle,
            .scanning,
            .connecting(pairedID),
            .discovering(pairedID),
            .pairingPending(pairedID),
            .disconnected(pairedID, .linkLost(nil)),
            .ready(UUID()),
        ] {
            status.connection = stale
            let line = PendantPairing.setupStatus(status, paired: pairedID, kind: .omi)
            #expect(
                line?.contains("No current connection confirmed") == true,
                "stale state \(stale) must never claim confirmed live connection")
        }
        // Confirmed live link on matching device + kind reports named pendant confirmation.
        status.connection = .ready(pairedID)
        #expect(
            PendantPairing.setupStatus(status, paired: pairedID, kind: .omi)
                == "Omi is paired and connected to this iPhone.")
    }

    @Test func pendantOnboardingCompletesOnCurrentLinkAndFirstRecordingWithoutWaitingForOldAudioBacklog() {
        let omi = UUID()
        var status = CaptureStatus()
        status.deviceKind = .omi
        status.firmwareRevision = "3.0.21"
        status.connection = .ready(omi)
        status.sync = .caughtUp(at: .now)
        // Completes on current link + supported firmware + first recording regardless of preexisting upload queue.
        #expect(
            PendantPairing.of(
                connection: status.connection, found: status.foundPendant, hasCaughtUp: true, hasGivenUp: false,
                kind: .omi, firmwareRevision: status.firmwareRevision) == .paired)
        #expect(
            PendantPairing.setupStatus(status, paired: omi, kind: .omi)
                == "Omi is paired and connected to this iPhone.")
    }

    @Test func rootViewContainsNoUnsolicitedDidTheLightChangeConfirmation() throws {
        // Locate apps/ios/Life/Root/RootView.swift relative to this test file's source path.
        let thisFile = URL(fileURLWithPath: #filePath)
        let iosRoot =
            thisFile
            .deletingLastPathComponent()  // IncidentsTests
            .deletingLastPathComponent()  // Tests
            .deletingLastPathComponent()  // Kit
            .deletingLastPathComponent()  // ios
        let rootViewURL = iosRoot.appending(path: "Life/Root/RootView.swift")
        let source = try String(contentsOf: rootViewURL, encoding: .utf8)
        #expect(
            !source.contains("Did the light change?"),
            "automatic phone.pendantLight sync or reconnect must never trigger an unsolicited light confirmation in RootView"
        )
    }
}
