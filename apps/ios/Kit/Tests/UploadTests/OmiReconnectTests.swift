@testable import AudioPipeline
@testable import Upload
import CaptureTypes
import Foundation
import PendantProtocol
import SourceStore
import Synchronization
import Testing
import Timeline

@Test(arguments: [false, true])
func offlineAudioAfterLiveKeepsItsPlaceOnReconnect(previousRingHadAudio: Bool) async throws {
    let source = try ScannerFixture().source
    let device = DeviceKind.omi.deviceID
    let start: UInt32 = 1_760_000_000
    func save(_ index: UInt64, at stamp: UInt32) async throws {
        let bytes = OmiRecord.encode(timestampSeconds: stamp, frames: [Data([0xB8, 0x01])])
        let page = RawPage(
            key: PageKey(deviceID: device, index: index), session: 0, deviceTimeMillis: Int64(stamp) * 1000,
            payload: bytes, receivedAt: Date(timeIntervalSince1970: Double(stamp + 1)))
        #expect(try await source.persist(page) == .stored)
    }

    let ring = try await source.flashLife(deviceID: device, evidence: "omi-ring-legacy")
    if previousRingHadAudio { try await save(ring.base + 9, at: start - 60) }
    let live = try await source.startOmiLive(deviceID: device, ringWrite: 10)
    try await save(live.base, at: start)
    let resumed = try await source.unnamedOmiRing(deviceID: device, read: 10, write: 11)
    try await save(resumed.base + 10, at: start + 2700)

    let scan = try await PageScan.scan(source, deviceID: device, afterSeq: 0)
    let runs = CaptureTimeline.spans(pages: scan.pages, clock: ClockModel(syncs: [])).flatMap(\.runs)
    let first = try #require(runs.first { $0.page == live.base })
    #expect(first.start.millis == Int64(start) * 1000)
    #expect(runs.last?.page == resumed.base + 10)
    #expect(resumed.base + 10 > live.base)
}

@Test func interruptedOmiBacklogUploadsAtCaptureTimeAcrossLiveSpeech() async throws {
    let fixture = try ScannerFixture()
    let source = fixture.source
    let device = DeviceKind.omi.deviceID
    let host = "omi-reconnect-\(UUID()).test"
    let start: UInt32 = 1_760_000_000
    let frames = Array(repeating: Data([0xB8] + [UInt8](repeating: 0x2A, count: 39)), count: 5)
    func store(_ life: FlashLife, _ range: Range<UInt64>, _ seconds: UInt32) async throws {
        for seq in range {
            let time = seconds + UInt32((seq - range.lowerBound) / 10)
            let raw = RawPage(
                key: PageKey(deviceID: device, index: life.base(for: seq) + seq), session: 0,
                deviceTimeMillis: Int64(time) * 1000, payload: OmiRecord.encode(timestampSeconds: time, frames: frames),
                receivedAt: Date(timeIntervalSince1970: Double(start + 3000)))
            #expect(try await source.persist(raw) == .stored)
        }
    }

    let ring = try await source.unnamedOmiRing(deviceID: device, read: 0, write: 30)
    try await store(ring, 0..<10, start)
    let live = try await source.startOmiLive(deviceID: device, ringWrite: 30)
    try await store(live, 0..<30, start + 60)
    let resumed = try await source.unnamedOmiRing(deviceID: device, read: 10, write: 60)
    try await store(resumed, 10..<30, start + 1)
    try await store(resumed, 30..<60, start + 2760)
    let scanner = try TimelineScanner(
        source: source, derived: fixture.derived, library: fixture.library,
        database: fixture.directory.appending(path: "timeline.sqlite"), deviceID: device, flushes: false)
    let uploader = try Uploader(
        source: source, scanner: scanner, client: RebuildServer.client(host),
        directory: fixture.directory.appending(path: "upload"), flushes: false, rendersAudio: false,
        canRunHeavyWork: { true })
    await fixture.worker.run { try await scanner.index($0) }
    for var segment in try fixture.derived.manifest(deviceID: device).segments {
        segment.windows = [
            StoredWindow(
                ActivityWindow(interval: segment.interval, activity: .speech, confidence: 0.9, analyzer: "test"))
        ]
        try fixture.derived.write(segment)
        try await scanner.index(segment)
    }
    try await uploader.run(savedThrough: Date(timeIntervalSince1970: Double(start + 3000)))
    let sent = RebuildServer.requests(host, "PUT", "/sources/omi-pendant/speech/")
    let times = try sent.flatMap { try segments($0.body) ?? [] }
    let expected = [0, 60, 2760].map { (Int64(start) + Int64($0)) * 1000 }
    #expect(times == expected.map { [$0, $0 + 3000] })
}

@Test func omiReconnectCannotAckPastAnEarlierHoleOrUseReceiptsAfterReset() async throws {
    let source = try ScannerFixture().source
    let device = DeviceKind.omi.deviceID
    let ring = try await source.unnamedOmiRing(deviceID: device, read: 0, write: 2)
    func save(_ index: UInt64, byte: UInt8 = 1) async throws -> PersistOutcome {
        try await source.persist(
            RawPage(
                key: PageKey(deviceID: device, index: index), session: 0, deviceTimeMillis: 1_760_000_000_000,
                payload: Data([byte]), receivedAt: .now))
    }
    #expect(try await save(ring.base) == .stored)
    _ = try await source.startOmiLive(deviceID: device, ringWrite: 2)
    let middle = try await source.unnamedOmiRing(deviceID: device, read: 1, write: 3)
    #expect(try await save(middle.base + 2) == .stored)
    _ = try await source.startOmiLive(deviceID: device, ringWrite: 3)
    _ = try await source.startOmiLive(deviceID: device, ringWrite: 3)
    let resumed = try await source.unnamedOmiRing(deviceID: device, read: 0, write: 4)
    func ack(_ life: FlashLife) async throws -> UInt64? {
        try await life.contiguousRun(from: 0, through: 3) { index in
            try await source.ackableIndex(deviceID: device, startingAt: index)
        }?.device
    }
    #expect(resumed.base(for: 3) == resumed.base)
    #expect(resumed.base(for: 2) == middle.base)
    #expect(resumed.base(for: 1) == ring.base)
    #expect(try await ack(resumed) == 0)
    #expect(try await save(ring.base + 1) == .stored)
    #expect(try await ack(resumed) == 2)
    // Owner ruling (21 Dec 2026, #4515): same-timestamp replay conflicts auto-settle as `.duplicate` without stalling ACK.
    #expect(try await save(ring.base + 1, byte: 2) == .duplicate)
    let replayIncidents = try await source.incidents()
    #expect(replayIncidents.map(\.kind) == [.replayConflict])
    #expect(replayIncidents.map(\.resolution) == [.storedCopy])
    #expect(try await ack(resumed) == 2)
    let cleared = try await source.unnamedOmiRing(deviceID: device, read: 0, write: 1)
    #expect(cleared.base(for: 0) > resumed.base)
    #expect(try await ack(cleared) == nil)
}

@Test func displacedOmiCacheRecoversWithOverlappingRecordingsAndNoReplay() async throws {
    let fixture = try ScannerFixture()
    let source = fixture.source
    let device = DeviceKind.omi.deviceID
    let host = "omi-recovery-\(UUID()).test"
    let database = fixture.directory.appending(path: "timeline.sqlite")
    let start: UInt32 = 1_760_000_000
    let millis = Int64(start) * 1000
    let frames = Array(repeating: Data([0xB8] + [UInt8](repeating: 0x2A, count: 39)), count: 5)
    func store(_ base: UInt64, at seconds: UInt32) async throws {
        for seq in 0..<30 {
            let time = seconds + UInt32(seq / 10)
            let raw = RawPage(
                key: PageKey(deviceID: device, index: base + UInt64(seq)), session: 0,
                deviceTimeMillis: Int64(time) * 1000, payload: OmiRecord.encode(timestampSeconds: time, frames: frames),
                receivedAt: Date(timeIntervalSince1970: Double(start + 3000)))
            #expect(try await source.persist(raw) == .stored)
        }
    }

    let ring = FlashLife(number: 1).base
    let live = FlashLife(number: 2).base
    let next = FlashLife(number: 3).base
    try await store(live, at: start)
    try await store(ring, at: start + 2037)
    try await store(next, at: start)
    // Seed a completed scan with the previous placement rule. No dirty pages or gap to trigger a rebuild.
    do {
        let cache = try TimelineStore(file: database, derived: fixture.derived, deviceID: device, flushes: false)
        let scan = try await PageScan.scan(source, deviceID: device, afterSeq: 0)
        try cache.save(scan, deviceID: device)
        let displaced = CaptureTimeline.spans(pages: scan.pages, clock: ClockModel(syncs: []))
        #expect(displaced.first { $0.pages.lowerBound == live }?.interval.lowerBound.millis == millis + 2_040_000)
        try cache.replaceSpans(from: 0, with: displaced, clock: [:], state: ScanState(dirtyPage: nil), deviceID: device)
    }
    let scanner = try TimelineScanner(
        source: source, derived: fixture.derived, library: fixture.library, database: database,
        deviceID: device, flushes: false)
    func analyze() async throws {
        await fixture.worker.run { try await scanner.index($0) }
        for var segment in try fixture.derived.manifest(deviceID: device).segments
        where segment.windows.first?.analyzer != "test" {
            segment.windows = [
                StoredWindow(
                    ActivityWindow(interval: segment.interval, activity: .speech, confidence: 0.9, analyzer: "test"))
            ]
            try fixture.derived.write(segment)
            try await scanner.index(segment)
        }
    }
    try await analyze()
    var configuration = Uploader.Configuration()
    configuration.spansPerRequest = 1
    let uploader = try Uploader(
        source: source, scanner: scanner, client: RebuildServer.client(host),
        directory: fixture.directory.appending(path: "upload"), flushes: false,
        configuration: configuration, canRunHeavyWork: { true })
    RebuildServer.hosts.withLock {
        $0[host, default: .init()].held = """
            {"handedOver":true,"blocks":[{"jobId":"\(RebuildServer.fragment(0))","pages":[[\(live),\(live + 9)]]}]}
            """
    }
    let saved = Date(timeIntervalSince1970: Double(start + 3000))
    try await uploader.run(savedThrough: saved)
    let speech = "/sources/omi-pendant/speech/"
    let sent = RebuildServer.requests(host, "PUT", speech)
    #expect(sent.map(\.path) == [ring, live + 10, next].map { speech + String($0) })
    let times = try sent.flatMap { try segments($0.body) ?? [] }
    #expect(
        times == [[millis + 2_037_000, millis + 2_040_000], [millis + 1000, millis + 3000], [millis, millis + 3000]])
    let facts = try RebuildServer.requests(host, "PUT", "/sources/omi-pendant/timeline").flatMap { request in
        let body = try #require(JSONSerialization.jsonObject(with: request.body) as? [String: Any])
        return try #require(body["spans"] as? [[String: Any]]).compactMap { $0["firstPage"] as? UInt64 }
    }
    #expect(facts == [live, next, ring])
    try await store(next + 30, at: start + 3)
    try await analyze()
    try await uploader.run(savedThrough: saved)
    try await uploader.run(savedThrough: saved)
    let updated = RebuildServer.requests(host, "PUT", speech)
    #expect(updated.count == 4)
    let latest = try #require(updated.last)
    #expect(latest.path == speech + String(next + 30))
    #expect(try segments(latest.body) == [[millis + 3000, millis + 6000]])
}
