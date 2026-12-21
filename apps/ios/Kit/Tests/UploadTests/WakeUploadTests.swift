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
