import Foundation
import LifeTransport
import LifeWire
import Testing

/// Developer reporting from the phone: only the fields `POST /reporting/phone` takes, whole seconds, no empty fields.
@Test func phoneReportsCarryFixedFieldsAndWholeSeconds() throws {
    let encoder = JSONEncoder()
    encoder.outputFormatting = .sortedKeys
    let text = { (report: PhoneReport) in try #require(String(bytes: try encoder.encode(report), encoding: .utf8)) }
    #expect(
        try text(.step("shown", "pendant", seconds: 41.6))
            == #"{"event":"onboarding_step_shown","seconds":42,"step":"pendant"}"#)
    #expect(
        try text(.pendant("pendant_pairing_state", kind: "omi", seconds: 3, state: "scanning"))
            == #"{"event":"pendant_pairing_state","kind":"omi","seconds":3,"state":"scanning"}"#)
    #expect(
        try text(.pendant("pendant_pairing_failed", kind: "limitless", seconds: -2, reason: "nothing_answered"))
            == #"{"event":"pendant_pairing_failed","kind":"limitless","reason":"nothing_answered","seconds":0}"#)
    #expect(PhoneReport.step("done", "health", seconds: .infinity).seconds == 0)
    #expect(
        try text(#require(.pendantFirmware(kind: "limitless", revision: "1.1.20", seconds: 9)))
            == #"{"event":"pendant_firmware_read","firmware":"1.1.20","kind":"limitless","seconds":9}"#)
}

/// A firmware version leaves as numbers alone, never the text a pendant sent around it.
@Test func aPendantsFirmwareIsReportedAsItsNumbersAlone() {
    #expect(PhoneReport.pendantFirmware(kind: "omi", revision: "v3.0.19-rc1", seconds: 0)?.firmware == "3.0.19")
    #expect(PhoneReport.pendantFirmware(kind: "limitless", revision: "1.1.5", seconds: 0)?.firmware == "1.1.5")
    #expect(PhoneReport.pendantFirmware(kind: "omi", revision: "unknown", seconds: 0) == nil)
    #expect(PhoneReport.pendantFirmware(kind: "omi", revision: "", seconds: 0) == nil)
}

/// The onboarding's one switch over developer reporting reads Life's `reporting.*` switches, on by default.
@Test func theOnboardingSwitchCoversEveryReportingSetting() throws {
    let view = try SettingsView.parsed(wireText("life/read_settings.json"))
    #expect(view.isReportingOn)
    #expect(view.reportingChanges(isOn: true).isEmpty)
    #expect(view.reportingChanges(isOn: false).map(\.key) == ["reporting.diagnostics", "reporting.analytics"])
    #expect(view.reportingChanges(isOn: false).allSatisfy { $0.value == .bool(false) })
}
