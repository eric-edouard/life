import Foundation
import IrohLib
import Security
import Synchronization
import Testing

@testable import MacLink

@Test func phonePairingLinksCannotGrantDesktopAuthority() throws {
    let proof = String(repeating: "a", count: 43)
    let life = "life=https://life.example&code=ABC123&phoneProof=\(proof)"
    let voice = "url=https://voice.example&token=abcdefghijklmnop"
    for query in [life, "\(life)&\(voice)", "life=https://life.example&code=ABC123"] {
        let url = try #require(URL(string: "life://pair?\(query)"))
        #expect(PairLink(link: url, destination: .mac) == nil)
        let accepted = try #require(PairLink(link: url, destination: .phone))
        if query.contains("phoneProof") { #expect(accepted.life?.phoneProof == proof) }
        if query.contains("token=") { #expect(accepted.server != nil) }
    }
}

// Keychain attribute dictionaries hold Security types and are not Sendable; the mutex serializes every mutation.
struct FakeItemsState: @unchecked Sendable {
    var added: [[String: Any]] = []
    var updated: [(query: [String: Any], changes: [String: Any])] = []
    var deleted: [[String: Any]] = []
    var reads: [[String: Any]] = []
    var rows: [[String: Any]] = []
    var password: String?
    /// What a data read answers when there is no password: cancelled, else what a re-enrolled Face ID leaves.
    var readFailure = errSecUserCanceled
    var updateStatus: OSStatus = errSecSuccess
}

/// A Keychain in memory: records each call's dictionary, answers listing from what it holds.
final class FakeSavedLoginItems: SavedLoginItems, Sendable {
    private let state = Mutex(FakeItemsState())

    var added: [[String: Any]] { state.withLock { $0.added } }
    var updated: [(query: [String: Any], changes: [String: Any])] { state.withLock { $0.updated } }
    var deleted: [[String: Any]] { state.withLock { $0.deleted } }
    var reads: [[String: Any]] { state.withLock { $0.reads } }
    var rows: [[String: Any]] {
        get { state.withLock { $0.rows } }
        set { state.withLock { $0.rows = newValue } }
    }
    var password: String? {
        get { state.withLock { $0.password } }
        set { state.withLock { $0.password = newValue } }
    }

    let unavailable = Mutex(false)
    var readFailure: OSStatus {
        get { state.withLock { $0.readFailure } }
        set { state.withLock { $0.readFailure = newValue } }
    }

    var updateStatus: OSStatus {
        get { state.withLock { $0.updateStatus } }
        set { state.withLock { $0.updateStatus = newValue } }
    }

    func add(_ item: [String: Any]) -> OSStatus { state.withLock { $0.added.append(item) }; return errSecSuccess }
    func update(_ query: [String: Any], with changes: [String: Any]) -> OSStatus {
        state.withLock {
            $0.updated.append((query, changes))
            return $0.updateStatus
        }
    }
    func delete(_ query: [String: Any]) -> OSStatus {
        if unavailable.withLock({ $0 }) { return errSecInteractionNotAllowed }
        state.withLock { $0.deleted.append(query) }; return errSecSuccess
    }
    func copyMatching(_ query: [String: Any]) -> (OSStatus, AnyObject?) {
        if unavailable.withLock({ $0 }) { return (errSecInteractionNotAllowed, nil) }
        return state.withLock {
            if query[kSecReturnData as String] as? Bool == true {
                $0.reads.append(query)
                return $0.password.map { (errSecSuccess, Data($0.utf8) as NSData) } ?? ($0.readFailure, nil)
            }
            return $0.rows.isEmpty ? (errSecItemNotFound, nil) : (errSecSuccess, $0.rows as NSArray)
        }
    }

    static func row(_ server: String, port: Int? = nil, account: String, ref: String) -> [String: Any] {
        var row: [String: Any] = [
            kSecAttrServer as String: server, kSecAttrProtocol as String: kSecAttrProtocolHTTPS as String,
            kSecAttrAccount as String: account, kSecValuePersistentRef as String: Data(ref.utf8),
        ]
        if let port { row[kSecAttrPort as String] = port }
        return row
    }
}

let fixtures = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .appending(path: "fixtures")

/// The links every app reads alike (`fixtures/wire/pairing-links.json`, shared with the Android app): each half on its
/// own, over HTTPS or Life on this device's loopback, or any address over the Mac link the link names.
@Test func aLinkGivesEachHalfWithItsMacLink() throws {
    struct Case: Decodable {
        struct Server: Decodable { let server: String }
        struct Life: Decodable { let origin: String, code: String; let phoneProof: String? }
        let `case`: String
        let link: String
        let pairing: Server?
        let life: Life?
        let macLink: MacLinkAddress?
    }
    let cases = try JSONDecoder().decode(
        [Case].self, from: Data(contentsOf: fixtures.appending(path: "wire/pairing-links.json")))
    #expect(cases.filter { $0.macLink != nil }.count == 2)
    for c in cases {
        let link = PairLink(link: try #require(URL(string: c.link), "\(c.case)"), destination: .phone)
        #expect(link?.server?.server.absoluteString == c.pairing?.server, "\(c.case)")
        #expect(link?.life?.origin.absoluteString == c.life?.origin, "\(c.case)")
        #expect(link?.life?.code == c.life?.code, "\(c.case)")
        #expect(link?.life?.phoneProof == c.life?.phoneProof, "\(c.case)")
        for macLink in [link?.life?.macLink, link?.server?.macLink] where macLink != nil {
            #expect(macLink == c.macLink, "\(c.case)")
        }
    }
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
    func reset() { /* Nothing to tell. */  }
    func read() throws -> Data { reads.isEmpty ? Data() : try reads.removeFirst().get() }
}

private struct Dropped: Error {}

private func piece(_ text: String) -> Result<Data, any Error> { .success(Data(text.utf8)) }

private struct ExchangeSnapshot {
    var answer: HTTPURLResponse?
    var pieces: [String] = []
}

/// What one exchange gave: the answer, each piece of body as it came, and how it ended.
private func exchange(_ request: URLRequest, _ stream: FakeStream) async -> (HTTPURLResponse?, [String], (any Error)?) {
    // Written by the exchange's callbacks, read only once it has ended.
    nonisolated(unsafe) var snapshot = ExchangeSnapshot()
    do {
        try await MacLinkExchange.run(request, over: stream) {
            snapshot.answer = $0
        } body: {
            snapshot.pieces.append(String(decoding: $0, as: UTF8.self))
        }
        return (snapshot.answer, snapshot.pieces, nil)
    } catch { return (snapshot.answer, snapshot.pieces, error) }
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
    @Test func desktopRevocationDropsDerivedDialerIDs() {
        let secret = Mutex(Data(repeating: 7, count: 32))
        MacLinkDialer.configure(role: .app, secret: { secret.withLock { $0 } })
        let original = MacLinkDialer.ids
        #expect(original.count == 2)
        MacLinkSecret.forgetDesktopIdentity { account in
            #expect(account == MacLinkSecret.account)
            secret.withLock { $0 = Data(repeating: 8, count: 32) }
        }
        let replacement = MacLinkDialer.ids
        #expect(replacement.count == 2)
        #expect(Set(original).isDisjoint(with: replacement))
    }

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
                code: "ABCDEF", proof: String(repeating: "p", count: 43), to: address)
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
        _ = try? await dialer.prove(code: "ABCDEF", proof: String(repeating: "p", count: 43), to: address)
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
    func reset() { /* Nothing to tell. */  }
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

/// The connections a dialer is handed, in order: the first two dials fail as ones to a Mac that is out of reach, the
/// next connects.
private actor FirstDialsFail {
    private(set) var count = 0

    func next() throws -> any MacLinkConnection {
        count += 1
        guard count > 2 else { throw URLError(.cannotConnectToHost) }
        return FakeConnection([FakeStream([piece("HTTP/1.1 200 OK\r\n\r\nok")])])
    }
}

/// Failed dials are no drop, so the next is no redial. A run of them is two events: its first, and the dial that ends it.
@Test(.timeLimit(.minutes(1))) func aFailedDialIsNoRedial() async throws {
    let recorded = Mutex<[String]>([])
    let mac = String(repeating: "ef56", count: 16)
    let short = String(mac.prefix(8))
    let address = try #require(MacLinkAddress(mac: mac, relay: "https://relay.example./"))
    let request = URLRequest(url: URL(string: "http://127.0.0.1:46200/mcp")!)
    let dials = FirstDialsFail()
    let dialer = MacLinkDialer(
        dial: { _ in try await dials.next() },
        events: { name, fields in recorded.withLock { if fields["mac"] == short { $0.append(name) } } })
    for _ in 1...2 {
        do {
            try await dialer.exchange(request, with: address) { _ in
            } body: { _ in
            }
            Issue.record("a dial that failed answered")
        } catch {
            #expect((error as? URLError)?.code == .cannotConnectToHost)
        }
    }
    nonisolated(unsafe) var status: Int?  // written by the exchange's callback, read once it has ended
    try await dialer.exchange(request, with: address) {
        status = $0.statusCode
    } body: { _ in
    }
    #expect(status == 200)
    #expect(await dials.count == 3)
    #expect(recorded.withLock { $0 } == ["maclink.dial_failed", "maclink.dial_recovered"])
}

@Test func pairAttemptRetainsSucceededHalvesAndSkipsSpentCodeProofOnRetry() throws {
    let mac = String(repeating: "ab12", count: 16)
    let url = try #require(
        URL(
            string:
                "life://pair?life=http://127.0.0.1:46200&code=ABCDEF&phoneProof=ppppppppppppppppppppppppppppppppppppppppppp&mac=\(mac)&relay=https://relay.example./"
        ))
    let link = try #require(PairLink(link: url, destination: .phone))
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

/// Regression case: the pairing lead read "Checking Your computer (encrypted link)" mid-sentence.
@Test func theLinkReadsLowercaseInsideASentence() throws {
    #expect(
        try #require(URL(string: "http://127.0.0.1:46200")).addressWordsInSentence == "your computer (encrypted link)")
    #expect(
        try #require(URL(string: "https://life.example.com:8443")).addressWordsInSentence == "life.example.com:8443")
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

/// Regression case `messaging-phone-speed`: no session caches anything; chat files are kept by their reader.
@Test func sessionsCacheNothing() {
    let session = MacLinkURLProtocol.makeURLSession()
    defer { session.invalidateAndCancel() }
    #expect(session.configuration.urlCache == nil)
}

@Test func phoneProofIsPartOfTheTransportProof() {
    let proof = MacLinkDialer.pairingProof(code: "ABC234", proof: "qr-secret", ids: ["app", "notifications"])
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

/// Regression case `mac-link-secret-corrupted-recovery`: an unlocked Keychain holding a corrupted non-32-byte item
/// recovers atomically via `save`, while a locked Keychain or lost first-launch race never overwrites.
@Test internal func macLinkSecretRecoversFromCorruptedKeychainItem() {
    let expectedLength: Int = 32
    let fillByte: UInt8 = 0xAB
    let noOpLock: () -> (() -> Void)? = { { _ = expectedLength } }
    var stored: String? = "not-32-bytes"
    var saveCount: Int = 0
    let recovered: Data? = MacLinkSecret.read(
        readRaw: { _ in stored },
        add: { _, _ in false },
        save: { value, _ in
            saveCount += 1
            stored = value
            return true
        },
        acquireRecoveryLock: noOpLock
    )
    #expect(saveCount == 1)
    #expect(recovered?.count == expectedLength)
    #expect(stored == recovered?.base64EncodedString())

    // Locked Keychain (readRaw returns nil, add fails): never calls save, returns nil.
    var lockedSaves: Int = 0
    let locked: Data? = MacLinkSecret.read(
        readRaw: { _ in nil },
        add: { _, _ in false },
        save: { _, _ in
            lockedSaves += 1
            return true
        },
        acquireRecoveryLock: noOpLock
    )
    #expect(locked == nil && lockedSaves == 0)

    // Lost first-launch race: readRaw initially nil, add returns false, second readRaw returns winner's secret.
    let winner: Data = .init(repeating: fillByte, count: expectedLength)
    var reads: Int = 0
    var raceSaves: Int = 0
    let raced: Data? = MacLinkSecret.read(
        readRaw: { _ in
            reads += 1
            return reads == 1 ? nil : winner.base64EncodedString()
        },
        add: { _, _ in false },
        save: { _, _ in
            raceSaves += 1
            return true
        },
        acquireRecoveryLock: noOpLock
    )
    #expect(raced == winner && raceSaves == 0)
}

/// Regression case `mac-link-secret-corrupted-recovery-race`: two concurrent readers observing the same corrupted
/// item serialize through `acquireRecoveryLock`, re-read inside the lock, save once, and return the same 32-byte key.
@Test internal func macLinkSecretSerializesConcurrentCorruptedRecovery() {
    let expectedLength: Int = 32
    let noOpLock: () -> (() -> Void)? = { { _ = expectedLength } }
    var shared: String? = "corrupt-value"
    var sharedSaves: Int = 0
    var readerAResult: Data?
    var lockReleased: Bool = false
    let readerBResult: Data? = MacLinkSecret.read(
        readRaw: { _ in shared },
        add: { _, _ in false },
        save: { value, _ in
            sharedSaves += 1
            shared = value
            return true
        },
        acquireRecoveryLock: {
            // Simulate Reader A winning the cross-process lock after Reader B already observed "corrupt-value".
            readerAResult = MacLinkSecret.read(
                readRaw: { _ in shared },
                add: { _, _ in false },
                save: { value, _ in
                    sharedSaves += 1
                    shared = value
                    return true
                },
                acquireRecoveryLock: noOpLock
            )
            return { lockReleased = true }
        }
    )
    #expect(sharedSaves == 1 && lockReleased)
    #expect(readerAResult?.count == expectedLength)
    #expect(readerAResult == readerBResult)

    // Locked reread returning nil (transient Keychain error) never overwrites the winner.
    var rereadCalls: Int = 0
    var transientSaves: Int = 0
    let transientResult: Data? = MacLinkSecret.read(
        readRaw: { _ in
            rereadCalls += 1
            return rereadCalls == 1 ? "corrupt-value" : nil
        },
        add: { _, _ in false },
        save: { _, _ in
            transientSaves += 1
            return true
        },
        acquireRecoveryLock: noOpLock
    )
    #expect(transientResult == nil && transientSaves == 0)
}

/// Configured App Group returning nil fails recovery safely instead of falling back to process-local temp dir.
@Test internal func macLinkSecretRequiresConfiguredAppGroupContainer() {
    let tempDir: URL = .init(fileURLWithPath: "/tmp/life-test-temp")
    let groupDir: URL = .init(fileURLWithPath: "/tmp/life-test-group")
    let unresolved: URL? = MacLinkSecret.recoveryLockDirectory(
        appGroup: "group.com.example.life",
        containerURL: { _ in nil },
        temporaryDirectory: tempDir
    )
    let resolved: URL? = MacLinkSecret.recoveryLockDirectory(
        appGroup: "group.com.example.life",
        containerURL: { _ in groupDir },
        temporaryDirectory: tempDir
    )
    let unbundled: URL? = MacLinkSecret.recoveryLockDirectory(
        appGroup: nil,
        containerURL: { _ in nil },
        temporaryDirectory: tempDir
    )
    #expect(unresolved == nil && resolved == groupDir && unbundled == tempDir)
}

// MARK: Uploads

/// The Mac's side of an upload: it takes `takes` bytes, each write after `pace`, then stalls or refuses, and answers.
private actor UploadStream: MacLinkStream {
    enum End { case takesAll, stalls, refuses }
    private let (takes, pace, end): (Int, Duration, End)
    private var answer: [Data]
    private(set) var taken = 0
    private(set) var isReset = false
    let began: AsyncStream<Void>.Continuation?

    init(
        takes: Int = .max, pace: Duration = .zero, end: End = .takesAll, answer: String = "HTTP/1.1 200 OK\r\n\r\nok",
        began: AsyncStream<Void>.Continuation? = nil
    ) {
        (self.takes, self.pace, self.end, self.began) = (takes, pace, end, began)
        self.answer = [Data(answer.utf8)]
    }

    func write(_ data: Data) async throws {
        if pace > .zero { try? await Task.sleep(for: pace) }
        guard taken + data.count > takes else {
            taken += data.count
            return
        }
        began?.yield()
        // iroh's own write never ends on a cancel.
        if end == .stalls { await withUnsafeContinuation { (_: UnsafeContinuation<Void, Never>) in } }
        throw Dropped()
    }
    func finish() { /* Nothing to end. */  }
    func reset() { isReset = true }
    func read() -> Data { answer.isEmpty ? Data() : answer.removeFirst() }
}

private func upload(
    _ bytes: Int, over stream: UploadStream, idle: Duration = .seconds(20)
) async throws -> (status: Int?, body: String, sent: [Int64]) {
    var request = URLRequest(url: URL(string: "http://127.0.0.1:46200/files")!)
    request.httpMethod = "POST"
    request.httpBodyStream = InputStream(data: Data(repeating: 7, count: bytes))
    request.setValue("\(bytes)", forHTTPHeaderField: "Content-Length")
    let told = Mutex<(status: Int?, body: String, sent: [Int64])>((nil, "", []))
    try await MacLinkExchange.run(request, over: stream, idle: idle) {
        let count = $0
        told.withLock { $0.sent.append(count) }
    } response: {
        let status = $0.statusCode
        told.withLock { $0.status = status }
    } body: {
        let text = String(bytes: $0, encoding: .utf8) ?? ""
        told.withLock { $0.body += text }
    }
    return told.withLock { $0 }
}

@Test func anUploadTellsEachPieceUntilTheWhole() async throws {
    let done = try await upload(200_000, over: UploadStream())
    #expect(done.status == 200 && done.body == "ok")
    #expect(done.sent.count > 1 && done.sent == done.sent.sorted() && done.sent.last == 200_000)
}

/// The Mac may refuse before the body is whole: its answer is read, never a lost connection.
@Test(arguments: [(401, ""), (507, "The Mac’s disk is full.")])
func aRefusalMidUploadComesBackAsItself(status: Int, words: String) async throws {
    let stream = UploadStream(takes: 100_000, end: .refuses, answer: "HTTP/1.1 \(status) No\r\n\r\n\(words)")
    let refused = try await upload(300_000, over: stream)
    #expect(refused.status == status && refused.body == words)
    #expect((refused.sent.last ?? 0) < 300_000)
}

@Test func anUploadThatMovesNothingEndsAndASlowOneDoesNot() async throws {
    await #expect(throws: URLError(.timedOut)) {
        try await upload(300_000, over: UploadStream(takes: 100_000, end: .stalls), idle: .milliseconds(200))
    }
    // Longer in all than its limit, never idle that long.
    let slow = UploadStream(pace: .milliseconds(150))
    #expect(try await upload(500_000, over: slow, idle: .milliseconds(600)).status == 200)
}

@Test(.timeLimit(.minutes(1))) func anUploadGivenUpOnEndsAtOnceAndTellsTheMac() async throws {
    let file = URL.temporaryDirectory.appending(path: UUID().uuidString)
    try Data(repeating: 7, count: 300_000).write(to: file)
    defer { try? FileManager.default.removeItem(at: file) }
    let address = try #require(
        MacLinkAddress(mac: String(repeating: "ab12", count: 16), relay: "https://relay.example./"))
    let (stalled, began) = AsyncStream<Void>.makeStream()
    let stream = UploadStream(takes: 100_000, end: .stalls, began: began)
    let connection = FakeConnection([stream])
    let dialer = MacLinkDialer { _ in connection }
    var request = URLRequest(url: URL(string: "http://127.0.0.1:46200/files")!)
    request.httpMethod = "POST"
    let going = Task { [request] in try await dialer.upload(file, as: request, with: address) { _ in /* Unread. */ } }
    for await _ in stalled { break }
    going.cancel()
    await #expect(throws: (any Error).self) { try await going.value }
    while await !stream.isReset { await Task.yield() }
}

@Test func desktopOnlyAcceptsAnUnambiguousMacLink() throws {
    let proof = String(repeating: "a", count: 43)
    let base = "life://pair?life=http://127.0.0.1:46200&code=ABC123&mac=\(proof)&relay=https://relay.example"
    let raw = "\(base)&macAppProof=\(proof)"
    let url = try #require(URL(string: raw))
    let link = try #require(PairLink(link: url, destination: .mac))
    #expect(link.life?.transportProof == "macApp:" + proof)
    #expect(link.life?.phoneProof == nil)
    #expect(link.server == nil)
    #expect(PairLink(link: url, destination: .phone) == nil)
    for invalid in [
        "\(base)&macAppProof=x", "\(raw)&phoneProof=\(proof)", "\(raw)&macAppProof=\(proof)",
        "\(raw)&url=https://voice.example&token=abcdefghijklmnop",
    ] {
        let mixed = try #require(URL(string: invalid))
        #expect(PairLink(link: mixed, destination: .mac) == nil)
        #expect(PairLink(link: mixed, destination: .phone) == nil)
    }
}
