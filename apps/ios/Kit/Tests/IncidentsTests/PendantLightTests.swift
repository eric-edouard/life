import CaptureTypes
import Foundation
import PendantProtocol
import Testing

@testable import Incidents

@Test func everyHintTheScreensShowExistsForBothModels() {
    for kind in DeviceKind.allCases {
        for moment in PendantLight.Moment.allCases where !(kind == .omi && moment == .storageFull) {
            #expect(PendantLight.hint(moment, kind: kind)?.isEmpty == false, "\(kind) \(moment)")
        }
    }
    // An Omi's light shows nothing when its storage is full.
    #expect(PendantLight.hint(.storageFull, kind: .omi) == nil)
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
