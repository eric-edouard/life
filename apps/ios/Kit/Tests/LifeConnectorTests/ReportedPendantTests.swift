import Foundation
import Incidents
import ServerAPI
import Testing
import Wire

@Test func pendantReportsKeepRecordingAndBatteryEvidenceSeparate() throws {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    func facts(
        _ state: String, connection: String = "ready", age: Double = 0, observationAge: Double? = nil,
        charging: String = "unverified"
    )
        throws -> ReportedPendant.Facts
    {
        let json = """
            {"connection":"\(connection)","recording":"\(state)","recordingKnownAt":"\(now.addingTimeInterval(-(observationAge ?? age)).formatted(.wire))",
             "batteryPercent":12,"charging":"\(charging)","knownAt":"\(now.addingTimeInterval(-age).formatted(.wire))"}
            """
        return try JSONDecoder.wire.decode(ReportedPendant.self, from: Data(json.utf8)).facts(at: now)
    }

    let fresh = try facts("recording", age: 60)
    #expect(fresh.isRecording == true)
    #expect(fresh.since == nil)
    #expect(fresh.isLow)
    #expect(try !facts("recording", charging: "charging").isLow)
    let repeated = try facts("recording", age: 60, observationAge: 7 * 3600)
    #expect(repeated.isRecording == true)
    #expect(repeated.at == now.addingTimeInterval(-7 * 3600))
    #expect(repeated.isBatteryCurrent)
    let typical = try facts("recording", age: 78 * 60, charging: "charging")
    #expect(typical.isRecording == true)
    #expect(typical.battery == 12)
    #expect(typical.batteryAt == now.addingTimeInterval(-78 * 60))
    #expect(!typical.isBatteryCurrent)
    #expect(typical.charge == .unknown)
    #expect(!typical.isLow)
    #expect(try facts("recording", age: 359, charging: "charging").charge == .charging)
    #expect(try !facts("recording", age: 361).isLow)
    let limit = ReportedPendant.overdueAfter
    #expect(try facts("recording", age: limit - 1).isRecording == true)
    let stale = try facts("recording", age: limit + 1)
    #expect(stale.isRecording == nil)
    #expect(stale.lastRecording == true)
    #expect(stale.at == now.addingTimeInterval(-limit - 1))
    #expect(stale.since == nil)
    #expect(!stale.isBatteryCurrent)
    let away = try facts("recording", connection: "disconnected")
    #expect(away.isRecording == nil)
    #expect(!away.isLow)
    #expect(away.battery == nil)
    #expect(try facts("paused").isRecording == false)
    #expect(try facts("not_recording", age: 78 * 60).isRecording == false)
    for state in ["unknown", "listening", "pause_requested", "failed"] {
        #expect(try facts(state).lastRecording == nil)
    }
}

@Test(arguments: [200, 403, 502])
func pendantReportNeverTreatsMissingEvidenceAsStopped(status: Int) async throws {
    let host = newHost()
    let session = Stub.session(host: host) { request in
        #expect(request.url.path == "/voice/status/live")
        #expect(request.method == "GET")
        #expect(request.url.query == nil)
        return .json(#"{"pendant":null}"#, status: status)
    }
    let url = try #require(URL(string: "https://\(host)/voice"))
    let client = ServerClient(server: { url }, session: session, token: { "test" })
    let report = try? await client.reportedPendant()
    #expect(report == nil)
}

@Test func pendantWordsNeedNoSpeakerMatch() throws {
    let json = """
        {"passages":[{"jobId":"a","startAt":"2026-10-14T10:00:00.000Z","voices":"done","turns":[
        {"turnIndex":0,"text":"Hello","speaker":{"state":"named","voice":"v","name":null,"isOwner":true}}]}],
        "wordless":{"blockedBy":null,"gatheringSeconds":0,"gaveUpSeconds":0,"queuedSeconds":0,"waitingSince":null,"writingSeconds":0}}
        """
    let latest = try JSONDecoder.wire.decode(LatestTurns.self, from: Data(json.utf8))
    let turn = try #require(latest.passages.first?.turns.first)
    #expect(turn.speaker.match == nil)
    #expect(turn.text == "Hello")
    var pending = latest
    pending.wordless.queuedSeconds = 42
    pending.passages[0].voices = .identifying
    let retained = try #require(pending.withoutProgress)
    #expect(retained.wordless.seconds == 0)
    #expect(retained.passages.first?.voices == .unknown)
    #expect(retained.passages.first?.turns.first == turn)
}

@Test func pendantReportDecodesAndroidWithoutLastKnownOrTheRestOfLiveStatus() async throws {
    let host = newHost()
    let session = Stub.session(host: host) { _ in
        .json(
            """
            {"pendant":{"connection":"ready","recording":"recording","recordingKnownAt":"2026-10-14T10:00:00.000Z",
            "batteryPercent":null,"charging":null,"knownAt":"2026-10-14T10:00:00.000Z"}}
            """)
    }
    let url = try #require(URL(string: "https://\(host)/voice"))
    let client = ServerClient(server: { url }, session: session, token: { "test" })
    let report = try await client.reportedPendant()
    // Android sends state alone, so the host projects observedAt into both timestamps.
    let facts = try #require(report).facts(at: Date("2026-10-14T11:18:00Z", strategy: .iso8601))
    #expect(facts.isRecording == true)
    #expect(facts.since == nil)
    #expect(facts.battery == nil)
    #expect(!facts.isLow)
}

@Test func pendantReportSurvivesFailureButAgesAndClearsOnNull() async throws {
    let now = try Date("2026-10-14T10:00:00Z", strategy: .iso8601)
    func client(_ status: Int, _ body: String) throws -> ServerClient {
        let host = newHost()
        let session = Stub.session(host: host) { _ in .json(body, status: status) }
        let url = try #require(URL(string: "https://\(host)/voice"))
        return ServerClient(server: { url }, session: session, token: { "test" })
    }
    let live = try client(
        200,
        """
        {"pendant":{"connection":"ready","recording":"recording","recordingKnownAt":"2026-10-14T10:00:00Z",
        "batteryPercent":12,"charging":null,"knownAt":"2026-10-14T10:00:00Z"}}
        """)
    let report = await PendantReports().refreshed(from: live)
    #expect(report.facts(at: now)?.isRecording == true)
    let unavailable = try client(502, "{}")
    let held = await report.refreshed(from: unavailable)
    #expect(held.facts(at: now)?.isLow == true)
    #expect(held.facts(at: now)?.isRecording == true)
    let stale = try #require(held.facts(at: now.addingTimeInterval(ReportedPendant.overdueAfter + 1)))
    #expect(stale.isRecording == nil)
    #expect(stale.lastRecording == true)
    #expect(stale.at == now)
    #expect(!stale.isBatteryCurrent)
    let offline = await held.refreshed(from: unavailable)
    #expect(offline.isHostAway)
    #expect(offline.facts(at: now)?.isRecording == nil)
    #expect(offline.facts(at: now)?.lastRecording == true)
    let back = await offline.refreshed(from: live)
    #expect(!back.isHostAway)
    #expect(back.facts(at: now)?.isRecording == true)
    let incomplete = await back.refreshed(from: try client(200, "{}"))
    #expect(incomplete.facts(at: now) == report.facts(at: now))
    let cleared = await incomplete.refreshed(from: try client(200, #"{"pendant":null}"#))
    #expect(cleared.facts(at: now) == nil)
}

@Test func pendantPlaceFollowsTheThreeRulesAndRejectsUnknownAskingPhone() {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    func report(isAskingPhone: Bool?, platform: ReportedPendant.Platform = .ios) -> ReportedPendant {
        ReportedPendant(
            batteryPercent: 80, charging: "unverified", connection: "ready",
            isAskingPhone: isAskingPhone, knownAt: now, linkedPlatform: platform,
            recording: "recording", recordingKnownAt: now)
    }

    let otherPhone = report(isAskingPhone: false, platform: .ios)
    let thisPhone = report(isAskingPhone: true, platform: .ios)
    let unknownPhone = report(isAskingPhone: nil, platform: .ios)

    // Rule 1: connected here always wins, even if another phone also reported.
    #expect(
        ReportedPendant.place(viewer: .iphone, isConnectedHere: true, hasKnownPendant: true, reported: otherPhone)
            == .here)
    #expect(
        ReportedPendant.place(viewer: .android, isConnectedHere: true, hasKnownPendant: true, reported: otherPhone)
            == .here)

    // Rule 2: not connected here, another paired phone holds it -> elsewhere (even when this phone remembers a pendant).
    #expect(
        ReportedPendant.place(viewer: .iphone, isConnectedHere: false, hasKnownPendant: false, reported: otherPhone)
            == .elsewhere(otherPhone))
    #expect(
        ReportedPendant.place(viewer: .iphone, isConnectedHere: false, hasKnownPendant: true, reported: otherPhone)
            == .elsewhere(otherPhone))
    #expect(
        ReportedPendant.place(viewer: .android, isConnectedHere: false, hasKnownPendant: false, reported: otherPhone)
            == .elsewhere(otherPhone))

    // Unknown asking phone never gives elsewhere on a phone.
    #expect(
        ReportedPendant.place(viewer: .iphone, isConnectedHere: false, hasKnownPendant: false, reported: unknownPhone)
            == .none)
    #expect(
        ReportedPendant.place(viewer: .iphone, isConnectedHere: false, hasKnownPendant: true, reported: unknownPhone)
            == .here)
    #expect(
        ReportedPendant.place(viewer: .android, isConnectedHere: false, hasKnownPendant: false, reported: unknownPhone)
            == .none)

    // This phone is the holder (just currently disconnected): today's behaviour.
    #expect(
        ReportedPendant.place(viewer: .iphone, isConnectedHere: false, hasKnownPendant: true, reported: thisPhone)
            == .here)
    #expect(
        ReportedPendant.place(viewer: .iphone, isConnectedHere: false, hasKnownPendant: false, reported: thisPhone)
            == .none)

    // Rule 3: no report -> today's behaviour.
    #expect(
        ReportedPendant.place(viewer: .iphone, isConnectedHere: false, hasKnownPendant: true, reported: nil) == .here)
    #expect(
        ReportedPendant.place(viewer: .iphone, isConnectedHere: false, hasKnownPendant: false, reported: nil) == .none)

    // Mac viewer: any report is elsewhere (isAskingPhone is absent on Mac), nil is none.
    #expect(
        ReportedPendant.place(viewer: .mac, isConnectedHere: false, hasKnownPendant: false, reported: unknownPhone)
            == .elsewhere(unknownPhone))
    #expect(ReportedPendant.place(viewer: .mac, isConnectedHere: false, hasKnownPendant: false, reported: nil) == .none)
}

@Test func reportedPendantWordsAndNamesCoverEveryViewerAndPlatform() throws {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    func report(_ platform: ReportedPendant.Platform, recording: String = "recording", age: Double = 0)
        -> ReportedPendant
    {
        ReportedPendant(
            batteryPercent: 50, charging: "unverified", connection: "ready",
            isAskingPhone: false, knownAt: now.addingTimeInterval(-age), linkedPlatform: platform,
            recording: recording, recordingKnownAt: now.addingTimeInterval(-age))
    }

    // Names & linked lines.
    #expect(report(.ios).linkedLine(for: .iphone) == "Linked to your other iPhone")
    #expect(report(.android).linkedLine(for: .iphone) == "Linked to your Android phone")
    #expect(report(.unknown).linkedLine(for: .iphone) == "Linked to your other phone")
    #expect(report(.ios).linkedLine(for: .android) == "Linked to your iPhone")
    #expect(report(.android).linkedLine(for: .android) == "Linked to your other phone")
    #expect(report(.unknown).linkedLine(for: .android) == "Linked to your other phone")
    #expect(report(.ios).linkedLine(for: .mac) == "Linked to your iPhone")
    #expect(report(.android).linkedLine(for: .mac) == "Linked to your Android phone")
    #expect(report(.unknown).linkedLine(for: .mac) == "Linked to your phone")

    // "I don't use one" line while another phone still holds it.
    #expect(
        report(.ios).stillLinkedLine(for: .iphone)
            == "Still linked to your other iPhone. If you no longer have that phone, remove it in Connected apps.")
    #expect(
        report(.ios).stillLinkedLine(for: .android)
            == "Still linked to your iPhone. If you no longer have that phone, remove it in Connected apps.")

    // Pair-here row title.
    #expect(ReportedPendant.pairHereTitle(for: .iphone) == "Pair a pendant here")
    #expect(ReportedPendant.pairHereTitle(for: .android) == "Pair a pendant here")
    #expect(ReportedPendant.pairHereTitle(for: .mac) == nil)

    // State lines: never a start time.
    let recordingFacts = report(.ios, recording: "recording").facts(at: now)
    #expect(ReportedPendant.stateLine(facts: recordingFacts, moment: { _ in "2:24 PM" }) == "Recording")
    let pausedFacts = report(.ios, recording: "paused").facts(at: now)
    #expect(ReportedPendant.stateLine(facts: pausedFacts, moment: { _ in "2:24 PM" }) == "Paused")
    let oldRecordingFacts = report(.ios, recording: "recording", age: ReportedPendant.overdueAfter + 60).facts(at: now)
    #expect(
        ReportedPendant.stateLine(facts: oldRecordingFacts, moment: { _ in "2:24 PM" }) == "Was recording at 2:24 PM")
    let oldPausedFacts = report(.ios, recording: "paused", age: ReportedPendant.overdueAfter + 60).facts(at: now)
    #expect(
        ReportedPendant.stateLine(facts: oldPausedFacts, moment: { _ in "2:24 PM" }) == "Wasn’t recording at 2:24 PM")
    #expect(ReportedPendant.stateLine(facts: nil, moment: { _ in "2:24 PM" }) == "Recording status unknown")

    // Wire decoding of linkedPlatform & isAskingPhone.
    let wire = """
        {"connection":"ready","recording":"recording","recordingKnownAt":"2026-10-14T10:00:00.000Z",
         "batteryPercent":40,"charging":"unverified","knownAt":"2026-10-14T10:00:00.000Z",
         "linkedPlatform":"android","isAskingPhone":false}
        """
    let decoded = try JSONDecoder.wire.decode(ReportedPendant.self, from: Data(wire.utf8))
    #expect(decoded.linkedPlatform == .android)
    #expect(decoded.isAskingPhone == false)
}

@Test func pendantReportsClassifyOutOfReachReason() async throws {
    func client(_ status: Int) throws -> ServerClient {
        let host = newHost()
        let session = Stub.session(host: host) { _ in .json("{}", status: status) }
        let url = try #require(URL(string: "https://\(host)/voice"))
        return ServerClient(server: { url }, session: session, token: { "test" })
    }
    let unknown = try client(401)
    let once = await PendantReports().refreshed(from: unknown)
    let twice = await once.refreshed(from: unknown)
    #expect(twice.isHostAway)
    #expect(twice.outOfReachReason == "Your computer doesn’t know this phone right now.")
}

@Test func noReadsWhileConnectedHereAndBothPhonesRememberPendant() {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    #expect(!ReportedPendant.shouldRead(isConnectedHere: true))
    #expect(ReportedPendant.shouldRead(isConnectedHere: false))

    // Both phones remember a pendant; Phone A is connected, Phone B is not.
    let fromPhoneA = ReportedPendant(
        batteryPercent: 90, charging: "unverified", connection: "ready",
        isAskingPhone: false, knownAt: now, linkedPlatform: .ios,
        recording: "recording", recordingKnownAt: now)
    let phoneA = ReportedPendant.place(
        viewer: .iphone, isConnectedHere: true, hasKnownPendant: true, reported: fromPhoneA)
    let phoneB = ReportedPendant.place(
        viewer: .iphone, isConnectedHere: false, hasKnownPendant: true, reported: fromPhoneA)
    #expect(phoneA == .here)
    #expect(phoneB == .elsewhere(fromPhoneA))
}
