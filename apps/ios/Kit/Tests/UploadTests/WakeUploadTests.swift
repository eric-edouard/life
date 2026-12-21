import AudioPipeline
import CaptureTypes
import Foundation
@testable import ServerAPI
import Synchronization
import Testing
import Timeline
@testable import Upload
import Wire

/// In the background a fragment is followed by a rest as long as it took; while a "Hey Life" wake is open the next one
/// goes at once, so the wake's words are not held behind the rest (21 Dec 2026: a 4 s rest after a 4 s send).
@Test(arguments: [false, true]) func aWakeSendsFragmentsWithoutTheBackgroundRest(isHurried: Bool) async throws {
    let host = "hurry-\(isHurried)-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<15)
    let rests = Mutex(0)
    let uploader = try Uploader(
        source: fixture.source, scanner: try fixture.scanner(), client: RebuildServer.client(host),
        directory: fixture.directory.appending(path: "upload"), flushes: false, rendersAudio: false,
        inBackground: { true }, canRunHeavyWork: { true }, canSendSpeech: { true },
        rest: { _ in rests.withLock { $0 += 1 } })
    if isHurried { await uploader.hurry(until: .now + .seconds(60)) }
    try await uploader.run(savedThrough: at(400).date)
    #expect(RebuildServer.requests(host, "PUT", "/sources/pendant-1/speech/").count == 1)
    #expect(rests.withLock { $0 } == (isHurried ? 0 : 1))
}

/// A "Hey Life" wake inside continuous speech: the speech before its greeting goes on its own, and his ask goes at his
/// end of speech, neither waiting for heard-through (entry 326, 21 Dec 2026: one 54 s fragment, held for a pause).
@Test func aWakesCutsSendItsAskWithoutWaitingForHeardThrough() async throws {
    let host = "wake-cuts-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<15)
    let uploader = try makeUploader(fixture, host: host)
    // Nothing heard yet from the Pendant's status: without a cut, speech still going on waits.
    try await uploader.run(savedThrough: nil)
    #expect(RebuildServer.requests(host, "PUT", "/sources/pendant-1/speech/").isEmpty)
    await uploader.noteCut(at: at(3))
    await uploader.noteCut(at: at(8.4))
    try await uploader.run(savedThrough: nil)
    let sent = RebuildServer.requests(host, "PUT", "/sources/pendant-1/speech/")
    #expect(try sent.map { try metadata($0.body)["pages"] as? [[Int]] } == [[[0, 2]], [[3, 8]]])
    #expect(await uploader.cutInstants.isEmpty, "both did their work")
    // The speech after his ask waits for the normal rules.
    try await uploader.run(savedThrough: nil)
    #expect(RebuildServer.requests(host, "PUT", "/sources/pendant-1/speech/").count == 2)
}

/// A lead cut landing on an exact page boundary retires once the page before it went and never slices the next page.
@Test func aBoundaryLeadCutRetiresWithoutSplittingTheNextPage() async throws {
    let host = "wake-boundary-cut-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<10)
    let uploader = try makeUploader(fixture, host: host)
    await uploader.noteCut(at: at(3))
    try await uploader.run(savedThrough: nil)
    let sent = RebuildServer.requests(host, "PUT", "/sources/pendant-1/speech/")
    #expect(try sent.map { try metadata($0.body)["pages"] as? [[Int]] } == [[[0, 2]]])
    #expect(await uploader.cutInstants.isEmpty)
    try await uploader.run(savedThrough: nil)
    #expect(RebuildServer.requests(host, "PUT", "/sources/pendant-1/speech/").count == 1)
}

/// While ordinary archive speech uploads are outstanding, a seeded live preview still starts and returns over its
/// independent `/dictation/hey-life` endpoint without reordering or losing ordinary archive uploads.
@Test(.timeLimit(.minutes(1))) func livePreviewStartsWhileOrdinaryArchiveUploadsAreOutstanding() async throws {
    let host = "live-preview-backlog-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<15)
    let client = RebuildServer.client(host)
    let uploader = try makeUploader(fixture, host: host)

    // Hold the ordinary archive fragment upload so archive backlog stays in flight.
    let archivePrefix = "/sources/pendant-1/speech/"
    RebuildServer.hold(host, archivePrefix)
    let archiveTask = Task { try await uploader.run(savedThrough: at(400).date) }
    await RebuildServer.waitForRequest(host, "PUT", archivePrefix)

    // While archive upload is blocked, a live triggering page arrives and seeds HeyLifeLiveWords.
    let wakeAt = Date(timeIntervalSince1970: 1_800_000_000)
    let live = HeyLifeLiveWords(every: .seconds(5))
    let packets = Array(repeating: Data([0xF8, 0xFF, 0xFE]), count: 50)
    live.observe(
        packets: packets,
        deviceTimeMillis: Int64((wakeAt.addingTimeInterval(-0.5).timeIntervalSince1970 * 1000).rounded()),
        receivedAt: wakeAt.addingTimeInterval(0.5),
        pageIndex: 100)
    let ask = UUID()
    let previewWords = Mutex<[String]>([])
    live.follow(
        listening: ask,
        since: wakeAt,
        hear: { ogg, from, endDate in
            do { return .words(try await client.heyLifeWords(ogg, from: from, to: endDate)) } catch { return .held }
        },
        words: { text, _ in previewWords.withLock { $0.append(text) } })

    await RebuildServer.waitForRequest(host, "POST", "/dictation/hey-life")
    for _ in 0..<400 where previewWords.withLock({ $0.isEmpty }) {
        try? await Task.sleep(for: .milliseconds(5))
    }
    #expect(previewWords.withLock { $0 } == ["Hey Life, check my flights"])
    // Ordinary archive upload is still outstanding; timeline sentThrough has not advanced yet.
    #expect(RebuildServer.requests(host, "PUT", "/sources/pendant-1/timeline").isEmpty)

    live.follow(listening: nil, since: nil, hear: { _, _, _ in .stop }, words: { _, _ in _ = () })
    // Release the archive upload and verify ordinary pages finish cleanly and contiguously.
    RebuildServer.release(host, archivePrefix)
    try await archiveTask.value
    let sent = RebuildServer.requests(host, "PUT", "/sources/pendant-1/speech/")
    #expect(try sent.map { try metadata($0.body)["pages"] as? [[Int]] } == [[[0, 14]]])
    #expect(RebuildServer.requests(host, "PUT", "/sources/pendant-1/timeline").count == 1)
}

/// While ordinary archive speech uploads are held, an initial short question fully inside the triggering page still
/// reaches `/dictation/hey-life/verified` with its exact trimmed snapshot and conservative Mac bounds, even with no
/// preview hearing, and releases archive uploads cleanly and contiguously afterward.
@Test(.timeLimit(.minutes(1))) func initialShortQuestionReachesVerifierWhileArchiveUploadIsHeld() async throws {
    let host = "live-verified-backlog-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<15)
    let client = RebuildServer.client(host)
    let uploader = try makeUploader(fixture, host: host)

    // Hold the ordinary archive speech upload so archive backlog stays in flight.
    let archivePrefix = "/sources/pendant-1/speech/"
    RebuildServer.hold(host, archivePrefix)
    let archiveTask = Task { try await uploader.run(savedThrough: at(400).date) }
    await RebuildServer.waitForRequest(host, "PUT", archivePrefix)

    // Single triggering page containing pre-wake preamble + short question [wakeAt - 1.20 s, wakeAt + 0.44 s],
    // received at wakeAt + 0.64 s; preview cadence is slow so no preview ever arrives.
    let wakeAt = Date(timeIntervalSince1970: 1_800_000_000)
    let triggerStart = wakeAt.addingTimeInterval(-1.20)
    let triggerReceived = wakeAt.addingTimeInterval(0.64)
    let live = HeyLifeLiveWords(every: .seconds(60))
    let packets = Array(repeating: Data([0xF8, 0xFF, 0xFE]), count: 82)
    live.observe(
        packets: packets,
        deviceTimeMillis: Int64((triggerStart.timeIntervalSince1970 * 1000).rounded()),
        receivedAt: triggerReceived,
        pageIndex: 200)
    let ask = UUID()
    live.follow(listening: ask, since: wakeAt, hear: { _, _, _ in .held }, words: { _, _ in _ = () })
    live.follow(listening: nil, since: nil, hear: { _, _, _ in .held }, words: { _, _ in _ = () })

    let retained = try #require(live.retainedAudio(for: ask))
    let expectedOgg = try #require(try DictationRecording.oggOpus(pendantPackets: retained.packets))
    let verified = await live.verifiedWords(ask: ask, within: .seconds(5)) { ogg, from, endDate in
        do {
            return try await client.heyLifeVerifiedWords(ogg, from: from, to: endDate).text
        } catch {
            return nil
        }
    }
    #expect(verified == "Hey Life, check my flights")
    let verifiedRequests = RebuildServer.recordedRequests(host, "POST", "/dictation/hey-life/verified")
    #expect(verifiedRequests.count == 1)
    let request = try #require(verifiedRequests.first)
    #expect(request.body == expectedOgg)
    let queryItems = URLComponents(string: "https://\(host)\(request.path)?\(request.query ?? "")")?.queryItems ?? []
    let fromParam = queryItems.first { $0.name == "from" }?.value
    let toParam = queryItems.first { $0.name == "to" }?.value
    #expect(fromParam == wakeAt.addingTimeInterval(-0.50).formatted(.wire))
    #expect(toParam == triggerReceived.formatted(.wire))
    // Archive upload is still held; timeline sentThrough has not advanced yet.
    #expect(RebuildServer.requests(host, "PUT", "/sources/pendant-1/timeline").isEmpty)

    // Release archive upload and verify ordinary pages finish contiguously with no page loss.
    RebuildServer.release(host, archivePrefix)
    try await archiveTask.value
    let sent = RebuildServer.requests(host, "PUT", "/sources/pendant-1/speech/")
    #expect(try sent.map { try metadata($0.body)["pages"] as? [[Int]] } == [[[0, 14]]])
    #expect(RebuildServer.requests(host, "PUT", "/sources/pendant-1/timeline").count == 1)
}
