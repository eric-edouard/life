import CaptureTypes
import Foundation
@testable import ServerAPI
import Synchronization
import Testing
import Timeline
@testable import Upload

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

@Test internal func exactBoundaryWakeCutsSurviveFailureAndCancellationWithoutReFiring() async throws {
    let host: String = "wake-boundary-retry-\(UUID().uuidString).test"
    let fixture: ScannerFixture = try ScannerFixture()
    try await fixture.store(0..<15)
    let uploader: Uploader = try makeUploader(fixture, host: host)
    await uploader.noteCut(at: at(3))
    await uploader.noteCut(at: at(8.4))

    // A transient drop on the first fragment preserves both cuts and leaves the cursor at page 0.
    RebuildServer.hosts.withLock { $0[host, default: .init()].failures["/sources/pendant-1/speech/0"] = [0] }
    await #expect(throws: URLError.self) { try await uploader.run(savedThrough: nil) }
    #expect(await uploader.cutInstants == [at(3), at(8.4)])
    #expect(try await uploader.state()?.nextPage == 0)

    // Cancelling while the second fragment is in flight retires only the committed 3.0 s boundary cut, keeping 8.4 s.
    let secondPath: String = "/sources/pendant-1/speech/3"
    RebuildServer.hold(host, secondPath)
    let cancelled: Task<Void, any Error> = Task { try await uploader.run(savedThrough: nil) }
    await RebuildServer.waitForRequest(host, "PUT", secondPath)
    cancelled.cancel()
    await #expect(throws: (any Error).self) { try await cancelled.value }
    RebuildServer.hosts.withLock { hosts in
        hosts[host]?.holds.remove(secondPath)
        _ = hosts[host]?.holdWaiters.removeValue(forKey: secondPath)
    }
    #expect(try await uploader.state()?.nextPage == 3)
    #expect(await uploader.cutInstants == [at(8.4)], "3.0 s cut retired once [0, 2] committed; 8.4 s stayed")

    // Retry sends [3, 8] directly without re-cutting [3, 3] at the 3.0 s boundary, then stops.
    try await uploader.run(savedThrough: nil)
    #expect(await uploader.cutInstants.isEmpty)
    let sent: [(path: String, body: Data)] = RebuildServer.requests(host, "PUT", "/sources/pendant-1/speech/")
    #expect(try metadata(try #require(sent.last).body)["pages"] as? [[Int]] == [[3, 8]])
    let countAfterAsk: Int = sent.count
    try await uploader.run(savedThrough: nil)
    #expect(RebuildServer.requests(host, "PUT", "/sources/pendant-1/speech/").count == countAfterAsk)
    // Remaining pages [9, 14] still upload cleanly in FIFO order once heard-through arrives.
    try await uploader.run(savedThrough: at(400).date)
    let allSent: [(path: String, body: Data)] = RebuildServer.requests(host, "PUT", "/sources/pendant-1/speech/")
    #expect(allSent.count == countAfterAsk + 1)
    #expect(try metadata(try #require(allSent.last).body)["pages"] as? [[Int]] == [[9, 14]])
}

@Test internal func exactBoundaryPressCutsOnceAndPressAtFirstKeptStillCutsItsPage() async throws {
    // 1. Genuine press on an exact page boundary (3.0 s) cuts [0, 2] once and never re-cuts [3, 3] on later passes.
    let boundaryHost: String = "press-boundary-\(UUID().uuidString).test"
    let boundaryFixture: ScannerFixture = try ScannerFixture()
    try await boundaryFixture.store(0..<15)
    let boundaryUploader: Uploader = try makeUploader(boundaryFixture, host: boundaryHost)
    try await boundaryUploader.notePress(id: "press-at-boundary", at: at(3))
    try await boundaryUploader.run(savedThrough: nil)
    try await boundaryUploader.run(savedThrough: nil)
    let boundarySent: [(path: String, body: Data)] = RebuildServer.requests(
        boundaryHost, "PUT", "/sources/pendant-1/speech/")
    #expect(try boundarySent.map { try metadata($0.body)["pages"] as? [[Int]] } == [[[0, 2]]])
    try await boundaryUploader.run(savedThrough: at(400).date)
    let boundaryFinal: [(path: String, body: Data)] = RebuildServer.requests(
        boundaryHost, "PUT", "/sources/pendant-1/speech/")
    #expect(try boundaryFinal.map { try metadata($0.body)["pages"] as? [[Int]] } == [[[0, 2]], [[3, 14]]])

    // 2. Genuine press at the first kept instant (speech at 4..15 s -> 1 s left pad -> kept starts at 3.0 s) still
    //    cuts its covering page [3, 3] once.
    let firstKeptHost: String = "press-first-kept-\(UUID().uuidString).test"
    let firstKeptFixture: ScannerFixture = try ScannerFixture()
    try await firstKeptFixture.store(0..<15)
    try await firstKeptFixture.label(speech: [4..<15])
    let firstKeptUploader: Uploader = try makeUploader(firstKeptFixture, host: firstKeptHost)
    try await firstKeptUploader.notePress(id: "press-at-first-kept", at: at(3))
    try await firstKeptUploader.run(savedThrough: nil)
    try await firstKeptUploader.run(savedThrough: nil)
    let firstKeptSent: [(path: String, body: Data)] = RebuildServer.requests(
        firstKeptHost, "PUT", "/sources/pendant-1/speech/")
    #expect(try firstKeptSent.map { try metadata($0.body)["pages"] as? [[Int]] } == [[[3, 3]]])
    try await firstKeptUploader.run(savedThrough: at(400).date)
    let firstKeptFinal: [(path: String, body: Data)] = RebuildServer.requests(
        firstKeptHost, "PUT", "/sources/pendant-1/speech/")
    #expect(try firstKeptFinal.map { try metadata($0.body)["pages"] as? [[Int]] } == [[[3, 3]], [[4, 14]]])
}
