import AudioPipeline
import Foundation
import Library
import SourceStore
import Synchronization
import Testing
import Timeline

@testable import ServerAPI
@testable import Upload

// URLProtocol isn't marked Sendable; the system starts and stops each instance from its own threads.
private final class PairingStubProtocol: URLProtocol, @unchecked Sendable {
    struct RequestRecord: Sendable {
        let host: String
        let path: String
        let query: String?
        let auth: String?
    }

    static let records = Mutex<[RequestRecord]>([])
    static let heldStream = Mutex<AsyncStream<Void>?>(nil)
    static let heldStarted = Mutex<AsyncStream<Void>.Continuation?>(nil)
    static let holdHost = Mutex<String?>(nil)

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let url = request.url, let host = url.host() else {
            client?.urlProtocol(self, didFailWithError: URLError(.badURL))
            return
        }
        Self.records.withLock {
            $0.append(
                RequestRecord(
                    host: host, path: url.path(), query: url.query(),
                    auth: request.value(forHTTPHeaderField: "Authorization")))
        }
        let shouldHold = Self.holdHost.withLock { $0 == host }
        Task { @Sendable in
            if shouldHold {
                Self.heldStarted.withLock {
                    $0?.yield()
                    $0?.finish()
                }
                if let stream = Self.heldStream.withLock({ $0 }) {
                    for await _ in stream {}
                }
            }
            let body: String =
                if url.path().hasSuffix("/changes") {
                    host == "mac-a.test"
                        ? #"{"cursor":"99","more":false,"conversations":[],"turns":[],"chapters":[],"people":[],"quietRanges":[],"edits":[],"removed":[]}"#
                        : #"{"cursor":"1","more":false,"conversations":[],"turns":[],"chapters":[],"people":[],"quietRanges":[],"edits":[],"removed":[]}"#
                } else {
                    "{}"
                }
            guard
                let response = HTTPURLResponse(
                    url: url, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "application/json"])
            else {
                self.client?.urlProtocol(self, didFailWithError: URLError(.unknown))
                return
            }
            self.client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            self.client?.urlProtocol(self, didLoad: Data(body.utf8))
            self.client?.urlProtocolDidFinishLoading(self)
        }
    }

    override func stopLoading() {}
}

/// Regression case pairing-fence-unpaired-client-nil: an unpaired phone gets no client, so nothing is sent; a client
/// handed out before a new pairing refuses without a request.
@Test func unpairedFenceHandsOutNoClientAndAnOldClientRefuses() async throws {
    let fence = PairingFence()
    #expect(fence.client(nil) == nil)
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [NoRequestProtocol.self]
    let pairing = ServerClient.PinnedPairing(server: try #require(URL(string: "https://mac-c.test")), token: "token-c")
    let client = try #require(fence.client(pairing, session: URLSession(configuration: config)))
    fence.advance()
    await #expect(throws: CancellationError.self) { _ = try await client.feed(since: nil, wait: 0) }
    #expect(NoRequestProtocol.started.withLock { $0 } == 0)
}

/// Counts every request that reaches the network, and fails it.
private final class NoRequestProtocol: URLProtocol, @unchecked Sendable {
    static let started = Mutex(0)
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.started.withLock { $0 += 1 }
        client?.urlProtocol(self, didFailWithError: URLError(.cancelled))
    }
    override func stopLoading() {}
}

@Test func pinnedClientAndServerStateResetIsolatePairingsWhilePullIsInFlight() async throws {
    let dir = FileManager.default.temporaryDirectory.appending(path: "voice-pair-fence-\(UUID())")
    defer { try? FileManager.default.removeItem(at: dir) }
    let library = try LibraryStore(directory: dir.appending(path: "library"), flushes: false)
    let uploadDir = dir.appending(path: "upload")

    // Seed Mac A's feed cursor, a phone-owned quiet range, a sent GPS observation, and pending + refused playback edits.
    let quietSpan = CaptureInstant(millis: 1000)..<CaptureInstant(millis: 5000)
    try await library.setQuiet(.playback, quietSpan)
    let fix = PlaceObservation(at: CaptureInstant(millis: 2000), latitude: 1.0, longitude: 2.0, accuracyMeters: 10)
    try await library.record(fix)
    try await library.markSent(fixes: [fix], visits: [])
    let waitingID = UUID()
    let refusedID = UUID()
    try await library.enqueue(
        .playbackQuiet(from: Date(timeIntervalSince1970: 1), to: Date(timeIntervalSince1970: 2)), id: waitingID)
    try await library.enqueue(
        .playbackQuiet(from: Date(timeIntervalSince1970: 3), to: Date(timeIntervalSince1970: 4)), id: refusedID)
    try await library.settle(refusedID, refused: "rejected by mac A")
    _ = try await library.apply(
        feed: Data(
            #"{"cursor":"42","more":false,"conversations":[],"turns":[],"chapters":[],"people":[],"quietRanges":[],"edits":[],"removed":[]}"#
                .utf8),
        withdrawn: { _ in })
    #expect(try await library.feedCursor() == "42")
    #expect(try await library.hasPulledWholeFeed())

    // Seed an upload cursor in upload.sqlite belonging to Mac A.
    let source = try SourceStore(directory: dir.appending(path: "source"), flushes: false)
    let derived = DerivedAudioDirectory(url: dir.appending(path: "derived"))
    let scanner = try TimelineScanner(
        source: source, derived: derived, library: library,
        database: dir.appending(path: "timeline.sqlite"), deviceID: "limitless-pendant", flushes: false)

    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [PairingStubProtocol.self]
    let session = URLSession(configuration: config)

    let fence = PairingFence()
    let macA = ServerClient.PinnedPairing(server: try #require(URL(string: "https://mac-a.test")), token: "token-a")
    let macB = ServerClient.PinnedPairing(server: try #require(URL(string: "https://mac-b.test")), token: "token-b")
    #expect(macA.serverID != macB.serverID)

    let clientA = try #require(fence.client(macA, session: session))
    let uploaderA = try Uploader(
        source: source, scanner: scanner, client: clientA, directory: uploadDir, flushes: false)
    let driverA = Driver(library: library, client: clientA, capture: nil)

    // Hold Mac A's pull in flight while switching pairing to Mac B.
    PairingStubProtocol.records.withLock { $0 = [] }
    let (startedStream, startedCont) = AsyncStream<Void>.makeStream()
    let (releaseStream, releaseCont) = AsyncStream<Void>.makeStream()
    defer { releaseCont.finish() }
    PairingStubProtocol.heldStarted.withLock { $0 = startedCont }
    PairingStubProtocol.heldStream.withLock { $0 = releaseStream }
    PairingStubProtocol.holdHost.withLock { $0 = "mac-a.test" }
    let inFlightA = Task { try await driverA.pull(wait: 0) }
    for await _ in startedStream { break }

    // Pair with Mac B: advance the fence, reset server-owned state, build Mac B's pinned driver.
    fence.advance()
    try await library.resetServerState()
    try await uploaderA.resetServerState()
    #expect(try await library.feedCursor() == nil)
    #expect(try await !library.hasPulledWholeFeed())
    // Pending and previously-refused outbox items survive re-pairing and clear their refusal so Mac B receives them.
    let keptOutbox = try await library.pendingEdits().entries
    #expect(keptOutbox.map(\.id) == [waitingID, refusedID])
    #expect(keptOutbox.allSatisfy { $0.refused == nil })
    // Phone-owned quiet ranges and location history survive intact (observations marked unsent for Mac B).
    let keptRanges = try await library.quietRanges(in: CaptureInstant(millis: 0)..<CaptureInstant(millis: 10_000))
    #expect(keptRanges == [quietSpan])
    #expect(try await library.unsentLocations(limit: 10).fixes.count == 1)

    // Replaying the outbox against Mac B sends both preserved playback quiet ranges to Mac B.
    let clientB = try #require(fence.client(macB, session: session))
    try await Outbox.replay(library, client: clientB)
    #expect(try await library.pendingEdits().entries.isEmpty)
    let macBQuietPosts = PairingStubProtocol.records.withLock { records in
        records.filter { $0.host == "mac-b.test" && $0.path.hasSuffix("/quiet-ranges") }
    }
    #expect(macBQuietPosts.count == 2)

    // Release Mac A's in-flight response: it must throw CancellationError and never apply cursor 99.
    PairingStubProtocol.holdHost.withLock { $0 = nil }
    releaseCont.finish()
    await #expect(throws: CancellationError.self) { _ = try await inFlightA.value }
    #expect(try await library.feedCursor() == nil)

    // Any further call (including raw backup uploads) on Mac A's pinned client fails immediately without hitting the network.
    let packFile = dir.appending(path: "pack.bin")
    try Data("pack".utf8).write(to: packFile)
    let beforeCount = PairingStubProtocol.records.withLock { $0.count }
    await #expect(throws: CancellationError.self) { _ = try await clientA.feed(since: nil, wait: 0) }
    await #expect(throws: CancellationError.self) {
        try await clientA.putPack(source: "limitless-pendant", name: "p1", file: packFile, sha256: "abc")
    }
    #expect(PairingStubProtocol.records.withLock { $0.count } == beforeCount)

    // Mac B's pinned driver pulls cleanly from cursor nil with Mac B's token.
    let driverB = Driver(library: library, client: clientB, capture: nil)
    #expect(try await driverB.pull(wait: 0))
    #expect(try await library.feedCursor() == "1")
    #expect(try await library.hasPulledWholeFeed())

    // An in-flight raw backup upload also throws CancellationError if pairing flips before completion.
    let (rawStartedStream, rawStartedCont) = AsyncStream<Void>.makeStream()
    let (rawReleaseStream, rawReleaseCont) = AsyncStream<Void>.makeStream()
    defer { rawReleaseCont.finish() }
    PairingStubProtocol.heldStarted.withLock { $0 = rawStartedCont }
    PairingStubProtocol.heldStream.withLock { $0 = rawReleaseStream }
    PairingStubProtocol.holdHost.withLock { $0 = "mac-b.test" }
    let inFlightRaw = Task {
        try await clientB.putPack(source: "limitless-pendant", name: "p2", file: packFile, sha256: "def")
    }
    for await _ in rawStartedStream { break }
    fence.advance()
    PairingStubProtocol.holdHost.withLock { $0 = nil }
    rawReleaseCont.finish()
    await #expect(throws: CancellationError.self) { try await inFlightRaw.value }

    let records = PairingStubProtocol.records.withLock { $0 }
    #expect(records.count == 5)
    #expect(records[0].host == "mac-a.test" && records[0].auth == "Bearer token-a")
    #expect(
        records[1].host == "mac-b.test" && records[1].auth == "Bearer token-b"
            && records[1].path.hasSuffix("/quiet-ranges"))
    #expect(
        records[2].host == "mac-b.test" && records[2].auth == "Bearer token-b"
            && records[2].path.hasSuffix("/quiet-ranges"))
    #expect(
        records[3].host == "mac-b.test" && records[3].auth == "Bearer token-b" && records[3].path.hasSuffix("/changes"))
    #expect(records[3].query?.contains("since=42") != true)
    #expect(records[4].host == "mac-b.test" && records[4].path.hasSuffix("/backup/packs/limitless-pendant/p2"))
}
