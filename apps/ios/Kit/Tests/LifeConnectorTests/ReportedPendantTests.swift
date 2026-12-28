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
