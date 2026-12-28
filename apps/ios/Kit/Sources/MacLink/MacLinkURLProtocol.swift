import CryptoKit
import Foundation
import IrohLib
import Synchronization

/// A request tagged with a Mac link (`URLRequest.macLink`, set from its pairing) goes over it: on its own stream of one
/// iroh connection to that Mac, which pipes it to the connector's port (mac-link.ts). Every other request goes as usual.
/// Its callers see plain `URLSession` answers: a body as it arrives (an event stream piece by piece), and a dropped
/// connection as `URLError.networkConnectionLost`, which a read retries once (`MCPClient`, `ServerClient.send`).
/// URLProtocol requires its inherited unchecked conformance; all added mutable state stays inside loading.
public final class MacLinkURLProtocol: URLProtocol, @unchecked Sendable {
    #if DEBUG
        /// The end-to-end tests' fake Life (`Life/E2E`): a `URLProtocol` set before any session is made. Debug only.
        nonisolated(unsafe) public static var protocolsOfTests: [AnyClass] = []
    #endif

    /// The one session maker for every client of Life and the voice server. A direct request with no path fails at
    /// once, never waits for one; one over the Mac link may wait while the Mac is dialed (up to 10 s, `MacLinkDialer`).
    /// Ephemeral: nothing is cached or kept on disk.
    /// Chat files are kept by their reader (`MCPClient.readChatFile`), never by the session.
    public static func makeURLSession() -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.waitsForConnectivity = false
        configuration.urlCache = nil
        var protocols: [AnyClass] = [MacLinkURLProtocol.self]
        #if DEBUG
            protocols = protocolsOfTests + protocols
        #endif
        configuration.protocolClasses = protocols + (configuration.protocolClasses ?? [])
        return URLSession(configuration: configuration)
    }

    /// The exchange under way, and the run loop and mode `startLoading` was called on: every word to `client` goes
    /// there, as `URLProtocol` asks. Behind a lock: `URLProtocol` calls start and stop from its own threads.
    private struct Loading {
        var task: Task<Void, Never>?
        var runLoop: CFRunLoop?
        var mode = CFRunLoopMode.defaultMode.rawValue
    }
    private let loading = Mutex(Loading())

    override public static func canInit(with request: URLRequest) -> Bool { request.macLink != nil }

    override public static func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override public func startLoading() {
        let request = request
        loading.withLock {
            $0.runLoop = CFRunLoopGetCurrent()
            $0.mode = RunLoop.current.currentMode.map { $0.rawValue as CFString } ?? $0.mode
        }
        let task = Task {
            do {
                guard let address = request.macLink else { throw URLError(.unsupportedURL) }
                try await MacLinkDialer.shared.exchange(request, with: address) { response in
                    toClient {
                        $0.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
                    }
                } body: { data in
                    toClient { $0.urlProtocol(self, didLoad: data) }
                }
                toClient { $0.urlProtocolDidFinishLoading(self) }
            } catch {
                guard !Task.isCancelled else { return }
                toClient { $0.urlProtocol(self, didFailWithError: error) }
            }
        }
        loading.withLock { $0.task = task }
    }

    override public func stopLoading() { loading.withLock { $0.task }?.cancel() }

    private func toClient(_ say: @escaping @Sendable (any URLProtocolClient) -> Void) {
        guard let client else { return }
        loading.withLock { loading in
            guard let runLoop = loading.runLoop else { return }
            CFRunLoopPerformBlock(runLoop, loading.mode) { say(client) }
            CFRunLoopWakeUp(runLoop)
        }
    }
}

/// One stream of the Mac link, as an exchange uses it: IrohLib's `BiStream` in the app, a fake in tests.
protocol MacLinkStream: Sendable {
    func write(_ data: Data) async throws
    /// No more bytes from the phone: the request is whole.
    func finish() async throws
    /// The next bytes of the answer; empty at its end.
    func read() async throws -> Data
    /// Gives the request up before it is whole: the Mac sees the phone gone.
    func reset() async throws
}

extension BiStream: MacLinkStream {
    func write(_ data: Data) async throws { try await send().writeAll(buf: data) }
    func finish() async throws { try await send().finish() }
    func read() async throws -> Data { try await recv().read(sizeLimit: 64 * 1024) }
    func reset() async throws { try await send().reset(errorCode: 0) }
}

/// One connection to a Mac, as the dialer uses it: IrohLib's `Connection` in the app, a fake in tests (the Mac's side
/// has the same seam, `MacLinkConnection` in mac-link.ts).
protocol MacLinkConnection: AnyObject, Sendable {
    func closeReason() -> String?
    func close(errorCode: Int64, reason: Data) throws
    /// A new stream for one exchange.
    func openStream() async throws -> any MacLinkStream
}

extension Connection: MacLinkConnection {
    func openStream() async throws -> any MacLinkStream { try await openBi() }
}

/// One request and its answer as bytes on a stream (the wire contract in docs/architecture.md, "Mac link"): HTTP/1.0
/// with `Connection: close` and `Host:`, and an answer read to the end of the stream (Bun answers with an `HTTP/1.1`
/// status line, and a streamed body has no length).
enum MacLinkExchange {
    /// `idle`: how long one write or read may move nothing (an upload's; every other request is `URLSession`'s to end).
    /// `sent`: the body's bytes written so far.
    static func run(
        _ request: URLRequest, over stream: some MacLinkStream, idle: Duration? = nil,
        sent: (Int64) -> Void = { _ in /* Only an upload is followed. */ }, response: (HTTPURLResponse) -> Void,
        body: (Data) -> Void
    ) async throws {
        let stream = IdleLimited(stream: stream, limit: idle)
        guard let url = request.url else { throw URLError(.badURL) }
        let upload = Self.body(of: request)
        var head: Data
        var rest = Data()
        do {
            do {
                switch upload {
                case .whole(let payload):
                    try await stream.write(Self.head(of: request, url: url, length: payload.count) + payload)
                case .streamed(let source, let length):
                    try await stream.write(Self.head(of: request, url: url, length: length))
                    try await Self.pipe(source, length: length, to: stream, sent: sent)
                }
                try await stream.finish()
            } catch is Unwritten {
                // The Mac took no more of it: it may have answered already (a 401, a full disk), else the read fails.
            }
            head = Data()
            while true {
                let read = try await stream.read()
                guard !read.isEmpty else { throw URLError(.networkConnectionLost) }
                head.append(read)
                if let end = head.range(of: Data("\r\n\r\n".utf8)) {
                    rest = head[end.upperBound...]
                    head = head[..<end.lowerBound]
                    break
                }
            }
        } catch is CancellationError {
            throw CancellationError()
        } catch let error as URLError where error.code == .timedOut {
            throw error
        } catch {
            throw URLError(.networkConnectionLost)
        }
        let answer = try Self.response(String(decoding: head, as: UTF8.self), url: url)
        // Never sent to an HTTP/1.0 request (Bun ends a streamed body by closing): bytes this reader would pass on as is.
        guard answer.value(forHTTPHeaderField: "transfer-encoding") == nil else { throw URLError(.badServerResponse) }
        response(answer)
        if !rest.isEmpty { body(Data(rest)) }
        do {
            while case let read = try await stream.read(), !read.isEmpty { body(read) }
        } catch is CancellationError {
            throw CancellationError()
        } catch let error as URLError where error.code == .timedOut {
            throw error
        } catch {
            throw URLError(.networkConnectionLost)
        }
    }

    static func head(of request: URLRequest, url: URL, length: Int) -> Data {
        let path = url.path(percentEncoded: true)
        let target = (path.isEmpty ? "/" : path) + (url.query(percentEncoded: true).map { "?\($0)" } ?? "")
        let host = (url.host() ?? "") + (url.port.map { ":\($0)" } ?? "")
        let ours: Set = ["host", "connection", "content-length"]
        var lines = ["\(request.httpMethod ?? "GET") \(target) HTTP/1.0", "Host: \(host)", "Connection: close"]
        if length > 0 || request.httpMethod ?? "GET" != "GET" {
            lines.append("Content-Length: \(length)")
        }
        for (name, value) in (request.allHTTPHeaderFields ?? [:]).sorted(by: { $0.key < $1.key })
        where !ours.contains(name.lowercased()) {
            lines.append("\(name): \(value)")
        }
        return Data((lines.joined(separator: "\r\n") + "\r\n\r\n").utf8)
    }

    /// The status line and headers, as `URLSession` would have given them.
    static func response(_ head: String, url: URL) throws -> HTTPURLResponse {
        let lines = head.components(separatedBy: "\r\n")
        let status = lines.first?.split(separator: " ").dropFirst().first.flatMap { Int($0) }
        var fields: [String: String] = [:]
        for line in lines.dropFirst() {
            guard let colon = line.firstIndex(of: ":") else { continue }
            let name = String(line[..<colon])
            let value = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
            fields[name] = fields[name].map { "\($0), \(value)" } ?? value
        }
        guard let status,
            let answer = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: fields)
        else { throw URLError(.badServerResponse) }
        return answer
    }

    /// An upload's body is read and written in pieces of this size, never held whole.
    static let chunkSize = 64 * 1024

    /// A request's body as the exchange sends it: in memory already, or a stream to pipe whose length the head needs.
    enum Body {
        case whole(Data)
        case streamed(InputStream, length: Int)
    }

    /// `URLSession` hands an upload's body to a `URLProtocol` as a stream with its `Content-Length` (from data and from
    /// a file alike): that length goes in the head and the stream is piped. A stream with no length is read whole first.
    static func body(of request: URLRequest) -> Body {
        if let data = request.httpBody { return .whole(data) }
        guard let source = request.httpBodyStream else { return .whole(Data()) }
        if let length = request.value(forHTTPHeaderField: "Content-Length").flatMap({ Int($0) }), length >= 0 {
            return .streamed(source, length: length)
        }
        return .whole(readAll(source))
    }

    /// Writes exactly `length` bytes of `source` to `stream`, a chunk at a time; a body shorter than its length is a
    /// failed upload.
    private static func pipe(
        _ source: InputStream, length: Int, to stream: some MacLinkStream, sent: (Int64) -> Void
    ) async throws {
        var chunk = [UInt8](repeating: 0, count: chunkSize)
        source.open()
        defer { source.close() }
        var left = length
        while left > 0 {
            let count = source.read(&chunk, maxLength: min(chunk.count, left))
            guard count > 0 else { throw URLError(.cannotDecodeRawData) }
            try await stream.write(Data(chunk[..<count]))
            left -= count
            sent(Int64(length - left))
        }
    }

    /// A body stream with no length, whole: its length goes in the head.
    private static func readAll(_ stream: InputStream) -> Data {
        var data = Data()
        var chunk = [UInt8](repeating: 0, count: chunkSize)
        stream.open()
        defer { stream.close() }
        while case let count = stream.read(&chunk, maxLength: chunk.count), count > 0 {
            data.append(chunk, count: count)
        }
        return data
    }
}

/// A write the Mac did not take.
private struct Unwritten: Error {}

/// A stream whose every write and read ends at once on a cancel, and fails once it moved nothing for `limit`: iroh's own
/// never do. Without a limit, the stream as it is.
private struct IdleLimited<Stream: MacLinkStream>: MacLinkStream {
    let stream: Stream
    let limit: Duration?

    func write(_ data: Data) async throws {
        try await limited { [stream] in
            do { try await stream.write(data) } catch { throw Unwritten() }
        }
    }
    func finish() async throws {
        try await limited { [stream] in
            do { try await stream.finish() } catch { throw Unwritten() }
        }
    }
    func read() async throws -> Data { try await limited { [stream] in try await stream.read() } }
    func reset() async throws { try await stream.reset() }

    private func limited<T: Sendable>(_ work: @escaping @Sendable () async throws -> T) async throws -> T {
        guard let limit else { return try await work() }
        return try await MacLinkDialer.within(limit, work)
    }
}

/// What a process is on the Mac link: the app and its notification extension dial with a key of their own, and a proof
/// names every role's id, so one pairing pairs the whole phone.
public enum MacLinkRole: String, CaseIterable, Sendable {
    case app, notification
}

/// The phone's one iroh endpoint and its connection to each Mac, shared by every request of this process. Each process
/// role dials with its own key, SHA-256 of one secret kept in the app's Keychain group and the role (`configure`): stable
/// for the life of the install, so the Mac knows this phone by the ids a proof names. No discovery: the Mac is dialed by
/// its key through its relay, and iroh moves to a direct path when one opens.
public actor MacLinkDialer {
    public static let shared = MacLinkDialer()
    private static let alpn = Data("life/1".utf8)
    /// The protocol a proof of the pairing code goes on, before the Mac pipes anything (`life/pair/1`, mac-link.ts).
    private static let proveAlpn = Data("life/pair/1".utf8)
    /// The Mac link starts up to 5 s after the first pairing makes the Mac's key (`KEY_EVERY`, mac-link.ts).
    private static let dialFor = Duration.seconds(10)

    /// The keys one secret gives: this process's own, and every role's endpoint id as a proof names it.
    private struct Keys: Sendable {
        let ids: [String]
        let own: Data
    }

    /// This process's role, where its secret comes from (`configure`), and the keys once derived.
    private struct Setup: Sendable {
        var role = MacLinkRole.app
        var secretOf: (@Sendable () -> Data?)?
        var derived: Keys?
    }
    private static let setup = Mutex(Setup())

    /// Sets this process's role and where the one secret comes from (`MacLinkSecret.read`); its keys are derived at the
    /// first dial or prove, so a launch reads no Keychain that may still be locked.
    nonisolated public static func configure(role: MacLinkRole, secret: @escaping @Sendable () -> Data?) {
        setup.withLock { $0 = Setup(role: role, secretOf: secret) }
    }

    /// A later pairing must never reuse a connection authenticated with the discarded identity.
    nonisolated static func forgetIdentity() {
        shared.connections.withLock { $0.removeAll() }
        setup.withLock { $0.derived = nil }
    }

    /// Every role's endpoint id, one per line in a proof (the tests read it too).
    nonisolated static var ids: [String] { keys()?.ids ?? [] }

    /// This process's key and every role's id, from the secret; nil while there is no secret to read.
    nonisolated private static func keys() -> Keys? {
        setup.withLock { setup in
            if let derived = setup.derived { return derived }
            guard let secret = setup.secretOf?() else { return nil }
            let ids = ids(of: secret)
            guard ids.count == MacLinkRole.allCases.count else { return nil }
            let both = Keys(ids: ids, own: key(of: secret, role: setup.role))
            setup.derived = both
            return both
        }
    }

    nonisolated static func ids(of secret: Data) -> [String] {
        MacLinkRole.allCases.compactMap { each in
            (try? SecretKey.fromBytes(bytes: key(of: secret, role: each))).map { "\($0.public())" }
        }
    }

    /// One role's 32-byte key: the secret and the role, hashed apart so no process shares an endpoint id.
    nonisolated private static func key(of secret: Data, role: MacLinkRole) -> Data {
        Data(SHA256.hash(data: secret + Data(role.rawValue.utf8)))
    }

    private typealias Dial = Task<any MacLinkConnection, any Error>

    /// How a connection to a Mac is made: nil, by iroh from this process's endpoint (`shared`); a fake in tests.
    private let dialer: (@Sendable (MacLinkAddress) async throws -> any MacLinkConnection)?
    private var endpoint: Task<Endpoint, any Error>?
    private var boundRelay: String?
    private var boundIDs: [String]?

    /// The dial each Mac's next request goes over. Behind a lock, not the actor: a request given up on lets its
    /// connection go from its cancellation handler, which cannot wait for the actor.
    private let connections = Mutex<[String: Dial]>([:])
    /// Every Mac whose link it dropped: the next request's dial for one is a redial (`maclink.redialed`).
    private let dropped = Mutex<Set<String>>([])
    /// The dials that failed in a row, by Mac. Only the first is an event, as sending an event dials too; the dial that
    /// ends them says how many.
    private var failedDials: [String: Int] = [:]
    /// Where this dialer records what only it sees: the app's `appEvent` in the app.
    private let events: @Sendable (String, [String: String]) -> Void

    init(
        dial: (@Sendable (MacLinkAddress) async throws -> any MacLinkConnection)? = nil,
        events: @escaping @Sendable (String, [String: String]) -> Void = AppEvents.record
    ) {
        dialer = dial
        self.events = events
    }

    /// One exchange on a new stream to the Mac. A connection that fails it, or one a request gave up on (URLSession's
    /// timeout, or any cancel: iroh's calls never end on one, so the exchange stays suspended), is let go: the next
    /// request dials again instead of waiting on a dead one until QUIC's idle timeout. A connection given up on is not
    /// closed: other exchanges may still be answered on it. The stalled exchange keeps it open until QUIC ends it.
    /// With an `idle` a cancel ends this exchange alone, at once, and the connection stays (an upload; his computer's screen).
    @preconcurrency
    public func exchange(
        _ request: URLRequest, with address: MacLinkAddress, idle: Duration? = nil,
        sent: @Sendable (Int64) -> Void = { _ in /* Only an upload is followed. */ },
        response: @Sendable (HTTPURLResponse) -> Void,
        body: @Sendable (Data) -> Void
    ) async throws {
        let (dial, connection, stream) = try await stream(to: address)
        do {
            try await withTaskCancellationHandler {
                try await MacLinkExchange.run(
                    request, over: stream, idle: idle, sent: sent, response: response, body: body)
            } onCancel: {
                // An upload he removed says nothing of the connection: the Mac is told, so it drops its part now.
                if idle == nil { letGo(dial, of: address) } else { Task { try? await stream.reset() } }
            }
        } catch let error as URLError where error.code == .timedOut {
            // Stalled, as a cancel is: let go, never closed under the other exchanges.
            letGo(dial, of: address)
            Task { try? await stream.reset() }
            throw error
        } catch let error as URLError where error.code == .networkConnectionLost {
            letGo(dial, of: address)
            let refused = Self.isClosedAsNotPaired(connection, error)
            try? connection.close(errorCode: 0, reason: Data())
            // A "not paired" close is a pairing refusal, not an outage: only a paired link the Mac dropped is one.
            guard !refused else { throw URLError(.userAuthenticationRequired) }
            dropped.withLock { _ = $0.insert(address.mac) }
            events("maclink.dropped", ["mac": String(address.mac.prefix(8))])
            throw error
        }
    }

    /// How long an upload may move nothing before it is given up: it may last as long as its bytes keep going.
    static let uploadIdle = Duration.seconds(60)

    /// Sends `file` as `request`'s body, never held whole, and gives the Mac's answer; `sent` hears the bytes written.
    /// Straight on the link: `URLSession` would end it at its timeout, as it hears nothing before the answer. A cancel
    /// ends it at once and tells the Mac.
    @preconcurrency
    public func upload(
        _ file: URL, as request: URLRequest, with address: MacLinkAddress, sent: @Sendable (Int64) -> Void
    ) async throws -> (Data, HTTPURLResponse) {
        guard let length = try file.resourceValues(forKeys: [.fileSizeKey]).fileSize,
            let source = InputStream(url: file)
        else { throw URLError(.cannotOpenFile) }
        var request = request
        request.httpBodyStream = source
        request.setValue("\(length)", forHTTPHeaderField: "Content-Length")
        let answer = Mutex<(body: Data, head: HTTPURLResponse?)>((Data(), nil))
        try await exchange(request, with: address, idle: Self.uploadIdle, sent: sent) { head in
            answer.withLock { $0.head = head }
        } body: { data in
            answer.withLock { $0.body.append(data) }
        }
        let (body, head) = answer.withLock { $0 }
        guard let head else { throw URLError(.badServerResponse) }
        return (body, head)
    }

    /// Proves this Mac's code and QR-only secret (`life/pair/1`), naming this phone's ids, before either of Life's halves is asked
    /// anything: the Mac then pipes this phone's streams. False when the Mac refused the code. It runs before the new
    /// pairing is taken, so it never rebinds the shared endpoint: on another relay it binds its own, closed after, and a
    /// failed pairing leaves the old one's connections working.
    public func prove(code: String, proof: String, to address: MacLinkAddress) async throws -> Bool {
        if let endpoint, boundIDs == Self.ids, boundRelay == address.relay, let live = try? await endpoint.value {
            return try await Self.prove(code: code, proof: proof, to: address, from: live)
        }
        guard let keys = Self.keys() else { throw URLError(.cannotConnectToHost) }
        let own = try await Self.bind(relay: address.relay, key: keys.own)
        defer { Task { try? await own.close() } }
        return try await Self.prove(code: code, proof: proof, to: address, from: own)
    }

    static func pairingProof(code: String, proof: String, ids: [String]) -> Data {
        Data(([code, proof] + ids).joined(separator: "\n").utf8)
    }

    private static func prove(code: String, proof: String, to address: MacLinkAddress, from endpoint: Endpoint)
        async throws -> Bool
    {
        let connection = try await dial(address, alpn: proveAlpn, from: endpoint)
        defer { try? connection.close(errorCode: 0, reason: Data()) }
        // A Mac that took the dial but never answers must not hold the pairing: the stream calls are bounded too.
        return try await within(dialFor) {
            let stream = try await connection.openBi()
            try await stream.send().writeAll(buf: pairingProof(code: code, proof: proof, ids: ids))
            try await stream.send().finish()
            let answer = try await stream.recv().readToEnd(sizeLimit: 16)
            return String(decoding: answer, as: UTF8.self).hasPrefix("ok")
        }
    }

    /// `work`, or `URLError.timedOut` once `limit` passes, or `CancellationError` on a cancel: iroh's calls never end on
    /// one, so the race leaves the stalled call behind and returns at once. ponytail: repeated stalls leave uncancelled
    /// iroh tasks alive until iroh returns; cancel them if iroh-ffi exposes cancellation (#2463).
    nonisolated static func within<T: Sendable>(
        _ limit: Duration, _ work: @escaping @Sendable () async throws -> T
    ) async throws -> T {
        let (results, sink) = AsyncThrowingStream<T, any Error>.makeStream()
        Task {
            do { sink.yield(try await work()) } catch { sink.finish(throwing: error) }
            sink.finish()
        }
        let timer = Task {
            try await Task.sleep(for: limit)
            sink.finish(throwing: URLError(.timedOut))
        }
        // An upload makes one of these for every piece: none outlives its call.
        defer { timer.cancel() }
        return try await withTaskCancellationHandler {
            for try await value in results { return value }
            throw CancellationError()
        } onCancel: {
            sink.finish(throwing: CancellationError())
        }
    }

    /// A new stream: on the connection held, or a new one when it is gone.
    private func stream(to address: MacLinkAddress) async throws -> (Dial, any MacLinkConnection, any MacLinkStream) {
        if let held = connections.withLock({ $0[address.mac] }), let connection = try? await held.value,
            connection.closeReason() == nil, let stream = try? await connection.openStream()
        {
            return (held, connection, stream)
        }
        let dial = Dial { try await connect(to: address) }
        connections.withLock { $0[address.mac] = dial }
        if dropped.withLock({ $0.remove(address.mac) != nil }) {
            events("maclink.redialed", ["mac": String(address.mac.prefix(8))])
        }
        let started = ContinuousClock.now
        do {
            let connection = try await dial.value
            let stream = try await connection.openStream()
            if let failed = failedDials.removeValue(forKey: address.mac) {
                events("maclink.dial_recovered", ["mac": String(address.mac.prefix(8)), "failed": "\(failed)"])
            }
            return (dial, connection, stream)
        } catch {
            letGo(dial, of: address)
            failedDials[address.mac, default: 0] += 1
            if failedDials[address.mac] == 1 {
                let ms = Int((ContinuousClock.now - started) / .milliseconds(1))
                let why = (error as? URLError)?.code == .timedOut ? "timedOut" : "failed"
                events("maclink.dial_failed", ["mac": String(address.mac.prefix(8)), "ms": "\(ms)", "why": why])
            }
            if (try? await endpoint?.value) == nil { endpoint = nil }
            throw URLError(.cannotConnectToHost)
        }
    }

    /// No later request goes over `dial`: only that dial, as another request may already wait on a newer one.
    nonisolated private func letGo(_ dial: Dial, of address: MacLinkAddress) {
        connections.withLock { if $0[address.mac] == dial { $0[address.mac] = nil } }
    }

    private func connect(to address: MacLinkAddress) async throws -> any MacLinkConnection {
        if let dialer { return try await dialer(address) }
        return try await Self.dial(address, alpn: Self.alpn, from: try await bound(relay: address.relay).value)
    }

    /// Whether the Mac closed this connection as "not paired": it closes with application code 401 and `not paired` as
    /// the reason (`mac-link.ts`), which iroh words in its close reason or its thrown error.
    private static func isClosedAsNotPaired(_ connection: any MacLinkConnection, _ error: any Error) -> Bool {
        "\(connection.closeReason() ?? "") \(error)".contains("not paired")
    }

    /// The endpoint is bound to one relay: a Mac on another relay (a new pairing) gets a new endpoint, and the old one
    /// is closed, its sockets and relay connection with it.
    func bound(relay: String) throws -> Task<Endpoint, any Error> {
        guard let keys = Self.keys() else { throw URLError(.cannotConnectToHost) }
        if let endpoint, boundRelay == relay, boundIDs == keys.ids { return endpoint }
        boundIDs = keys.ids
        if let old = endpoint { Task { try? await old.value.close() } }
        boundRelay = relay
        let bind = Task { try await Self.bind(relay: relay, key: keys.own) }
        endpoint = bind
        return bind
    }

    private static func bind(relay: String, key: Data) async throws -> Endpoint {
        let builder = EndpointBuilder()
        builder.applyMinimal()
        builder.relayMode(mode: try RelayMode.customFromUrls(urls: [relay]))
        try builder.secretKey(bytes: key)
        return try await builder.bind()
    }

    private static func dial(_ address: MacLinkAddress, alpn: Data, from endpoint: Endpoint) async throws -> Connection
    {
        let to = EndpointAddr(id: try EndpointId.fromString(s: address.mac), relayUrl: address.relay, addresses: [])
        let deadline = ContinuousClock.now + dialFor
        let minRetryBudget: Duration = .milliseconds(100)
        while true {
            let remaining: Duration = max(minRetryBudget, deadline - ContinuousClock.now)
            do {
                return try await within(remaining) { try await endpoint.connect(addr: to, alpn: alpn) }
            } catch  where ContinuousClock.now < deadline {
                try await Task.sleep(for: .seconds(1))
            }
        }
    }
}
