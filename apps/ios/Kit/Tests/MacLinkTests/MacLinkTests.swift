import Foundation
import Synchronization
import Testing

@testable import MacLink

private let fixtures = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .appending(path: "fixtures")

/// The links every app reads alike (`fixtures/wire/pairing-links.json`, shared with the Android app): each half on its
/// own, over HTTPS or Life on this device's loopback, or any address over the Mac link the link names.
@Test func aLinkGivesEachHalfWithItsMacLink() throws {
    struct Case: Decodable {
        struct Server: Decodable { let server: String, token: String }
        struct Life: Decodable { let origin: String, code: String; let phoneProof: String? }
        let `case`: String
        let link: String
        let pairing: Server?
        let life: Life?
        let macLink: MacLinkAddress?
    }
    let cases = try JSONDecoder().decode(
        [Case].self, from: Data(contentsOf: fixtures.appending(path: "wire/pairing-links.json")))
    #expect(cases.filter { $0.macLink != nil }.count == 3)
    for c in cases {
        let link = PairLink(link: try #require(URL(string: c.link), "\(c.case)"))
        #expect(link?.server?.server.absoluteString == c.pairing?.server, "\(c.case)")
        #expect(link?.server?.token == c.pairing?.token, "\(c.case)")
        #expect(link?.life?.origin.absoluteString == c.life?.origin, "\(c.case)")
        #expect(link?.life?.code == c.life?.code, "\(c.case)")
        #expect(link?.life?.phoneProof == c.life?.phoneProof, "\(c.case)")
        for macLink in [link?.life?.macLink, link?.server?.macLink] where macLink != nil {
            #expect(macLink == c.macLink, "\(c.case)")
        }
    }
    let devURL = try #require(URL(string: "life-dev://pair?life=https://life.example&code=ABC123"))
    let dev = try #require(PairLink(link: devURL))
    #expect(dev.life?.origin.absoluteString == "https://life.example")
    #expect(dev.life?.code == "ABC123")
}

@Test func aRequestCarriesItsMacLink() throws {
    let address = try #require(
        MacLinkAddress(mac: String(repeating: "ab12", count: 16), relay: "https://relay.example./"))
    var request = URLRequest(url: URL(string: "http://127.0.0.1:46200/mcp")!)
    #expect(request.macLink == nil && !MacLinkURLProtocol.canInit(with: request))
    request.macLink = address
    #expect(request.macLink == address && MacLinkURLProtocol.canInit(with: request))
    request.macLink = nil
    #expect(request.macLink == nil)
}

/// A stream that records what the phone writes and answers with the reads given, in order.
private actor FakeStream: MacLinkStream {
    private(set) var written = Data()
    private(set) var isFinished = false
    private(set) var writes = 0
    private var reads: [Result<Data, any Error>]

    init(_ reads: [Result<Data, any Error>]) { self.reads = reads }

    func write(_ data: Data) {
        written.append(data)
        writes += 1
    }
    func finish() { isFinished = true }
    func read() throws -> Data { reads.isEmpty ? Data() : try reads.removeFirst().get() }
}

private struct Dropped: Error {}

private func piece(_ text: String) -> Result<Data, any Error> { .success(Data(text.utf8)) }

/// What one exchange gave: the answer, each piece of body as it came, and how it ended.
private func exchange(_ request: URLRequest, _ stream: FakeStream) async -> (HTTPURLResponse?, [String], (any Error)?) {
    // Written by the exchange's callbacks, read only once it has ended.
    nonisolated(unsafe) var answer: HTTPURLResponse?
    nonisolated(unsafe) var pieces: [String] = []
    do {
        try await MacLinkExchange.run(request, over: stream) {
            answer = $0
        } body: {
            pieces.append(String(decoding: $0, as: UTF8.self))
        }
        return (answer, pieces, nil)
    } catch { return (answer, pieces, error) }
}

@Test func aRequestGoesAsHTTP10AndItsAnswerIsReadToTheEndOfTheStream() async throws {
    var request = URLRequest(url: URL(string: "http://127.0.0.1:46200/voice/upload?job=a%20b")!)
    request.httpMethod = "PUT"
    request.httpBody = Data("words".utf8)
    request.setValue("Bearer t", forHTTPHeaderField: "Authorization")
    request.setValue("keep-alive", forHTTPHeaderField: "Connection")
    let stream = FakeStream([
        piece("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nSet-Cookie: a\r\n"),
        piece("Set-Cookie: b\r\n\r\n{\"ok\""), piece(":true}"),
    ])
    let (answer, pieces, error) = await exchange(request, stream)
    #expect(error == nil)
    #expect(
        String(decoding: await stream.written, as: UTF8.self)
            == "PUT /voice/upload?job=a%20b HTTP/1.0\r\nHost: 127.0.0.1:46200\r\nConnection: close\r\n"
            + "Content-Length: 5\r\nAuthorization: Bearer t\r\n\r\nwords")
    #expect(await stream.isFinished)
    #expect(answer?.statusCode == 200)
    #expect(answer?.value(forHTTPHeaderField: "content-type") == "application/json")
    #expect(answer?.value(forHTTPHeaderField: "set-cookie") == "a, b")
    #expect(pieces.joined() == #"{"ok":true}"#)
}

@Test func anEventStreamArrivesPieceByPiece() async {
    let stream = FakeStream([
        piece("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\n"),
        piece("data: {\"progress\":1}\n\n"), piece("data: {\"result\":2}\n\n"),
    ])
    let (answer, pieces, error) = await exchange(URLRequest(url: URL(string: "http://127.0.0.1:46200/mcp")!), stream)
    #expect(error == nil)
    #expect(answer?.statusCode == 200)
    #expect(pieces == ["data: {\"progress\":1}\n\n", "data: {\"result\":2}\n\n"])
    #expect(String(decoding: await stream.written, as: UTF8.self).hasPrefix("GET /mcp HTTP/1.0\r\n"))
}

/// Never sent to an HTTP/1.0 request; refused rather than passed on with its chunk sizes in the body.
@Test func aChunkedAnswerIsRefused() async {
    let stream = FakeStream([piece("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n0\r\n\r\n")])
    let (answer, _, error) = await exchange(URLRequest(url: URL(string: "http://127.0.0.1:46200/mcp")!), stream)
    #expect(answer == nil)
    #expect((error as? URLError)?.code == .badServerResponse)
}

/// A connection lost before or during the answer reads as one, so a read is tried again (`ServerClient.send`).
@Test(arguments: [
    [piece("HTTP/1.1 200 OK\r\n"), .failure(Dropped())],
    [piece("HTTP/1.1 200 OK\r\n")],
    [piece("HTTP/1.1 200 OK\r\n\r\npart"), .failure(Dropped())],
])
func aDroppedConnectionIsALostConnection(reads: [Result<Data, any Error>]) async {
    let (_, _, error) = await exchange(URLRequest(url: URL(string: "http://127.0.0.1:46200/mcp")!), FakeStream(reads))
    #expect((error as? URLError)?.code == .networkConnectionLost)
}

/// The one dialer's keys come from the secret this process reads: the two tests that set it run one after the other.
@Suite(.serialized)
struct MacLinkDialerKeys {
    /// One secret, one key per role: the ids a proof names are the same on every launch, and differ with the secret.
    @Test func aPhoneKeyIsOnePerRoleFromTheOneSecret() {
        let secret = Data(repeating: 7, count: 32)
        #expect(MacLinkRole.allCases.map(\.rawValue) == ["app", "notification"])
        MacLinkDialer.configure(role: .app, secret: { secret })
        let ids = MacLinkDialer.ids
        #expect(ids.count == 2)
        #expect(Set(ids).count == 2)
        // As iroh writes an endpoint: its key's public half in hex, the shape the Mac reads a proof's lines in.
        #expect(ids.allSatisfy { $0.wholeMatch(of: /[0-9a-f]{64}/) != nil })
        // The notifications' process names the same ids: a proof pairs the whole phone, whichever role proves it.
        MacLinkDialer.configure(role: .notification, secret: { secret })
        #expect(MacLinkDialer.ids == ids)
        // Another secret is another phone.
        MacLinkDialer.configure(role: .app, secret: { Data(repeating: 8, count: 32) })
        #expect(MacLinkDialer.ids != ids)
    }

    /// A phone with no secret to read yet (a Keychain locked before the first unlock) reaches no Mac, and reads as one
    /// that could not connect, never as one the Mac unpaired.
    @Test func aPhoneWithNoSecretYetReachesNoMac() async throws {
        MacLinkDialer.configure(role: .app, secret: { nil })
        let address = try #require(
            MacLinkAddress(mac: String(repeating: "ab12", count: 16), relay: "https://relay.example./"))
        var request = URLRequest(url: URL(string: "http://127.0.0.1:46200/mcp")!)
        request.macLink = address
        do {
            try await MacLinkDialer.shared.exchange(request, with: address) { _ in
            } body: { _ in
            }
            Issue.record("a request with no secret reached a Mac")
        } catch {
            #expect((error as? URLError)?.code == .cannotConnectToHost)
        }
        do {
            _ = try await MacLinkDialer.shared.prove(
                code: "ABCDEF", phoneProof: String(repeating: "p", count: 43), to: address)
            Issue.record("a proof with no secret reached a Mac")
        } catch {
            #expect((error as? URLError)?.code == .cannotConnectToHost)
        }
    }

    /// A new pairing on another relay closes the endpoint the old one was bound to: it never lingers beside the new one.
    @Test func rebindingToAnotherRelayClosesTheOldEndpoint() async throws {
        MacLinkDialer.configure(role: .app, secret: { Data(repeating: 7, count: 32) })
        let dialer = MacLinkDialer()
        let first = try await dialer.bound(relay: "https://relay-a.example./").value
        let second = try await dialer.bound(relay: "https://relay-b.example./").value
        for _ in 0..<50 where !first.isClosed() { try await Task.sleep(for: .milliseconds(100)) }
        #expect(first.isClosed())
        #expect(!second.isClosed())
        try await second.close()
    }

    /// A proof for a new pairing on another relay runs before that pairing is taken: the paired link's endpoint stays
    /// open whatever the proof's outcome, so a wrong code or a Mac out of reach leaves the old pairing working.
    @Test(.timeLimit(.minutes(1))) func aProofOnAnotherRelayLeavesThePairedEndpointOpen() async throws {
        MacLinkDialer.configure(role: .app, secret: { Data(repeating: 7, count: 32) })
        let dialer = MacLinkDialer()
        let paired = try await dialer.bound(relay: "https://relay-a.example./").value
        let address = try #require(
            MacLinkAddress(mac: String(repeating: "ab12", count: 16), relay: "https://relay-b.example./"))
        _ = try? await dialer.prove(code: "ABCDEF", phoneProof: String(repeating: "p", count: 43), to: address)
        try await Task.sleep(for: .milliseconds(500))
        #expect(!paired.isClosed())
        #expect(try await dialer.bound(relay: "https://relay-a.example./").value === paired)
        try await paired.close()
    }
}

/// A connection the dialer is handed: each stream it opens is the next one given, the last one again once they run out.
private final class FakeConnection: MacLinkConnection {
    private let streams: Mutex<[any MacLinkStream]>

    init(_ streams: [any MacLinkStream]) { self.streams = Mutex(streams) }

    func closeReason() -> String? { nil }
    func close(errorCode: Int64, reason: Data) {}
    func openStream() -> any MacLinkStream { streams.withLock { $0.count > 1 ? $0.removeFirst() : $0[0] } }
}

/// An answer that never comes, as iroh's read waits on a stalled Mac: no cancel ends it. `reading` says it began.
private struct StalledStream: MacLinkStream {
    let reading: AsyncStream<Void>.Continuation

    func write(_ data: Data) {}
    func finish() {}
    func read() async -> Data {
        reading.yield()
        return await withUnsafeContinuation { _ in }
    }
}

/// The connections a dialer made, in order: the first stalls its first answer and refuses the next ones.
private actor Dials {
    private(set) var count = 0
    private let stalled: any MacLinkConnection

    init(stalled: any MacLinkConnection) { self.stalled = stalled }

    func next() -> any MacLinkConnection {
        count += 1
        return count == 1
            ? stalled : FakeConnection([FakeStream([piece("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok")])])
    }
}

/// A request URLSession gave up on (its timeout cancels it) lets its connection go: iroh never ends a read on a cancel,
/// and a stalled connection would otherwise answer every later request with the same wait until QUIC's idle timeout.
@Test(.timeLimit(.minutes(1))) func aRequestGivenUpOnLetsTheNextOneDialAnew() async throws {
    let address = try #require(
        MacLinkAddress(mac: String(repeating: "ab12", count: 16), relay: "https://relay.example./"))
    let request = URLRequest(url: URL(string: "http://127.0.0.1:46200/mcp")!)
    let (reading, began) = AsyncStream<Void>.makeStream()
    let dials = Dials(
        stalled: FakeConnection([
            StalledStream(reading: began), FakeStream([piece("HTTP/1.1 503 Service Unavailable\r\n\r\n")]),
        ]))
    let dialer = MacLinkDialer { _ in await dials.next() }
    let first = Task {
        try await dialer.exchange(request, with: address) { _ in
        } body: { _ in
        }
    }
    for await _ in reading { break }
    first.cancel()
    nonisolated(unsafe) var status: Int?  // written by the exchange's callback, read once it has ended
    try await dialer.exchange(request, with: address) {
        status = $0.statusCode
    } body: { _ in
    }
    #expect(status == 200)
    #expect(await dials.count == 2)
}

/// The connections an outage test makes, in order: the first one's answer is dropped mid-way, the next answers.
private actor OutageDials {
    private(set) var count = 0

    func next() -> any MacLinkConnection {
        count += 1
        return count == 1
            ? FakeConnection([FakeStream([piece("HTTP/1.1 200 OK\r\n"), .failure(Dropped())])])
            : FakeConnection([FakeStream([piece("HTTP/1.1 200 OK\r\n\r\nok")])])
    }
}

/// The phone records its own outages: a connection the Mac dropped, and the dial the next request made for it, both
/// naming the Mac by id only.
@Test(.timeLimit(.minutes(1))) func aDroppedConnectionAndTheNextDialAreThePhonesEvents() async throws {
    let recorded = Mutex<[(name: String, mac: String)]>([])
    let mac = String(repeating: "cd34", count: 16)
    let address = try #require(MacLinkAddress(mac: mac, relay: "https://relay.example./"))
    let request = URLRequest(url: URL(string: "http://127.0.0.1:46200/mcp")!)
    let dials = OutageDials()
    let dialer = MacLinkDialer(
        dial: { _ in await dials.next() },
        events: { name, fields in recorded.withLock { $0.append((name, fields["mac"] ?? "")) } })
    do {
        try await dialer.exchange(request, with: address) { _ in
        } body: { _ in
        }
        Issue.record("a dropped connection answered")
    } catch {
        #expect((error as? URLError)?.code == .networkConnectionLost)
    }
    nonisolated(unsafe) var status: Int?  // written by the exchange's callback, read once it has ended
    try await dialer.exchange(request, with: address) {
        status = $0.statusCode
    } body: { _ in
    }
    #expect(status == 200)
    #expect(await dials.count == 2)
    let short = String(mac.prefix(8))
    #expect(
        recorded.withLock { $0.filter { $0.mac == short }.map(\.name) } == ["maclink.dropped", "maclink.redialed"])
}

/// The connections a dialer is handed, in order: the first dial fails as one to a Mac that is out of reach, the next
/// connects.
private actor FirstDialFails {
    private(set) var count = 0

    func next() throws -> any MacLinkConnection {
        count += 1
        guard count > 1 else { throw URLError(.cannotConnectToHost) }
        return FakeConnection([FakeStream([piece("HTTP/1.1 200 OK\r\n\r\nok")])])
    }
}

/// A dial that failed is no drop: only a link the Mac dropped makes the next dial a redial, so a Mac that was out of
/// reach and then answered records nothing.
@Test(.timeLimit(.minutes(1))) func aFailedDialIsNoRedial() async throws {
    let recorded = Mutex<[String]>([])
    let mac = String(repeating: "ef56", count: 16)
    let short = String(mac.prefix(8))
    let address = try #require(MacLinkAddress(mac: mac, relay: "https://relay.example./"))
    let request = URLRequest(url: URL(string: "http://127.0.0.1:46200/mcp")!)
    let dials = FirstDialFails()
    let dialer = MacLinkDialer(
        dial: { _ in try await dials.next() },
        events: { name, fields in recorded.withLock { if fields["mac"] == short { $0.append(name) } } })
    do {
        try await dialer.exchange(request, with: address) { _ in
        } body: { _ in
        }
        Issue.record("a dial that failed answered")
    } catch {
        #expect((error as? URLError)?.code == .cannotConnectToHost)
    }
    nonisolated(unsafe) var status: Int?  // written by the exchange's callback, read once it has ended
    try await dialer.exchange(request, with: address) {
        status = $0.statusCode
    } body: { _ in
    }
    #expect(status == 200)
    #expect(await dials.count == 2)
    #expect(recorded.withLock { $0 } == [])
}

@Test func pairAttemptRetainsSucceededHalvesAndSkipsSpentCodeProofOnRetry() throws {
    let mac = String(repeating: "ab12", count: 16)
    let url = try #require(
        URL(
            string:
                "life://pair?life=http://127.0.0.1:46200&code=ABCDEF&url=http://127.0.0.1:46201&token=0123456789abcdef&mac=\(mac)&relay=https://relay.example./"
        ))
    let link = try #require(PairLink(link: url))
    let halves = PairAttemptState.halves(of: link)
    #expect(halves == [.life, .server])

    // First attempt needs Mac-link proof and runs both halves.
    var attempt = PairAttemptState()
    #expect(attempt.needsProof(for: link))
    #expect(attempt.pending(from: halves) == [.life, .server])

    // If proof itself failed, retry runs proof and both halves again.
    #expect(attempt.needsProof(for: link))
    #expect(attempt.pending(from: halves) == [.life, .server])

    // Proof succeeds and Life succeeds (spending the pairing code), while Voice server fails.
    attempt.hasProved = true
    attempt.kept.insert(.life)
    #expect(!attempt.needsProof(for: link))
    #expect(attempt.pending(from: halves) == [.server])

    // Retrying Voice server succeeds: nothing left to prove or pair.
    attempt.kept.insert(.server)
    #expect(!attempt.needsProof(for: link))
    #expect(attempt.pending(from: halves).isEmpty)

    // Conversely, if Voice server succeeded first and Life failed, only Life retries.
    let serverFirst = PairAttemptState(hasProved: true, kept: [.server])
    #expect(!serverFirst.needsProof(for: link))
    #expect(serverFirst.pending(from: halves) == [.life])
}

/// Regression case: ios-iroh-address-masking
@Test func loopbackOverTheMacLinkReadsAsTheLink() throws {
    #expect(try #require(URL(string: "http://127.0.0.1:46200")).addressWords == "Your computer (encrypted link)")
    #expect(try #require(URL(string: "https://life.example.com")).addressWords == "life.example.com")
    #expect(try #require(URL(string: "https://life.example.com:8443")).addressWords == "life.example.com:8443")
}

@Test(.timeLimit(.minutes(1))) func withinReturnsValueAndTimesOutWhenStalled() async throws {
    let fast = try await MacLinkDialer.within(.seconds(5)) { 42 }
    #expect(fast == 42)
    do {
        _ = try await MacLinkDialer.within(.milliseconds(50)) {
            await withUnsafeContinuation { (_: UnsafeContinuation<Int, Never>) in }
        }
        Issue.record("stalled work did not time out")
    } catch {
        #expect((error as? URLError)?.code == .timedOut)
    }
}

/// Regression case `messaging-phone-speed`: only a caller's explicit memory-only cache is installed.
@Test func sessionsKeepChatFilesInMemoryOnly() {
    let uncached = MacLinkURLProtocol.makeURLSession()
    defer { uncached.invalidateAndCancel() }
    #expect(uncached.configuration.urlCache == nil)
    let cache = URLCache(memoryCapacity: 64 * 1024 * 1024, diskCapacity: 0, directory: nil)
    let files = MacLinkURLProtocol.makeURLSession(cache: cache)
    defer { files.invalidateAndCancel() }
    #expect(files.configuration.urlCache === cache)
    #expect(files.configuration.urlCache?.diskCapacity == 0)
    #expect(files.configuration.urlCache?.memoryCapacity == 64 * 1024 * 1024)
}

/// Regression case `messaging-phone-speed`: the Mac-link protocol permits only chat-file responses into RAM.
@Test func onlyChatFilesUseTheMemoryCacheStoragePolicy() throws {
    let files = URLRequest(url: try #require(URL(string: "https://life.example/chat-files/token?form=full")))
    #expect(MacLinkURLProtocol.cacheStoragePolicy(for: files) == .allowedInMemoryOnly)
    for path in ["/mcp", "/files/token", "/chat-files", "/chat-files-other/token"] {
        let request = URLRequest(url: try #require(URL(string: "https://life.example" + path)))
        #expect(MacLinkURLProtocol.cacheStoragePolicy(for: request) == .notAllowed)
    }
}

@Test func phoneProofIsPartOfTheTransportProof() {
    let proof = MacLinkDialer.pairingProof(code: "ABC234", phoneProof: "qr-secret", ids: ["app", "notifications"])
    #expect(String(decoding: proof, as: UTF8.self) == "ABC234\nqr-secret\napp\nnotifications")
}

/// An upload's stream is piped a chunk at a time under the length `URLSession` gave it, never read whole first.
@Test func anUploadStreamIsPipedInChunksUnderItsLength() async throws {
    let words = Data(repeating: 7, count: MacLinkExchange.chunkSize * 2 + 10)
    var request = URLRequest(url: URL(string: "http://127.0.0.1:46200/voice/upload")!)
    request.httpMethod = "PUT"
    request.httpBodyStream = InputStream(data: words)
    request.setValue("\(words.count)", forHTTPHeaderField: "Content-Length")
    let stream = FakeStream([piece("HTTP/1.1 200 OK\r\n\r\n")])
    let (answer, _, error) = await exchange(request, stream)
    #expect(error == nil && answer?.statusCode == 200)
    let written = await stream.written
    let head = Data(
        ("PUT /voice/upload HTTP/1.0\r\nHost: 127.0.0.1:46200\r\nConnection: close\r\n"
            + "Content-Length: \(words.count)\r\n\r\n").utf8)
    #expect(written == head + words)
    #expect(await stream.writes == 4)
}

/// A body stream with no length is read whole, as its length must go in the head.
@Test func anUploadStreamWithNoLengthIsReadWhole() async throws {
    var request = URLRequest(url: URL(string: "http://127.0.0.1:46200/voice/upload")!)
    request.httpMethod = "PUT"
    request.httpBodyStream = InputStream(data: Data("words".utf8))
    let stream = FakeStream([piece("HTTP/1.1 200 OK\r\n\r\n")])
    _ = await exchange(request, stream)
    #expect(String(decoding: await stream.written, as: UTF8.self).hasSuffix("Content-Length: 5\r\n\r\nwords"))
    #expect(await stream.writes == 1)
}
