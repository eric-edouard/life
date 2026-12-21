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
