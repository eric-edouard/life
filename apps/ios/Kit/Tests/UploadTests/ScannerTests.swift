import AVFoundation
import Foundation
import Library
import PendantProtocol
@testable import SourceStore
import Synchronization
import Testing
import Timeline

@testable import AudioPipeline
@testable import Upload
@testable import ServerAPI

let base: Int64 = 1_790_000_000_000

func at(_ seconds: Double) -> CaptureInstant {
    CaptureInstant(millis: base + Int64((seconds * 1000).rounded()))
}

func requestBody(_ request: URLRequest) -> Data {
    guard let stream = request.httpBodyStream else { return request.httpBody ?? Data() }
    stream.open()
    defer { stream.close() }
    var data = Data()
    var buffer = [UInt8](repeating: 0, count: 65_536)
    while case let count = stream.read(&buffer, maxLength: buffer.count), count > 0 { data += buffer[..<count] }
    return data
}

private let kSyntheticCycleSeconds: Int = 4
private let kCachedSyntheticOpus: Mutex<[Data]> = .init([])

private func syntheticOpusCycle() throws -> [Data] {
    try kCachedSyntheticOpus.withLock { cached in
        if !cached.isEmpty { return cached }
        let encoder: OpusPacketEncoder = try OpusPacketEncoder(bitRate: 24_000)
        let samples: [Float] = (0..<(kSyntheticCycleSeconds * 16_000)).map { index in
            let time: Float = Float(index) / 16_000
            guard Int(time) % 4 != 3 else { return Float(0.001) }
            let voice: Float = (1...6).reduce(Float(0)) { $0 + sin(2 * .pi * 140 * Float($1) * time) / Float($1) }
            return 0.15 * voice * (0.5 + 0.5 * sin(2 * .pi * 4 * time))
        }
        let packets: [Data] = try encoder.encode(samples) + encoder.encode(nil)
        cached = packets
        return packets
    }
}

/// The seconds in `range` of a speech-like signal (harmonic voice, 3 s on, 1 s off), one Pendant page each.
/// Pages of one second each, stamped `shift` seconds after their index.
func persistPages(
    _ range: Range<Int>, in store: SourceStore, shift: Int64 = 0, deviceID: String = "limitless-pendant"
) async throws {
    let packets: [Data] = try syntheticOpusCycle()
    let packetsPerSecond: Int = 50
    let cycleCount: Int = kSyntheticCycleSeconds * packetsPerSecond
    for index in range {
        let stamp = base + (shift + Int64(index)) * 1000  // stamped when the page opens
        var buffer = ProtoWriter()
        buffer.varint(2, 7)
        buffer.varint(5, UInt64(index))
        buffer.message(6) { flash in
            flash.varint(1, UInt64(stamp))
            let start: Int = (index * packetsPerSecond) % cycleCount
            for (offset, packet) in packets[start..<(start + packetsPerSecond)].enumerated() {
                flash.message(3) { chunk in
                    chunk.varint(1, UInt64(offset * 20))
                    chunk.message(2) { $0.bytes(4, packet) }
                }
            }
        }
        _ = try await store.persist(
            RawPage(
                key: PageKey(deviceID: deviceID, index: UInt64(index)), session: 7, deviceTimeMillis: stamp,
                payload: buffer.data, receivedAt: .now))
    }
}

extension ScannerFixture {
    /// Replaces the analyzers' labels: `speech` (seconds from `base`) is speech, the rest silence, in 1 s windows.
    func label(speech: [Range<Double>]) async throws {
        let scanner = try scanner()
        for var segment in try derived.manifest(deviceID: "limitless-pendant").segments {
            let end = segment.interval.upperBound.millis
            segment.windows = stride(from: segment.interval.lowerBound.millis, to: end, by: 1000).map { millis in
                let isSpeech = speech.contains { $0.contains(Double(millis - base) / 1000) }
                return StoredWindow(
                    ActivityWindow(
                        interval: CaptureInstant(millis: millis)..<CaptureInstant(millis: min(millis + 1000, end)),
                        activity: isSpeech ? .speech : .silence, confidence: 0.9, analyzer: "test"))
            }
            try derived.write(segment)
            try await scanner.index(segment)
        }
    }
}

/// Grouping over a fresh directory, with the derived-audio worker; every stretch of audio stored is labeled speech.
struct ScannerFixture {
    let directory = FileManager.default.temporaryDirectory.appending(path: "scanner-\(UUID().uuidString)")
    let source: SourceStore
    let derived: DerivedAudioDirectory
    let library: LibraryStore
    let worker: DerivedAudioWorker

    init() throws {
        source = try SourceStore(directory: directory.appending(path: "source"), flushes: false)
        derived = DerivedAudioDirectory(url: directory.appending(path: "derived"))
        library = try LibraryStore(directory: directory.appending(path: "library"), flushes: false)
        worker = DerivedAudioWorker(
            store: source, output: derived, canRunHeavyWork: { true },
            event: { _, _ in /* unused in fixture */ },
            wall: { ProcessInfo.processInfo.systemUptime },
            encodesAudio: false)
    }

    func scanner() throws -> TimelineScanner {
        try TimelineScanner(
            source: source, derived: derived, library: library, database: directory.appending(path: "timeline.sqlite"),
            deviceID: "limitless-pendant", flushes: false)
    }

    func store(_ pages: Range<Int>, shift: Int64 = 0) async throws {
        try await persistPages(pages, in: source, shift: shift)
        let scanner = try scanner()
        await worker.run { try await scanner.index($0) }
        try await label(speech: [-1e9..<1e9])
    }
}

/// SQLite once read every span ever recorded to find the newest few seconds' (23 Dec 2026).
@Test(arguments: [false, true])
func spansAreSearchedFromTheRangeNotTheFirstRecording(continuing: Bool) async throws {
    let fixture = try ScannerFixture()
    try await fixture.store(0..<3)
    let db = try SQLite(path: fixture.directory.appending(path: "timeline.sqlite").path)
    let after: [SQLValue] = continuing ? [.int(0), .int(0)] : []
    let plan = try db.query(
        "EXPLAIN QUERY PLAN " + TimelineStore.overlappingSpans(continuing: continuing),
        [.text("limitless-pendant"), .int(0), .int(1), .int(9)] + after
    ) { $0.text(3) }
    #expect(plan.contains { $0.contains("spans_start (device_id=? AND ") && $0.contains(">") }, "\(plan)")
}

/// A long recording started first and still going on is found beside a short one inside it.
@Test func spansOverlappingARangeIncludeEveryOneStillGoingOn() throws {
    let directory = FileManager.default.temporaryDirectory.appending(path: "spans-\(UUID().uuidString)")
    let store = try TimelineStore(
        file: directory.appending(path: "timeline.sqlite"),
        derived: DerivedAudioDirectory(url: directory.appending(path: "derived")), deviceID: "omi-pendant",
        flushes: false)
    let spans = [(0, 1), (2, 20), (4, 6), (12, 14), (30, 31)].enumerated().map { index, seconds in
        CaptureSpan(
            interval: at(Double(seconds.0))..<at(Double(seconds.1)), pages: UInt64(index)...UInt64(index), breaks: [])
    }
    try store.replaceSpans(from: 0, with: spans, clock: [:], state: ScanState(), deviceID: "omi-pendant")
    func read(_ from: Double, _ to: Double, after: CaptureSpan? = nil) throws -> [CaptureSpan] {
        try store.spans(deviceID: "omi-pendant", overlapping: at(from)..<at(to), after: after)
    }
    #expect(try read(10, 13) == [spans[1], spans[3]])
    #expect(try read(5, 40) == Array(spans[1...]))
    #expect(try read(5, 40, after: spans[2]) == Array(spans[3...]))
    #expect(try read(40, 50).isEmpty)
}

@Test func uploadReusesLabelsWithoutIncludingSpeechPastTheWholePage() async throws {
    let fixture = try ScannerFixture()
    try await fixture.store(0..<15)
    try await fixture.label(speech: [0..<2, 4..<6, 9..<12])
    let timeline = try await fixture.scanner().scan()
    let analysis = try await timeline.uploadAnalysis(in: at(2)..<at(13), wholeThrough: at(9))
    let whole = at(2)..<at(9)
    let original = try await timeline.windows(overlapping: [whole]).speech()
    #expect(original == [at(4)..<at(6)])
    #expect(analysis.speech == original)
}

@Test func sidecarsAnOlderBuildNeverIndexedAreIndexedByTheMigration() async throws {
    let fixture = try ScannerFixture()
    // timeline.sqlite as the build before left it, and a run it cut after the worker: the sidecars are on disk only,
    // their job complete.
    try SQLite(path: fixture.directory.appending(path: "timeline.sqlite").path).migrate(
        Array(TimelineStore.migrations.prefix(TimelineStore.listingDropped)), tooNew: { _ in CancellationError() },
        flushes: false)
    try await persistPages(0..<5, in: fixture.source)
    #expect(await fixture.worker.run { _ in /* unused */ } == 1)
    #expect(try await fixture.source.claimJob() == nil)
    #expect(try await fixture.scanner().scan().unanalyzedFrom == nil)
}

@Test func aSidecarWrittenBeforeACrashReachesTheTimelineWhenItsJobRunsAgain() async throws {
    let fixture = try ScannerFixture()
    let scanner = try fixture.scanner()
    try await persistPages(0..<5, in: fixture.source)
    // The run dies once the sidecar is written, before the scanner has it: the job is left to run again.
    let crashed = Task {
        await fixture.worker.run { _ in
            withUnsafeCurrentTask { $0?.cancel() }
            throw CancellationError()
        }
    }
    #expect(await crashed.value == 0)
    #expect(try await scanner.scan().unanalyzedFrom == at(0), "no sidecar indexed")
    #expect(await fixture.worker.run { try await scanner.index($0) } == 1)
    #expect(try await scanner.scan().unanalyzedFrom == nil)
}

@Test func aPageStoredBelowOnesAlreadyScannedReachesTheTimeline() async throws {
    let fixture = try ScannerFixture()
    let scanner = try fixture.scanner()
    func covered() async throws -> Bool {
        try await scanner.scan().spans(overlapping: at(4)..<at(5)).contains { $0.interval.contains(at(4.5)) }
    }
    // A dropped message leaves a hole at page 4; the drain stores the pages after it.
    try await fixture.store(0..<4)
    try await fixture.store(5..<10)
    #expect(try await !covered())
    // The next drain fills the hole, below pages already scanned.
    try await fixture.store(4..<5)
    #expect(try await covered())
}

@Test(arguments: [3, -3] as [Int64])
func aDictationIsLeftOutWhereTheSkewedPendantClockPlacesItsSpeechAndShrinksAtItsEnd(skew: Int64) async throws {
    let fixture = try ScannerFixture()
    // The Pendant's clock runs `skew` seconds off the phone's; the set closing the epoch reads by how much.
    try await fixture.source.recordClockSync(
        ClockSync(firstPageIndex: 30, phoneMillis: base + 30_000, deviceMillisBeforeSet: base + 30_000 + skew * 1000),
        deviceID: "limitless-pendant")
    try await fixture.store(0..<30, shift: skew)
    let scanner = try fixture.scanner()
    // Stored up to the cap before the microphone opens; at its end, cut to what was recorded (same start).
    try await fixture.library.setQuiet(.dictation, at(10)..<at(620), open: true)
    #expect(try await scanner.scan().kept(in: at(0)..<at(30)) == [at(0)..<at(10)])
    try await fixture.library.closeDictation(at(10)..<at(14))
    #expect(try await scanner.scan().kept(in: at(0)..<at(30)) == [at(0)..<at(10), at(14)..<at(30)])
}

@Test func speechWhoseClockNothingBoundsIsNotSentOnceThePhoneWasDictatedToAndALongOpenEpochWidensIt() async throws {
    // No set at all: nothing bounds the clock, so its speech goes only while the owner never dictated to this phone.
    let never = try ScannerFixture()
    try await never.store(0..<30)
    #expect(try await never.scanner().scan().kept(in: at(0)..<at(30)) == [at(0)..<at(30)])
    try await never.library.setQuiet(.dictation, at(10)..<at(14))
    #expect(try await never.scanner().scan().kept(in: at(0)..<at(30)).isEmpty)

    // A restored phone: its own dictation two days away came back from the feed, with no source.
    let restored = try ScannerFixture()
    try await restored.store(0..<30)
    let far =
        #"{"id":"q1","startedAt":"\#(at(172_800).date.formatted(.iso8601))","endedAt":"\#(at(172_804).date.formatted(.iso8601))","isPhoneDictation":true}"#
    try await restored.library.apply(feed: Data(#"{"cursor":"1","more":false,"quietRanges":[\#(far)]}"#.utf8)) {
        _ in /* unused */
    }
    #expect(try await restored.scanner().scan().kept(in: at(0)..<at(30)).isEmpty)

    // Set 10 hours before, not read since: up to 3.6 s of drift either way, left out around the dictation too.
    let open = try ScannerFixture()
    try await open.source.recordClockSync(
        ClockSync(firstPageIndex: 0, phoneMillis: base - 36_000_000, deviceMillisBeforeSet: nil),
        deviceID: "limitless-pendant")
    try await open.store(0..<30)
    try await open.library.setQuiet(.dictation, at(10)..<at(14))
    #expect(try await open.scanner().scan().kept(in: at(0)..<at(30)) == [at(0)..<at(6.4), at(17.6)..<at(30)])
}

@Test func onlyAPauseCountsNeverALateResume() {
    #expect(TimelineScanner.pauses([RecordingChange(.resumed, at: at(1.5))]).isEmpty)
    #expect(TimelineScanner.pauses([RecordingChange(.paused, at: at(1.5))]) == [at(1.5)])
}

@Test func serverConversationIDIsStableAndDistinct() {
    let conversation = ConversationID(anchor: at(0))
    #expect(conversation.serverID == ConversationID(anchor: at(0)).serverID)
    #expect(conversation.serverID != ConversationID(anchor: at(0.001)).serverID)
    #expect(conversation.serverID.uuidString.lowercased().dropFirst(14).hasPrefix("8"), "version 8")
    #expect(ConversationID(serverID: conversation.serverID) == conversation)
    #expect(ConversationID(serverID: UUID()) == nil)
}

@Test func droppedConnectionIsTransientButABadRequestIsNot() throws {
    // What URLSession threw on a 5G drop, bridged from NSError as the app catches it.
    let dropped = try #require(NSError(domain: NSURLErrorDomain, code: -1005) as any Error as? URLError)
    #expect(dropped.isTransient)
    #expect(URLError(.notConnectedToInternet).isTransient)
    #expect(!URLError(.badURL).isTransient)
}

@Test func aMacReasonThisAppDoesNotKnowNeverFailsTheResponse() throws {
    let mac = Data(#"{"able":false,"reason":"brand_new"}"#.utf8)
    #expect(try JSONDecoder().decode(ServerClient.MacLLM.self, from: mac).reason == .unknown)
}

/// Answers by path: `/ok` 200, anything else as if offline.
private final class AnsweringServer: URLProtocol {
    override static func canInit(with request: URLRequest) -> Bool { true }
    override static func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        guard request.url?.path() == "/ok", let url = request.url,
            let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)
        else { client?.urlProtocol(self, didFailWithError: URLError(.networkConnectionLost)) ?? (); return }
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data("{}".utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}

@Test func aWindowReadsOnlyTheClockSyncsThatBoundItsPages() async throws {
    let fixture = try ScannerFixture()
    for first: UInt64 in stride(from: 0, through: 100, by: 10) {
        try await fixture.source.recordClockSync(
            ClockSync(firstPageIndex: first, phoneMillis: base + Int64(first) * 1000, deviceMillisBeforeSet: nil),
            deviceID: "limitless-pendant")
    }
    try await fixture.store(0..<5)
    try await fixture.scanner().scan()
    let store = try TimelineStore(
        file: fixture.directory.appending(path: "timeline.sqlite"), derived: fixture.derived,
        deviceID: "limitless-pendant",
        flushes: false)
    #expect(try store.clock(deviceID: "limitless-pendant").count == 11)
    // The last sync at or below the first page, those inside, the first past the last.
    #expect(
        try store.clock(deviceID: "limitless-pendant", bounding: 25...45).map(\.sync.firstPageIndex) == [
            20, 30, 40, 50,
        ])
    #expect(try store.clock(deviceID: "limitless-pendant", bounding: 30...30).map(\.sync.firstPageIndex) == [30, 40])
    #expect(try store.clock(deviceID: "limitless-pendant", bounding: 95...99).map(\.sync.firstPageIndex) == [90, 100])
}
