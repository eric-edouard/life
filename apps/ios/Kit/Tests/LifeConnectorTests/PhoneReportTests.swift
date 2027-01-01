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

@Test func onboardingRequiresFreshUnansweredReporting() throws {
    let raw = try wireText("life/read_settings.json")
    let view = try SettingsView.parsed(raw)
    #expect(view.reportingChoices?.count == 2)
    #expect(!view.canInviteReporting)
    let fresh = try SettingsView.parsed("{\"reportingUnanswered\":true," + raw.dropFirst())
    #expect(fresh.canInviteReporting)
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

@Test func usageTelemetryBuildersEncodeExactServerSchemaJson() throws {
    let encoder = JSONEncoder()
    encoder.outputFormatting = .sortedKeys
    let text = { (report: PhoneReport) in try #require(String(bytes: try encoder.encode(report), encoding: .utf8)) }

    #expect(
        try text(.appSession(startKind: "cold", durationBucket: "10-60s", build: "20261225.2215"))
            == #"{"durationBucket":"10-60s","event":"app_session","phoneBuild":"20261225.2215","platform":"ios","startKind":"cold"}"#
    )
    #expect(
        try text(.screenDwell(surface: "settings", prevSurface: "ask_life", dwellBucket: "2-10s", build: "bad"))
            == #"{"dwellBucket":"2-10s","event":"screen_dwell","platform":"ios","prevSurface":"ask_life","surface":"settings"}"#
    )
    #expect(
        try text(.readLatency(surface: "chat_list", bucketMs: "100-500ms", outcome: "ok", build: "20261225.2215"))
            == #"{"bucketMs":"100-500ms","event":"read_latency","outcome":"ok","phoneBuild":"20261225.2215","platform":"ios","surface":"chat_list"}"#
    )
    #expect(
        try text(.networkStateChanged(state: "online", durationBucket: "60-300s", build: "20261225.2215"))
            == #"{"durationBucket":"60-300s","event":"network_state_changed","phoneBuild":"20261225.2215","platform":"ios","state":"online"}"#
    )
    #expect(
        try text(.networkStateChanged(state: "offline", durationBucket: nil, build: nil))
            == #"{"event":"network_state_changed","platform":"ios","state":"offline"}"#
    )
    #expect(
        try text(.permissionState(permission: "notifications", state: "granted", build: "20261225.2215"))
            == #"{"event":"permission_state","permission":"notifications","phoneBuild":"20261225.2215","platform":"ios","state":"granted"}"#
    )
    #expect(
        try text(
            .workerRun(
                worker: "upload", outcome: "ok", attemptBucket: "1", durationBucket: "100-500ms",
                build: "20261225.2215"))
            == #"{"attemptBucket":"1","durationBucket":"100-500ms","event":"worker_run","outcome":"ok","phoneBuild":"20261225.2215","platform":"ios","worker":"upload"}"#
    )
    #expect(
        try text(.workerRun(worker: "upload", outcome: "retry", attemptBucket: nil, durationBucket: nil, build: nil))
            == #"{"event":"worker_run","outcome":"retry","platform":"ios","worker":"upload"}"#
    )
    #expect(
        try text(.workerRun(worker: "push_token", outcome: "failed", durationBucket: "0.5-2s", build: "bad"))
            == #"{"durationBucket":"0.5-2s","event":"worker_run","outcome":"failed","platform":"ios","worker":"push_token"}"#
    )
    #expect(
        try text(.pushEvent(kind: "token", outcome: "token_ok", build: "20261225.2215"))
            == #"{"event":"push_event","kind":"token","outcome":"token_ok","phoneBuild":"20261225.2215","platform":"ios"}"#
    )
    #expect(
        try text(.pushEvent(kind: "card", outcome: "received", build: nil))
            == #"{"event":"push_event","kind":"card","outcome":"received","platform":"ios"}"#
    )
    #expect(
        try text(.pushEvent(kind: "other", outcome: "deleted", build: "bad"))
            == #"{"event":"push_event","kind":"other","outcome":"deleted","platform":"ios"}"#
    )
}

@Test @MainActor func usageTrackerTracksSessionsDwellNetworkAndPermissions() throws {
    let t0 = Date(timeIntervalSince1970: 1_750_000_000)
    let tracker = PhoneReport.UsageTracker(build: "20261225.2215")

    // Cold then warm session.
    #expect(tracker.endSession(now: t0) == nil)
    tracker.beginSession(now: t0)
    let cold = try #require(tracker.endSession(now: t0.addingTimeInterval(25)))
    #expect(cold.event == "app_session")
    #expect(cold.startKind == "cold")
    #expect(cold.durationBucket == "10-60s")
    #expect(cold.phoneBuild == "20261225.2215")

    tracker.beginSession(now: t0.addingTimeInterval(30))
    let warm = try #require(tracker.endSession(now: t0.addingTimeInterval(35)))
    #expect(warm.startKind == "warm")
    #expect(warm.durationBucket == "2-10s")

    // Screen dwell on transition and leave.
    #expect(tracker.enterSurface("ask_life", now: t0) == nil)
    #expect(tracker.enterSurface("ask_life", now: t0.addingTimeInterval(5)) == nil)
    let dwell1 = try #require(tracker.enterSurface("chat_list", now: t0.addingTimeInterval(12)))
    #expect(dwell1.event == "screen_dwell")
    #expect(dwell1.surface == "ask_life")
    #expect(dwell1.prevSurface == nil)
    #expect(dwell1.dwellBucket == "10-60s")

    let dwell2 = try #require(tracker.leaveCurrentSurface(now: t0.addingTimeInterval(15)))
    #expect(dwell2.surface == "chat_list")
    #expect(dwell2.prevSurface == "ask_life")
    #expect(dwell2.dwellBucket == "2-10s")

    // Network transitions: initial seeds baseline, subsequent emit prior state's duration bucket.
    #expect(tracker.recordNetworkState("online", now: t0) == nil)
    #expect(tracker.recordNetworkState("online", now: t0.addingTimeInterval(5)) == nil)
    let off = try #require(tracker.recordNetworkState("offline", now: t0.addingTimeInterval(70)))
    #expect(off.event == "network_state_changed")
    #expect(off.state == "offline")
    #expect(off.durationBucket == "60-300s")
    let back = try #require(tracker.recordNetworkState("online", now: t0.addingTimeInterval(75)))
    #expect(back.state == "online")
    #expect(back.durationBucket == "2-10s")

    // Permission deduplication and granted -> denied => revoked.
    let granted = try #require(tracker.recordPermission("notifications", state: "granted"))
    #expect(granted.event == "permission_state")
    #expect(granted.permission == "notifications")
    #expect(granted.state == "granted")
    #expect(tracker.recordPermission("notifications", state: "granted") == nil)
    let revoked = try #require(tracker.recordPermission("notifications", state: "denied"))
    #expect(revoked.state == "revoked")
    #expect(tracker.recordPermission("notifications", state: "denied") == nil)

    // Read latency.
    let lat = tracker.readLatency(surface: "matter", durationSeconds: 0.75, outcome: "ok")
    #expect(lat.event == "read_latency")
    #expect(lat.surface == "matter")
    #expect(lat.bucketMs == "0.5-2s")
    #expect(lat.outcome == "ok")

    // Worker run and push events.
    let workerOk = tracker.workerRun(worker: "upload", outcome: "ok", durationSeconds: 0.75)
    #expect(workerOk.event == "worker_run")
    #expect(workerOk.worker == "upload")
    #expect(workerOk.outcome == "ok")
    #expect(workerOk.attemptBucket == nil)
    #expect(workerOk.durationBucket == "0.5-2s")
    #expect(workerOk.phoneBuild == "20261225.2215")
    #expect(workerOk.platform == "ios")

    let workerRetry = tracker.workerRun(worker: "upload", outcome: "retry", attemptBucket: "2")
    #expect(workerRetry.attemptBucket == "2")
    #expect(workerRetry.durationBucket == nil)

    let push = tracker.pushEvent(kind: "ask", outcome: "received")
    #expect(push.event == "push_event")
    #expect(push.kind == "ask")
    #expect(push.outcome == "received")
    #expect(push.phoneBuild == "20261225.2215")
    #expect(push.platform == "ios")
}

@MainActor @Test func pairedReportKeepsTheStartOfAnIntervalOutOfTheEvent() throws {
    let start = Date(timeIntervalSince1970: 1000)
    let tracker = PhoneReport.UsageTracker()
    tracker.beginSession(now: start)
    let end = start.addingTimeInterval(60)
    let session = try #require(tracker.endSession(now: end))
    let submission = PhoneReport.Submission(session, now: end)
    #expect(submission.at == 1_000_000)
    let body = try JSONEncoder().encode(submission.report)
    let fields = try #require(JSONSerialization.jsonObject(with: body) as? [String: Any])
    #expect(fields["began"] == nil)
}

@Test func aFailedDictationReportsCodesAloneAndWaitsForLife() throws {
    let report = PhoneReport.dictationFailure(
        phone: "model_missing", computer: "unreachable", languages: ["en", "Bonjour Ana"], missing: ["fr"],
        appleError: "speech:15", outcome: "failed", build: "20261231.1700")
    let encoder = JSONEncoder()
    encoder.outputFormatting = .sortedKeys
    #expect(
        String(bytes: try encoder.encode(report), encoding: .utf8)
            == #"{"appleError":"speech:15","computer":"unreachable","event":"dictation_failure","languages":"en","missing":"fr","outcome":"failed","phone":"model_missing","phoneBuild":"20261231.1700","platform":"ios"}"#
    )

    let suite = "held-reports-\(UUID().uuidString)"
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let held = HeldReports(defaults: defaults)
    let sent = PhoneReport.Submission(report)
    held.add([sent], for: "one")
    #expect(held.reports(for: "one") == [sent])
    #expect(held.reports(for: "two").isEmpty, "another pairing never sends it")
    held.add(Array(repeating: sent, count: 30), for: "one")
    #expect(held.reports(for: "one").count == 20)
    held.clear()
    #expect(held.reports(for: "one").isEmpty)

    // An older computer refuses it: kept without what it can't read, and offered again after an hour.
    let now = Date.now
    held.refused(sent, for: "one", now: now)
    #expect(held.reports(for: "one").map(\.report.appleError) == [nil] && held.due(for: "one", now: now).isEmpty)
    #expect(held.due(for: "one", now: now.addingTimeInterval(3_601)).count == 1)
    held.clear()
    held.refused(sent, for: "one", now: now.addingTimeInterval(8 * 86_400))
    #expect(held.reports(for: "one").isEmpty)
}
