import CaptureTypes
import Foundation
import PendantProtocol
import Testing

@testable import Incidents

@Test func omiSetupExplainsBothRedStatesAndKeepsTheSlowBlinkDistinctFromRecovery() throws {
    let looking = try #require(PendantLight.hint(.looking, kind: .omi))
    #expect(looking.contains("Steady red") && looking.contains("Blinking red slowly"))
    #expect(looking.contains("flashing green") && looking.contains("No light"))
    #expect(looking.contains("clock"))
    #expect(PendantLight.hint(.found, kind: .omi)?.contains("between syncs") == true)
    let lights = PendantLight.all(.omi)
    let steadyRed = try #require(lights.first { $0.id == "notConnected" })
    #expect(steadyRed.todo?.contains("no green") == true)
    let clock = try #require(lights.first { $0.id == "clock" })
    let recovery = try #require(lights.first { $0.id == "safeMode" })
    #expect(!clock.isProblem && recovery.isProblem)
    #expect(clock.lit(at: 0.5)?.colour == .red && clock.lit(at: 1.5) == nil)
    #expect(recovery.lit(at: 0.5) == nil)
}

@Test func bothDiscoveryDeadlinesOfferTheSameOmiRetryBeforeTheModelIsKnown() throws {
    for connection in [ConnectionState.scanTimedOut, .scanning] {
        let failure = try #require(
            PendantPairing.Failure.of(
                connection: connection, found: nil, hasCaughtUp: true, hasGivenUp: connection == .scanning))
        #expect(failure.missedScan)
        let help = try #require(failure.setupHelp(for: .omi))
        #expect(help.contains("blinking slowly") && help.contains("Charge") && help.contains("scan again"))
        #expect(help.contains("No light") && help.contains("Short red flash"))
        #expect(failure.setupHelp(for: .limitless) == nil)
    }
    for failure in [PendantPairing.Failure.didNotPair, .busyElsewhere, .firmwareTooOld] {
        #expect(!failure.missedScan && failure.setupHelp(for: .omi) == nil)
    }
}

@Test func everyHintTheScreensShowExistsForBothModels() {
    for kind in DeviceKind.allCases {
        for moment in PendantLight.Moment.allCases where !(kind == .omi && moment == .storageFull) {
            #expect(PendantLight.hint(moment, kind: kind)?.isEmpty == false, "\(kind) \(moment)")
        }
    }
    // An Omi's light shows nothing when its storage is full.
    #expect(PendantLight.hint(.storageFull, kind: .omi) == nil)
}

@Test func aLimitlessStuckOnSteadyRedIsToldHowToLeaveRecovery() throws {
    let red = try #require(PendantLight.all(.limitless).first { $0.id == "recovery" })
    #expect(red.isProblem && red.lit(at: 0.5)?.colour == .red && red.lit(at: 1.5)?.colour == .red)
    #expect(red.todo?.contains("until the light goes off") == true)
    for moment in [PendantLight.Moment.looking, .notConnected, .notAnswering] {
        #expect(PendantLight.hint(moment, kind: .limitless)?.contains("Steady red off the charger") == true)
    }
}

@Test func pairingAndProblemStatesMapToTheirHints() {
    #expect(PendantLight.Moment(.looking) == .looking)
    #expect(PendantLight.Moment(.choosing([])) == .choosing)
    #expect(PendantLight.Moment(.pairing) == .found)
    #expect(PendantLight.Moment(.paired) == nil)
    #expect(PendantLight.Moment(.failed("no")) == nil)
    #expect(PendantLight.Moment(CaptureCondition.outOfReach(lastContact: nil)) == .notConnected)
    #expect(PendantLight.Moment(CaptureCondition.noPendantFound(since: .now)) == .notConnected)
    #expect(PendantLight.Moment(CaptureCondition.noReply) == .notAnswering)
    #expect(PendantLight.Moment(CaptureCondition.busyElsewhere) == .busyElsewhere)
    #expect(PendantLight.Moment(CaptureCondition.pendantStorageFull) == .storageFull)
    // Healthy or unrelated to the light: no hint.
    #expect(PendantLight.Moment(CaptureCondition.bluetoothOff) == nil)
    #expect(PendantLight.Moment(CaptureCondition.checking(since: .now)) == nil)
}

@Test func everyLightNamesItsColoursInWordsAndHasAUniqueId() {
    for kind in DeviceKind.allCases {
        let lights = PendantLight.all(kind)
        #expect(Set(lights.map(\.id)).count == lights.count)
        for light in lights {
            let words = light.looks.lowercased()
            #expect(light.colours.allSatisfy { words.contains($0.rawValue) } || light.colours.isEmpty, "\(light.id)")
            #expect(!light.looks.contains("—") && !light.means.contains("—"))
        }
    }
}

@Test func aLightHoldsStillWithoutTimeAndBlinksItsPattern() {
    let storageFull = PendantLight.all(.limitless).first { $0.id == "storageFull" }!
    #expect(storageFull.lit(at: nil)?.colour == .red)
    #expect(storageFull.lit(at: 0.05)?.level == 1)
    #expect(storageFull.lit(at: 0.2) == nil)
    #expect(storageFull.lit(at: 4.0) == nil)
    let charging = PendantLight.all(.omi).first { $0.id == "charging" }!
    #expect(charging.lit(at: 0.5)?.colour == .green)
    #expect(charging.lit(at: 1.5)?.colour == .red)
    let off = PendantLight.all(.omi).first { $0.id == "off" }!
    #expect(off.lit(at: nil) == nil)
}

@Test func unknownModelNeverShowsTheOtherPendantsLightAndPowerIsDistinctFromPermission() {
    #expect(PendantLight.hint(.looking, kind: nil) == nil)
    #expect(PendantPairing.waitsForBluetooth(.bluetoothOff))
    #expect(!PendantPairing.waitsForBluetooth(.scanning))
    #expect(PendantPairing.Failure.bluetoothOff.words.contains("Settings › Bluetooth"))
    #expect(PendantPairing.Failure.bluetoothUnauthorized.words.contains("for Life"))
}
