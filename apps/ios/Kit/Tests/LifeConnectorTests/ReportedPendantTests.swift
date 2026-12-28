import Foundation
import ServerAPI
import Testing
import Wire

@Test func pendantReportsKeepRecordingAndBatteryEvidenceSeparate() throws {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    func facts(_ state: String, connection: String = "ready", age: Double = 0, charging: String = "unverified")
        throws -> ReportedPendant.Facts
    {
        let json = """
            {"connection":"\(connection)","recording":"\(state)","recordingKnownAt":"\(now.addingTimeInterval(-age).formatted(.wire))",
             "batteryPercent":12,"charging":"\(charging)","knownAt":"\(now.formatted(.wire))"}
            """
        return try JSONDecoder.wire.decode(ReportedPendant.self, from: Data(json.utf8)).facts(at: now)
    }

    let fresh = try facts("recording")
    #expect(fresh.isRecording == true)
    #expect(fresh.since == nil)
    #expect(fresh.isLow)
    #expect(try !facts("recording", charging: "charging").isLow)
    let stale = try facts("recording", age: 3600)
    #expect(stale.isRecording == nil)
    #expect(stale.lastRecording == true)
    #expect(stale.at == now.addingTimeInterval(-3600))
    #expect(stale.since == nil)
    #expect(stale.isBatteryCurrent)
    let away = try facts("recording", connection: "disconnected")
    #expect(away.isRecording == nil)
    #expect(!away.isLow)
    #expect(try facts("paused").isRecording == false)
    #expect(try facts("not_recording").isRecording == false)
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
}

@Test func pendantReportDecodesWithoutTheRestOfLiveStatus() async throws {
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
    let facts = try #require(report).facts(at: Date("2026-10-14T10:00:10Z", strategy: .iso8601))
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
    let report = await live.reportedPendant(keeping: nil)
    #expect(report?.facts(at: now).isRecording == true)
    let held = await (try client(502, "{}")).reportedPendant(keeping: report)
    #expect(held?.facts(at: now).isLow == true)
    #expect(held?.facts(at: now).isRecording == true)
    let stale = try #require(held).facts(at: now.addingTimeInterval(3600))
    #expect(stale.isRecording == nil)
    #expect(stale.lastRecording == true)
    #expect(stale.at == now)
    #expect(!stale.isBatteryCurrent)
    let incomplete = await (try client(200, "{}")).reportedPendant(keeping: held)
    #expect(incomplete == report)
    let cleared = await (try client(200, #"{"pendant":null}"#)).reportedPendant(keeping: held)
    #expect(cleared == nil)
}
