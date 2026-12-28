import Foundation
import MacLink
import LifeTransport
import Timeline
import Wire

/// Voice requests use the phone's Life bearer and replay once after admission refuses it.
public struct ServerClient: Sendable {
    public enum ClientError: Error, Equatable {
        /// No server or no token yet: the phone isn't paired (`Pairing`).
        case notPaired
        /// `code` is the server's `Error.error` (`held`, `transcription_off`, …).
        case server(status: Int, code: String?, message: String)
        case notHTTP
    }

    /// A 4xx caused by the request itself, so sending it again won't help: not a missing or rejected token (401, 403),
    /// a timeout (408) or a rate limit (429), which pass.
    public static func refuses(_ status: Int) -> Bool {
        (400..<500).contains(status) && ![401, 403, 408, 429].contains(status)
    }

    /// A server identity pinned to one pairing: URL and optional Mac link.
    public struct PinnedPairing: Equatable, Sendable {
        public let server: URL
        let token: String?
        public let macLink: MacLinkAddress?

        public init(server: URL, macLink: MacLinkAddress? = nil) {
            self.init(server: server, token: nil, macLink: macLink)
        }

        // Synthetic transports in the package tests can supply a fixed bearer.
        init(server: URL, token: String?, macLink: MacLinkAddress? = nil) {
            self.server = server
            self.token = token
            self.macLink = macLink
        }

        /// Stable identity of the paired Voice server (origin + path, plus Mac link id if relayed).
        public var serverID: String {
            let base = server.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            guard let macLink else { return base }
            return "\(base)|\(macLink.mac)|\(macLink.relay)"
        }
    }

    let life: LifeSession?
    let server: @Sendable () -> URL?
    let token: @Sendable () -> String?
    /// The Mac link the paired server is reached over (nil: directly), read with it on each request.
    let macLink: @Sendable () -> MacLinkAddress?
    /// Whether this client's pairing is still active; false stops in-flight work before sending or applying answers.
    package let isCurrent: @Sendable () -> Bool
    /// Each request's outcome as it lands, its error or nil, and when (`MacReach`).
    let heard: @Sendable ((any Error)?, Date) -> Void
    let session: URLSession

    package init(
        server: @escaping @Sendable () -> URL?, session: URLSession = MacLinkURLProtocol.makeURLSession(),
        token: @escaping @Sendable () -> String?, macLink: @escaping @Sendable () -> MacLinkAddress? = { nil },
        life: LifeSession? = nil, isCurrent: @escaping @Sendable () -> Bool = { true },
        heard: @escaping @Sendable ((any Error)?, Date) -> Void = { _, _ in }
    ) {
        self.life = life
        self.heard = heard
        self.server = server
        self.session = session
        self.token = token
        self.macLink = macLink
        self.isCurrent = isCurrent
    }

    /// Pins the voice address and Mac link. The Life session supplies credentials and `isCurrent` fences requests.
    public static func pinned(
        _ pairing: PinnedPairing, session: URLSession = MacLinkURLProtocol.makeURLSession(),
        life: LifeSession? = nil, isCurrent: @escaping @Sendable () -> Bool = { true },
        heard: @escaping @Sendable ((any Error)?, Date) -> Void = { _, _ in }
    ) -> ServerClient {
        ServerClient(
            server: { pairing.server }, session: session, token: { pairing.token },
            macLink: { pairing.macLink }, life: life, isCurrent: isCurrent, heard: heard)
    }

    /// No server and no token: every request throws `notPaired`. What runs before the phone is paired holds it.
    public static let unpaired = ServerClient(server: { nil }, token: { nil })

    // MARK: Plumbing

    func lower(_ id: UUID) -> String { id.uuidString.lowercased() }
    static func date(_ instant: CaptureInstant) -> Date {
        Date(timeIntervalSince1970: Double(instant.millis) / 1000)
    }

    func send(_ path: String, method: String, _ body: some Encodable) async throws -> Data {
        var request = try request(path, method: method)
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        return try await send(request, body: try Self.encode(body))
    }

    /// A JSON body as the client sends it, dates as `iso`, keys sorted: the same value always encodes to the same
    /// bytes (`JSONEncoder` otherwise orders keys by hash, per run), so a saved body and a rehearsed one compare.
    public static func encode(_ body: some Encodable) throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        encoder.dateEncodingStrategy = .custom { date, encoder in
            var container = encoder.singleValueContainer()
            try container.encode(date.formatted(.wire))
        }
        return try encoder.encode(body)
    }

    func request(_ path: String, method: String = "GET") throws -> URLRequest {
        guard isCurrent() else { throw CancellationError() }
        guard let server = server(), life != nil || token() != nil else { throw ClientError.notPaired }
        var request = URLRequest(url: server.appending(path: path))
        request.macLink = macLink()
        request.httpMethod = method
        if let token = token() { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        return request
    }

    /// A read retries once when the connection drops: the first request after the app was suspended often finds the
    /// pooled connection already closed (`networkConnectionLost`), and a pass would otherwise lose its first step.
    func send(_ request: URLRequest, body: Data? = nil) async throws -> Data {
        try await reporting { try await answer(request, body: body) }
    }

    /// Runs one request, telling `heard` how it ended.
    func reporting<T>(_ request: () async throws -> T) async throws -> T {
        do {
            let value = try await request()
            heard(nil, .now)
            return value
        } catch {
            heard(error, .now)
            throw error
        }
    }

    private func answer(_ request: URLRequest, body: Data?) async throws -> Data {
        guard isCurrent() else { throw CancellationError() }
        let (data, response) = try await authorized(request) { request in
            try await transfer(request, body: body)
        }
        return try Self.check(data, response)
    }

    func authorized(_ request: URLRequest, transfer: (URLRequest) async throws -> (Data, URLResponse)) async throws -> (
        Data, URLResponse
    ) {
        guard isCurrent() else { throw CancellationError() }
        guard let life else { return try await transfer(request) }
        let endpoint = try await life.pairing()
        guard endpoint.origin.appending(path: "voice").absoluteString == server()?.absoluteString,
            endpoint.macLink == macLink()
        else { throw ClientError.notPaired }
        var bearer = try await life.bearer(of: endpoint)
        for attempt in 0...1 {
            guard isCurrent(), try await life.pairing() == endpoint else { throw CancellationError() }
            var signed = request
            signed.setValue("Bearer \(bearer)", forHTTPHeaderField: "Authorization")
            let result = try await transfer(signed)
            guard isCurrent() else { throw CancellationError() }
            if attempt == 1 || (result.1 as? HTTPURLResponse)?.statusCode != 401 { return result }
            bearer = try await life.refreshed(rejecting: bearer, of: endpoint)
        }
        throw ClientError.notPaired
    }

    private func transfer(_ request: URLRequest, body: Data?) async throws -> (Data, URLResponse) {
        let data: Data
        let response: URLResponse
        if let body {
            (data, response) = try await session.upload(for: request, from: body)
        } else {
            do {
                (data, response) = try await session.data(for: request)
            } catch URLError.networkConnectionLost where request.httpMethod == "GET" {
                guard isCurrent() else { throw CancellationError() }
                (data, response) = try await session.data(for: request)
            }
        }
        guard isCurrent() else { throw CancellationError() }
        return (data, response)
    }

    /// The body of a 2xx; the server's error otherwise.
    static func check(_ data: Data, _ response: URLResponse) throws -> Data {
        guard let http = response as? HTTPURLResponse else { throw ClientError.notHTTP }
        guard (200..<300).contains(http.statusCode) else {
            struct Failure: Decodable {
                var error: String
                var message: String
            }
            let failure = try? JSONDecoder.json().decode(Failure.self, from: data)
            throw ClientError.server(
                status: http.statusCode, code: failure?.error,
                message: failure?.message ?? HTTPURLResponse.localizedString(forStatusCode: http.statusCode))
        }
        return data
    }

    func decode<T: Decodable>(_ type: T.Type, _ data: Data) throws -> T {
        try JSONDecoder.wire.decode(type, from: data)
    }
}

extension Error {
    /// No answer that passes on its own, or work called off: nothing to report or show as a failure.
    public var isOfflineOrCancelled: Bool {
        if self is CancellationError { return true }
        guard let error = self as? URLError else { return false }
        return error.isTransient || error.code == .cancelled
    }
}

extension URLError {
    /// The request got no answer for a reason that passes on its own (no signal, a dropped connection, DNS, a
    /// timeout): trying again later is the whole fix.
    public var isTransient: Bool {
        [
            .notConnectedToInternet, .networkConnectionLost, .timedOut, .cannotFindHost, .cannotConnectToHost,
            .dnsLookupFailed, .internationalRoamingOff, .callIsActive, .dataNotAllowed, .secureConnectionFailed,
        ]
        .contains(code)
    }
}
