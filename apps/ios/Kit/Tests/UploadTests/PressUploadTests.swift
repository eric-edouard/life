import AudioPipeline
import Foundation
import ServerAPI
import Synchronization
import Testing
import Wire

@Test func pressUploadPostsOggAndReadsTurnsWithoutRewritingSpeakers() async throws {
    let host = "press-\(UUID().uuidString).test"
    let client = RebuildServer.client(host)
    let from = Date(timeIntervalSince1970: 1_800_000_000)
    let to = from.addingTimeInterval(1)
    let audio = try #require(
        try DictationRecording.oggOpus(
            pendantPackets: Array(repeating: Data([0xF8, 0xFF, 0xFE]), count: 50)))
    let turns = try await client.pressTurns(audio, from: from, to: to) { true }
    #expect(turns.map(\.who.rawValue) == ["other", "unsure"])
    #expect(turns.map(\.text) == ["Lunch?", "Noon."])
    let requests = RebuildServer.recordedRequests(host, "POST", "/dictation/press")
    #expect(requests.count == 1)
    let sent = try #require(requests.first)
    #expect(sent.body == audio)
    #expect(sent.query == "from=\(from.formatted(.wire))&to=\(to.formatted(.wire))")
}

@Test(arguments: [0, 400, 401, 403, 413, 503]) func pressUploadNeverRetriesAFailedCheck(status: Int) async {
    let host = "press-\(UUID().uuidString).test"
    let path = "/dictation/press"
    RebuildServer.hosts.withLock { $0[host, default: .init()].failures[path] = [status] }
    await #expect(throws: (any Error).self) {
        try await RebuildServer.client(host).pressTurns(Data([1]), from: .now, to: .now) { true }
    }
    #expect(RebuildServer.requests(host, "POST", path).count == 1)
}

@Test func pressUploadSendsNothingOnceTheClipMayNotLeave() async {
    let host = "press-\(UUID().uuidString).test"
    await #expect(throws: CancellationError.self) {
        try await RebuildServer.client(host).pressTurns(Data([1]), from: .now, to: .now) { false }
    }
    #expect(RebuildServer.requests(host, "POST", "/dictation/press").isEmpty)
}
