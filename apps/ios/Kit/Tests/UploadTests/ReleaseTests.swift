import AudioPipeline
import Foundation
@testable import ServerAPI
@testable import SourceStore
import Synchronization
import Testing
import Timeline
@testable import Upload

// MARK: Raw audio he doesn't keep (Uploader+Release.swift)

private let device = "limitless-pendant"

private func letGoUploader(_ fixture: ScannerFixture, host: String) throws -> Uploader {
    try Uploader(
        source: fixture.source, scanner: try fixture.scanner(), client: RebuildServer.client(host),
        directory: fixture.directory.appending(path: "upload"), flushes: false, rendersAudio: false,
        canRunHeavyWork: { true })
}

private func packPuts(_ host: String) -> [Data] {
    RebuildServer.hosts.withLock { $0[host]?.requests ?? [] }
        .filter { $0.method == "PUT" && $0.path.hasPrefix("/backup/packs/") }.map(\.body)
}

/// The server keeps less from `from` to `to` seconds.
private func keepLess(_ host: String, _ from: Double, _ to: Double?) {
    let end = to.map { "\(at($0).millis)" } ?? "null"
    RebuildServer.hosts.withLock {
        $0[host, default: .init()].backup = #"{"packs":[],"keptLess":[[\#(at(from).millis),\#(end)]]}"#
    }
}

/// As if every page had come two days ago.
private func age(_ fixture: ScannerFixture) throws {
    try SQLite(path: fixture.directory.appending(path: "source/source.sqlite").path)
        .run("UPDATE receipts SET received_at = received_at - 172800")
}

private func cursor(_ fixture: ScannerFixture, at page: Int) throws {
    try SQLite(path: fixture.directory.appending(path: "upload/upload.sqlite").path)
        .run("INSERT OR REPLACE INTO sources (source_id, next_page) VALUES ('\(device)', \(page))")
}

private func payload(_ page: UInt64, in fixture: ScannerFixture) async throws -> Data {
    try #require(try await fixture.source.page(PageKey(deviceID: device, index: page))).payload
}

@Test func aPackWaitsUntilWhatHeDoesntKeepLeftItThenGoesWithoutIt() async throws {
    let host = "release-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<20)
    let packs = fixture.directory.appending(path: "source/packs")
    let gone = try await payload(9, in: fixture)
    let kept = try await payload(2, in: fixture)
    // The second pack opens, as when the first is full.
    try Data().write(to: packs.appending(path: "2.pack"))
    keepLess(host, 6, 12)
    let uploader = try letGoUploader(fixture, host: host)
    _ = try await fixture.scanner().scan()

    // Not a day old, then not sent as speech: nothing leaves the phone, neither for the backup nor for good.
    try cursor(fixture, at: 20)
    try await uploader.backUp()
    #expect(packPuts(host).isEmpty)
    #expect(try await uploader.backupStatus().packs == 0, "not said to wait: it goes on its own")
    try age(fixture)
    try cursor(fixture, at: 3)
    try await uploader.backUp()
    #expect(packPuts(host).isEmpty)
    #expect(try await fixture.source.pages(deviceID: device, from: 0, limit: 99).count == 20)

    try cursor(fixture, at: 20)
    try await uploader.backUp()
    // Two seconds on either side go too: a pendant's time is known to about that.
    let left = try await fixture.source.pages(deviceID: device, from: 0, limit: 99).map { Int($0.key.index) }
    #expect(left == Array(0..<3) + Array(15..<20))
    let sent = try #require(packPuts(host).first)
    #expect(sent.range(of: gone) == nil && sent.range(of: kept) != nil)
    #expect(try Data(contentsOf: packs.appending(path: "1.pack")).range(of: gone) == nil, "erased on the phone")
    let audio = fixture.derived.audioURL(device, pages: 0...19)
    #expect(!FileManager.default.fileExists(atPath: audio.path), "nor playable from a file made of it")

    // The Pendant may still delete them, and one it sends again is known, never stored again.
    #expect(try await fixture.source.ackableIndex(deviceID: device, startingAt: 0) == 19)
    let again = try await persistPagesAgain(9, in: fixture)
    #expect(again == .duplicate)
    #expect(try await fixture.source.page(PageKey(deviceID: device, index: 9)) == nil)
    #expect(try await fixture.source.incidents().isEmpty)
}

private func persistPagesAgain(_ page: Int, in fixture: ScannerFixture) async throws -> PersistOutcome {
    let other = try SourceStore(
        directory: FileManager.default.temporaryDirectory.appending(path: "again-\(UUID().uuidString)"), flushes: false)
    try await persistPages(page..<(page + 1), in: other)
    let stored = try #require(try await other.page(PageKey(deviceID: device, index: UInt64(page))))
    return try await fixture.source.persist(
        RawPage(
            key: stored.key, session: stored.session, deviceTimeMillis: stored.deviceTimeMillis,
            payload: stored.payload,
            receivedAt: .now))
}

@Test func theSpeechAroundWhatThePhoneLetGoOfStillGoesWhenTheServerAsksAgain() async throws {
    let host = "release-again-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<20)
    let uploader = try letGoUploader(fixture, host: host)
    try await uploader.run(savedThrough: at(400).date)
    try age(fixture)
    keepLess(host, 6, 12)
    try await uploader.backUp()
    #expect(try await fixture.source.releasedPages(deviceID: device).count == 12)

    let before = RebuildServer.requests(host, "PUT", "/sources/\(device)/speech/").count
    try await uploader.withdrawn([(device, 0)])
    try await uploader.run(savedThrough: at(400).date)
    #expect(RebuildServer.requests(host, "PUT", "/sources/\(device)/speech/").count > before)
    #expect(try await uploader.status()?.lastError == nil)
    #expect(try await uploader.state()?.nextPage == 20)
}

@Test func theDecoderWarmsUpWithoutAPageThePhoneLetGoOf() async throws {
    let fixture = try ScannerFixture()
    try await fixture.store(0..<4)
    let spans = try await fixture.scanner().scan().spans(overlapping: at(0)..<at(4))
    try await fixture.source.release(deviceID: device, pages: [0, 1])
    let audio = SourceAudio(store: fixture.source, deviceID: device, spans: spans)
    #expect(try await audio.samples(at(2)..<at(4)).samples.count == 32_000)
    await #expect(throws: AudioPipelineError.self) { try await audio.samples(at(1)..<at(4)) }
}

@Test func aPageThatTimesTheNextOnesStaysUntilTheNextSuchPage() async throws {
    let fixture = try ScannerFixture()
    try await fixture.store(0..<10)
    let source = fixture.source
    try await source.release(deviceID: device, pages: Array(0..<5), anchors: [3])
    #expect(try await source.releasedPages(deviceID: device) == IndexSet([0, 1, 2, 4]))
    try await source.release(deviceID: device, pages: Array(0..<9), anchors: [3, 9])
    #expect(try await source.releasedPages(deviceID: device) == IndexSet([0, 1, 2] + Array(4..<9)))
    try await source.release(deviceID: device, pages: Array(0..<9), anchors: [3, 9])
    #expect(try await source.pages(deviceID: device, from: 0, limit: 99).map(\.key.index) == [9])
}

@Test func whatACrashLeftMarkedIsErasedBeforeAnyPackGoes() async throws {
    let host = "release-crash-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<10)
    let source = fixture.source
    let gone = try await payload(9, in: fixture)

    // What a crash left marked and not erased is erased at the next call, even in a store opened again.
    let folder = fixture.directory.appending(path: "source")
    let db = try SQLite(path: folder.appending(path: "source.sqlite").path)
    try db.run("UPDATE receipts SET released = 1 WHERE page_index > 2")
    try Data().write(to: folder.appending(path: "packs/2.pack"))
    keepLess(host, 6, 12)
    try await letGoUploader(fixture, host: host).backUp()
    #expect(try #require(packPuts(host).first).range(of: gone) == nil)

    // With nothing left in it, the pack goes too.
    try db.run("UPDATE receipts SET released = 1")
    let reopened = try SourceStore(directory: folder, flushes: false)
    try await reopened.release(deviceID: device, pages: [])
    #expect(!FileManager.default.fileExists(atPath: folder.appending(path: "packs/1.pack").path))
    #expect(try await source.ackableIndex(deviceID: device, startingAt: 0) == 9)
}

/// The packs are one for every pendant: replacing one must not send, or keep for good, what the last one heard.
@Test func theLastPendantsPagesWaitAndGoToo() async throws {
    let host = "release-replaced-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<20)
    _ = try await fixture.scanner().scan()
    try Data().write(to: fixture.directory.appending(path: "source/packs/2.pack"))
    keepLess(host, 6, 12)
    let next = try TimelineScanner(
        source: fixture.source, derived: fixture.derived, library: fixture.library,
        database: fixture.directory.appending(path: "timeline.sqlite"), deviceID: "omi-pendant", flushes: false)
    let uploader = try Uploader(
        source: fixture.source, scanner: next, client: RebuildServer.client(host),
        directory: fixture.directory.appending(path: "upload"), flushes: false, rendersAudio: false,
        canRunHeavyWork: { true })
    try cursor(fixture, at: 20)
    try await uploader.backUp()
    #expect(packPuts(host).isEmpty)
    try age(fixture)
    try await uploader.backUp()
    #expect(packPuts(host).count == 1)
    #expect(try await fixture.source.releasedPages(deviceID: device).count == 12)
}

/// Pairing another computer forgets how far the last pendant's speech had come, and nothing sends it again.
@Test func theLastPendantsPagesGoAfterAWeekWithNoCursorTheOnesInUseNever() async throws {
    let fixture = try ScannerFixture()
    try await fixture.store(0..<20)
    _ = try await fixture.scanner().scan()
    let next = try TimelineScanner(
        source: fixture.source, derived: fixture.derived, library: fixture.library,
        database: fixture.directory.appending(path: "timeline.sqlite"), deviceID: "omi-pendant", flushes: false)
    let replaced = try Uploader(
        source: fixture.source, scanner: next, client: RebuildServer.client("release-week.test"),
        directory: fixture.directory.appending(path: "upload-next"), flushes: false, rendersAudio: false,
        canRunHeavyWork: { true })
    let inUse = try letGoUploader(fixture, host: "release-week.test")
    // Its last anchor is one of them, and no other will ever follow.
    let anchor = ClockEntry(
        sync: ClockSync(firstPageIndex: 5, phoneMillis: at(5).millis, deviceMillisBeforeSet: nil),
        anchor: ClockAnchor(pageIndex: 5, boot: 0, uptimeMillis: 5000, deviceMillis: at(5).millis), checked: true)
    try SQLite(path: fixture.directory.appending(path: "timeline.sqlite").path).run(
        "INSERT INTO clock (device_id, first_page, json) VALUES (?1, 5, ?2)",
        [.text(device), .blob(try JSONEncoder().encode(anchor))])
    let stretch = [at(4)...at(14)]
    let later = Date.now.addingTimeInterval(8 * 86_400)

    try await inUse.letGo(stretch, now: later)
    try await replaced.letGo(stretch, now: .now.addingTimeInterval(6 * 86_400))
    #expect(try await fixture.source.releasedPages(deviceID: device).isEmpty)
    try await replaced.letGo(stretch, now: later)
    #expect(try await fixture.source.releasedPages(deviceID: device).count == 11, "the anchor waits for page 15")
    try await replaced.letGo([at(4)...at(30)], now: later)
    try await replaced.letGo([at(4)...at(30)], now: later)
    #expect(try await fixture.source.releasedPages(deviceID: device).count == 17)
    #expect(await replaced.withheldPacks.isEmpty)
}

/// A pendant that started again with a clock hours behind: its pages are placed by the timeline, not by what they say.
@Test func aPageStampedOutsideButPlacedInsideCounts() async throws {
    let host = "release-clock-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<20)
    _ = try await fixture.scanner().scan()
    try Data().write(to: fixture.directory.appending(path: "source/packs/2.pack"))
    try SQLite(path: fixture.directory.appending(path: "source/source.sqlite").path)
        .run("UPDATE receipts SET device_time_ms = device_time_ms - 20000000, received_at = \(at(400).millis / 1000)")
    keepLess(host, 6, 12)
    let uploader = try letGoUploader(fixture, host: host)
    try await uploader.letGo([at(4)...at(14)], now: at(500).date)
    #expect(await uploader.withheldPacks == [1])
}

/// Capture goes on while the server answers. While everything is kept, a pack it fills goes at once, as it always did.
@Test(arguments: [false, true])
func aPackFilledWhileTheServerAnswersWaitsOnlyUnderAStricterChoice(isStricter: Bool) async throws {
    let host = "release-roll-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<3)
    if isStricter { keepLess(host, 1000, 1100) }
    let uploader = try letGoUploader(fixture, host: host)
    let route = "/backup/\(device)"
    RebuildServer.hold(host, route)
    async let round = uploader.backUp()
    await RebuildServer.waitForRequest(host, "GET", route)
    try Data().write(to: fixture.directory.appending(path: "source/packs/2.pack"))
    RebuildServer.release(host, route)
    _ = try await round
    #expect(packPuts(host).count == (isStricter ? 0 : 1))
    try await uploader.backUp()
    #expect(packPuts(host).count == 1)
}

@Test func bytesKeptAsEvidenceOfDamageStayOutOfTheSnapshotAndGoAfterAWeek() async throws {
    let host = "release-evidence-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<3)
    let secret = Data("damaged page bytes".utf8)
    _ = try await fixture.source.recordHeld(
        PageKey(deviceID: device, index: 3), reason: .undecodable(detail: "test"), evidence: secret)
    let now = CaptureInstant(Date.now).millis
    RebuildServer.hosts.withLock {
        $0[host, default: .init()].backup = #"{"packs":[],"keptLess":[[\#(now - 1_000_000_000),null]]}"#
    }
    let uploader = try letGoUploader(fixture, host: host)
    try await uploader.backUp()
    let snapshot = try #require(
        RebuildServer.hosts.withLock { $0[host]?.requests ?? [] }
            .first { $0.path == "/backup/source-db/\(device)" })
    #expect(snapshot.body.range(of: secret) == nil)
    #expect(try await fixture.source.incidents().first?.evidence == secret, "still here for a repair")
    try SQLite(path: fixture.directory.appending(path: "source/source.sqlite").path)
        .run("UPDATE incidents SET recorded_at = recorded_at - 691200")
    // Recorded after the stretch ended, by a pendant that came back late.
    try await uploader.letGo([
        CaptureInstant(millis: now - 1_000_000_000)...CaptureInstant(millis: now - 700_000_000)
    ])
    #expect(try await fixture.source.incidents().map(\.evidence) == [Data()])
    #expect(try await fixture.source.ackableIndex(deviceID: device, startingAt: 0) == 3)
}
