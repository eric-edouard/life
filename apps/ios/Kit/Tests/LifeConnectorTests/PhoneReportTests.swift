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
            == #"{"event":"onboarding_step_shown","platform":"ios","seconds":42,"step":"pendant"}"#)
    #expect(
        try text(.pendant("pendant_pairing_state", kind: "omi", seconds: 3, state: "scanning"))
            == #"{"event":"pendant_pairing_state","kind":"omi","platform":"ios","seconds":3,"state":"scanning"}"#)
    #expect(
        try text(.pendant("pendant_pairing_failed", kind: "limitless", seconds: -2, reason: "nothing_answered"))
            == #"{"event":"pendant_pairing_failed","kind":"limitless","platform":"ios","reason":"nothing_answered","seconds":0}"#
    )
    #expect(PhoneReport.step("done", "health", seconds: .infinity).seconds == 0)
    #expect(
        try text(#require(.pendantFirmware(kind: "limitless", revision: "1.1.20", seconds: 9)))
            == #"{"event":"pendant_firmware_read","firmware":"1.1.20","kind":"limitless","platform":"ios","seconds":9}"#
    )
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

@Test func phoneSetupObservationsAreBoundedAndNeverCarryWordsOrTimestamps() throws {
    let now = Date(timeIntervalSince1970: 1_750_000_000)
    var visit = PhoneReport.Screen(now: now, build: "20261220.2115")
    let staleReport = visit.sync("no_queue", newest: now.addingTimeInterval(-3600), now: now)
    let stale = try #require(staleReport)
    #expect(stale.words == "old")
    #expect(stale.phoneBuild == "20261220.2115")
    #expect(visit.sync("no_queue", newest: now.addingTimeInterval(-600), now: now) == nil)
    #expect(visit.sync("read_failed", newest: now, now: now)?.words == "unavailable")
    #expect(visit.sync("no_queue", newest: nil, now: now)?.words == "none")
    #expect(visit.sync("no_queue", newest: now.addingTimeInterval(120), now: now)?.words == "ahead")
    let ahead = visit.sync("no_queue", newest: now, storedThrough: now.addingTimeInterval(2040), now: now)
    #expect(ahead?.audioClock == "ahead")
    #expect(ahead?.words == "recent")
    #expect(visit.sync("no_queue", newest: now, storedThrough: now.addingTimeInterval(2010), now: now) == nil)
    #expect(visit.sync("no_queue", newest: now, storedThrough: now, now: now)?.audioClock == "not_ahead")
    let recoveryReport = visit.sync("no_queue", newest: now, now: now.addingTimeInterval(9))
    let recovery = try #require(recoveryReport)
    #expect(recovery.words == "recent")
    #expect(recovery.seconds == 9)
    let encoder = JSONEncoder()
    encoder.outputFormatting = .sortedKeys
    #expect(
        try #require(String(bytes: encoder.encode(recovery), encoding: .utf8))
            == #"{"audioClock":"unknown","event":"pendant_sync_state","phoneBuild":"20261220.2115","platform":"ios","seconds":9,"state":"no_queue","words":"recent"}"#
    )
    var voice = PhoneReport.Screen(now: now, build: "private version")
    let retryReport = voice.voice("retry", practice: false, now: now)
    let retry = try #require(retryReport)
    #expect(retry.phoneBuild == nil)
    #expect(retry.step == "voice")
    #expect(voice.voice("retry", practice: false) == nil)
    #expect(voice.voice("retry", practice: true)?.step == "hey_life")
    #expect(voice.voice("cancelled", practice: false)?.state == "cancelled")
    #expect(voice.voice("ready", practice: false)?.state == "ready")
}

@Test @MainActor func uiFailureTracksRetriesAcrossShownWithoutResetting() throws {
    let tracker = PhoneReport.FailureTracker(build: "20261225.0900")
    let shown1 = tracker.record("updates", action: "shown")
    #expect(shown1.event == "ui_failure")
    #expect(shown1.attempt == 1)
    #expect(shown1.platform == "ios")
    #expect(shown1.prevSurface == nil)
    #expect(tracker.record("updates", action: "retry").attempt == 1)
    // Re-showing the failure banner must not reset the retry counter.
    #expect(tracker.record("updates", action: "shown").attempt == 1)
    #expect(tracker.record("updates", action: "retry").attempt == 2)
    let next = tracker.record("backup", action: "retry")
    #expect(next.prevSurface == "updates")
    #expect(next.attempt == 1)
    tracker.clear("updates")
    #expect(tracker.record("updates", action: "retry").attempt == 1)
}
