import Foundation
import MacLink

/// One call to Life's connector: a POST of JSON-RPC `tools/call` to `<origin>/mcp`, answered as JSON or as an event
/// stream (progress, then the result). Nothing outside this file knows JSON-RPC or SSE. No retry inside, except one
/// after a 401 with a fresh token.
public struct MCPClient: Sendable {
    static let protocolVersion = "2026-07-28"
    /// A read gives up after this many seconds of silence: the Mac is asleep or the tunnel is down.
    public static let readTimeoutSeconds: TimeInterval = 10
    /// A call with progress (an answer, an agent change, an edit) gives up after this many seconds with no byte: an idle
    /// timeout, so the stream's steady progress keeps it alive.
    static let actionIdleTimeoutSeconds: TimeInterval = 15

    private let session: LifeSession
    private let http: LifeHTTP
    /// Where this client's calls record what only it sees (`life.call.failed`): the app's `appEvent` in the app.
    private let events: @Sendable (String, [String: String]) -> Void

    public init(
        session: LifeSession, urlSession: URLSession? = nil,
        events: @escaping @Sendable (String, [String: String]) -> Void = AppEvents.record
    ) {
        self.session = session
        self.events = events
        http = LifeHTTP(session: urlSession ?? MacLinkURLProtocol.makeURLSession())
    }

    /// The tool's answer text (JSON, as the tool wrote it). `onProgress` gets each progress message of the stream. `answerKey`
    /// is the one key of one tap of his, the same on every repeat of it: Life then answers a repeat with the first answer's result.
    /// `origin`: the Life the call was decided for (`PairedLife`); it goes there with that Life's bearer or not at all.
    /// Nil: the Life paired now. `timeout`: a read's, for one that may rightly stay quiet longer (a held poll).
    public func call(
        _ tool: String, _ arguments: some Encodable & Sendable = [String: String](), answerKey: String? = nil,
        at origin: URL? = nil, clientID: String? = nil, timeout: TimeInterval = readTimeoutSeconds,
        onProgress: (@Sendable (Data) -> Void)? = nil
    ) async throws -> String {
        do {
            return try await attempt(
                tool, arguments, answerKey: answerKey, at: origin, clientID: clientID, timeout: timeout,
                onProgress: onProgress)
        } catch {
            // A call with no progress streamed is recorded here, whatever the tool (`life.call.failed`); one that acts
            // streams its steps, so its failure is its `life.action`'s, and recording both would count one twice.
            let failure = MCPError.of(error)
            if onProgress == nil, failure != .cancelled {
                events("life.call.failed", ["tool": tool, "reason": failure.kind])
            }
            throw error
        }
    }

    private func attempt(
        _ tool: String, _ arguments: some Encodable & Sendable, answerKey: String?, at origin: URL?,
        clientID: String?, timeout: TimeInterval, onProgress: (@Sendable (Data) -> Void)?
    ) async throws -> String {
        let token = onProgress == nil ? nil : UUID().uuidString
        let body = try JSONEncoder().encode(
            Envelope(tool: tool, arguments: arguments, progressToken: token, answerKey: answerKey))
        // One pairing for the whole call, its retry included: its URL, clientID and bearer, never a later pairing's.
        let pairing = try await session.pairing(at: origin, clientID: clientID)
        let url = pairing.origin.appending(path: "mcp")
        var bearer = try await session.bearer(of: pairing)
        for attempt in 0...1 {
            var request = URLRequest(url: url)
            request.macLink = pairing.macLink
            request.httpMethod = "POST"
            request.httpBody = body
            request.timeoutInterval = onProgress == nil ? timeout : Self.actionIdleTimeoutSeconds
            for (name, value) in [
                ("authorization", "Bearer \(bearer)"), ("content-type", "application/json"),
                ("accept", "application/json, text/event-stream"), ("mcp-protocol-version", Self.protocolVersion),
                ("mcp-method", "tools/call"), ("mcp-name", tool),
            ] { request.setValue(value, forHTTPHeaderField: name) }
            do { return try await send(request, progressToken: token, onProgress: onProgress) } catch is Unauthorized {
                guard attempt == 0 else { throw MCPError.notPaired }
                bearer = try await session.refreshed(rejecting: bearer, of: pairing)
            }
        }
        throw MCPError.notPaired
    }

    private struct Unauthorized: Error {}

    /// Keeps a photo's or file's bytes on Life's Mac (`POST /files`, the raw bytes), bound to `(origin, clientID)` when
    /// provided: Life's id for them.
    func uploadFile(_ data: Data, type: String, at origin: URL? = nil, clientID: String? = nil) async throws -> String {
        // A photo takes longer than a read to go over a slow link.
        let data = try await files(
            method: "POST", path: "files", body: data, type: type, timeout: 60, at: origin, clientID: clientID)
        struct Kept: Decodable { let id: String }
        guard let kept = try? JSONDecoder().decode(Kept.self, from: data) else {
            throw MCPError.failed("Life's answer holds no file.")
        }
        return kept.id
    }

    /// A file's bytes (`GET /files/<id>`), bound to `(origin, clientID)` when provided, while an entry of his thread
    /// shows it.
    func readFile(_ id: String, at origin: URL? = nil, clientID: String? = nil) async throws -> Data {
        try await files(method: "GET", path: "files/\(id)", body: nil, type: nil, at: origin, clientID: clientID)
    }

    /// The bytes of the `index`th file of card `card`'s draft (`GET /files/<card>/<index>`), while the card is his.
    func readCardFile(_ card: String, index: Int, at origin: URL? = nil, clientID: String? = nil) async throws -> Data {
        try await files(method: "GET", path: "files/\(card)/\(index)", body: nil, type: nil, at: origin, clientID: clientID)
    }

    /// A chat file's bytes in one form (`GET /chat-files/<token>?form=`), at 60 s: a first `playable` may transcode
    /// for longer than a read's 10 s, and a slow file is not a sleeping Mac.
    func readChatFile(_ token: String, form: ChatFileForm) async throws -> Data {
        try await files(
            method: "GET", path: "chat-files/\(token)", query: [URLQueryItem(name: "form", value: form.rawValue)],
            body: nil, type: nil, timeout: 60)
    }

    /// One exchange with Life's file door, with the pairing's bearer, again once with a fresh one after a 401.
    private func files(
        method: String, path: String, query: [URLQueryItem] = [], body: Data?, type: String?,
        timeout: TimeInterval = readTimeoutSeconds, at origin: URL? = nil, clientID: String? = nil
    ) async throws -> Data {
        let pairing = try await session.pairing(at: origin, clientID: clientID)
        var bearer = try await session.bearer(of: pairing)
        for attempt in 0...1 {
            // Query items, never a `?` in the path (`appending(path:)` percent-encodes it); none, no bare `?` either.
            let url = pairing.origin.appending(path: path)
            var request = URLRequest(url: query.isEmpty ? url : url.appending(queryItems: query))
            request.macLink = pairing.macLink
            request.httpMethod = method
            request.httpBody = body
            request.timeoutInterval = timeout
            request.setValue("Bearer \(bearer)", forHTTPHeaderField: "authorization")
            if let type { request.setValue(type, forHTTPHeaderField: "content-type") }
            let (data, answer) = try await http.data(for: request)
            switch answer.statusCode {
            case 401:
                guard attempt == 0 else { throw MCPError.notPaired }
                bearer = try await session.refreshed(rejecting: bearer, of: pairing)
                continue
            case 413: throw MCPError.failed("Too large: Life takes files up to 25 MB.")
            case 404: throw MCPError.failed("Life no longer has this file.")
            case 410: throw MCPError.gone
            case 200..<300: return data
            default: throw MCPError.failed("Life answered \(answer.statusCode).")
            }
        }
        throw MCPError.notPaired
    }

    private static func check(_ answer: HTTPURLResponse) throws {
        guard answer.statusCode != 401 else { throw Unauthorized() }
        guard (200..<300).contains(answer.statusCode) else {
            throw MCPError.failed("Life answered \(answer.statusCode).")
        }
    }

    private func send(_ request: URLRequest, progressToken: String?, onProgress: (@Sendable (Data) -> Void)?)
        async throws -> String
    {
        // A call with no progress to give is one JSON body: read whole (`AsyncBytes` is slow byte by byte, and the inbox is large).
        guard let onProgress else {
            let (data, answer) = try await http.data(for: request)
            try Self.check(answer)
            guard let result = try Self.message(data, progressToken: nil, onProgress: nil) else {
                throw MCPError.failed("Life's answer holds no result.")
            }
            return result
        }
        let (bytes, response): (URLSession.AsyncBytes, URLResponse)
        do { (bytes, response) = try await http.session.bytes(for: request) } catch let error as URLError
            where error.code == .timedOut
        {
            throw MCPError.timedOut
        } catch { throw MCPError.of(error) }
        guard let http = response as? HTTPURLResponse else { throw MCPError.failed("Not an HTTP answer.") }
        try Self.check(http)
        let isStream = http.value(forHTTPHeaderField: "content-type")?.contains("text/event-stream") == true
        var parser = SSEParser()
        var whole = Data()
        do {
            for try await byte in bytes {
                guard isStream else {
                    whole.append(byte)
                    continue
                }
                if let event = parser.feed(byte),
                    let result = try Self.message(
                        Data(event.utf8), progressToken: progressToken, onProgress: onProgress)
                {
                    return result
                }
            }
        } catch let error as MCPError { throw error } catch let error as URLError where error.code == .timedOut {
            throw MCPError.timedOut
        } catch { throw MCPError.streamDropped }
        guard !isStream else { throw MCPError.streamDropped }
        guard let result = try Self.message(whole, progressToken: progressToken, onProgress: onProgress) else {
            throw MCPError.failed("Life's answer holds no result.")
        }
        return result
    }

    /// One JSON-RPC message: a progress of ours goes to `onProgress`; the result gives the tool's text. Nil: neither.
    private static func message(_ data: Data, progressToken: String?, onProgress: (@Sendable (Data) -> Void)?) throws
        -> String?
    {
        guard let message = try? JSONDecoder().decode(Message.self, from: data) else {
            throw MCPError.failed("Life's answer is not JSON-RPC.")
        }
        if message.method == "notifications/progress" {
            if let text = message.params?.message, message.params?.progressToken == progressToken {
                onProgress?(Data(text.utf8))
            }
            return nil
        }
        if let error = message.error { throw MCPError.failed(error.message) }
        guard message.id == 1, let result = message.result, let text = result.content.first?.text else { return nil }
        if result.isError == true { throw MCPError.refused(text) }
        return text
    }

    private struct Envelope<Arguments: Encodable>: Encodable {
        let tool: String
        let arguments: Arguments
        let progressToken: String?
        let answerKey: String?

        func encode(to encoder: any Encoder) throws {
            var root = encoder.container(keyedBy: Key.self)
            try root.encode("2.0", forKey: .jsonrpc)
            try root.encode(1, forKey: .id)
            try root.encode("tools/call", forKey: .method)
            var params = root.nestedContainer(keyedBy: Key.self, forKey: .params)
            try params.encode(tool, forKey: .name)
            try params.encode(arguments, forKey: .arguments)
            var meta = params.nestedContainer(keyedBy: Key.self, forKey: .meta)
            try meta.encode([String: String](), forKey: .capabilities)
            try meta.encode(["name": "Life for iPhone", "version": "1"], forKey: .clientInfo)
            try meta.encode(MCPClient.protocolVersion, forKey: .protocolVersion)
            try meta.encodeIfPresent(progressToken, forKey: .progressToken)
            try meta.encodeIfPresent(answerKey, forKey: .answerKey)
        }

        enum Key: String, CodingKey {
            case jsonrpc, id, method, params, name, arguments
            case meta = "_meta"
            case capabilities = "io.modelcontextprotocol/clientCapabilities"
            case clientInfo = "io.modelcontextprotocol/clientInfo"
            case protocolVersion = "io.modelcontextprotocol/protocolVersion"
            case progressToken
            case answerKey = "life/answerKey"
        }
    }

    private struct Message: Decodable {
        struct Params: Decodable {
            let progressToken: String?
            let message: String?
        }
        struct Result: Decodable {
            struct Content: Decodable { let text: String? }
            let content: [Content]
            let isError: Bool?
        }
        struct Failure: Decodable { let message: String }
        let id: Int?
        let method: String?
        let params: Params?
        let result: Result?
        let error: Failure?
    }
}

/// The form a chat file is served in (`/chat-files`' `form`).
public enum ChatFileForm: String, Sendable {
    case thumb, full, playable, lottie
}
