import Foundation
import MacLink

/// One call to Life's connector: a POST of JSON-RPC `tools/call` to `<origin>/mcp`, answered as JSON or as an event
/// stream (progress, then the result). Nothing outside this file knows JSON-RPC or SSE. No retry inside, except one
/// after a 401 with a fresh token.
public struct MCPClient: Sendable {
    static let protocolVersion = "2026-07-28"
    /// A read gives up after this many seconds of silence: the Mac is asleep or the tunnel is down.
    static let readTimeoutSeconds: TimeInterval = 10
    /// A call with progress (an answer, an agent change, an edit) gives up after this many seconds with no byte: an idle
    /// timeout, so the stream's steady progress keeps it alive.
    static let actionIdleTimeoutSeconds: TimeInterval = 15

    private let session: LifeSession
    private let http: LifeHTTP
    private let fileHTTP: LifeHTTP
    private let fileCache: URLCache
    /// Where this client's calls record what only it sees (`life.call.failed`): the app's `appEvent` in the app.
    private let events: @Sendable (String, [String: String]) -> Void

    public init(
        session: LifeSession, urlSession: URLSession? = nil,
        events: @escaping @Sendable (String, [String: String]) -> Void = AppEvents.record
    ) {
        self.session = session
        self.events = events
        http = LifeHTTP(session: urlSession ?? MacLinkURLProtocol.makeURLSession())
        let cache = URLCache(memoryCapacity: 64 * 1024 * 1024, diskCapacity: 0, directory: nil)
        fileCache = cache
        fileHTTP = LifeHTTP(session: urlSession ?? MacLinkURLProtocol.makeURLSession(cache: cache))
    }

    /// The tool's answer text (JSON, as the tool wrote it). `onProgress` gets each progress message of the stream. `answerKey`
    /// is the one key of one tap of his, the same on every repeat of it: Life then answers a repeat with the first answer's result.
    /// `origin`: the Life the call was decided for (`PairedLife`); it goes there with that Life's bearer or not at all.
    /// Nil: the Life paired now.
    public func call(
        _ tool: String, _ arguments: some Encodable & Sendable = [String: String](), answerKey: String? = nil,
        at origin: URL? = nil, clientID: String? = nil, onProgress: (@Sendable (Data) -> Void)? = nil
    ) async throws -> String {
        let token = onProgress == nil ? nil : UUID().uuidString
        do {
            return try await attempt(
                Envelope(
                    method: "tools/call", name: tool, arguments: arguments, progressToken: token,
                    answerKey: answerKey),
                timeout: onProgress == nil ? Self.readTimeoutSeconds : Self.actionIdleTimeoutSeconds,
                at: origin, clientID: clientID, onProgress: onProgress)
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

    /// One held `events/poll` of event `name` past `cursor` (nil: from now), answered within `wait` or at once on news:
    /// the poll's result as JSON. Its read gives up after `wait` + 15 s, never the 10 s of a read: a quiet poll is not a
    /// sleeping Mac. Its outcome is its caller's to note, never `life.call.failed` (a sleeping Mac fails one every 5 s).
    public func poll(_ name: String, cursor: String?, wait: Duration) async throws -> String {
        let milliseconds = Int(wait / .milliseconds(1))
        return try await attempt(
            Envelope(
                method: "events/poll", name: name, arguments: [String: String](), cursor: cursor, wait: milliseconds),
            timeout: Double(milliseconds) / 1000 + Self.pollMarginSeconds, at: nil, clientID: nil, onProgress: nil)
    }

    /// How long past its `wait` a held poll may take before the Mac counts as out of reach.
    static let pollMarginSeconds: TimeInterval = 15

    /// One JSON-RPC request (`tools/call` or `events/poll`) to `/mcp`, with the pairing's bearer, again once with a
    /// fresh one after a 401: the one request path of every connector call.
    private func attempt(
        _ envelope: Envelope<some Encodable>, timeout: TimeInterval, at origin: URL?, clientID: String?,
        onProgress: (@Sendable (Data) -> Void)?
    ) async throws -> String {
        let body = try JSONEncoder().encode(envelope)
        // One pairing for the whole call, its retry included: its URL, clientID and bearer, never a later pairing's.
        let pairing = try await session.pairing(at: origin, clientID: clientID)
        let url = pairing.origin.appending(path: "mcp")
        var bearer = try await session.bearer(of: pairing)
        for attempt in 0...1 {
            var request = URLRequest(url: url)
            request.macLink = pairing.macLink
            request.httpMethod = "POST"
            request.httpBody = body
            request.timeoutInterval = timeout
            for (name, value) in [
                ("authorization", "Bearer \(bearer)"), ("content-type", "application/json"),
                ("accept", "application/json, text/event-stream"), ("mcp-protocol-version", Self.protocolVersion),
                ("mcp-method", envelope.method),
            ] { request.setValue(value, forHTTPHeaderField: name) }
            // MCP mirrors `params.name` in `mcp-name` for a tool call only; an event's name is no header.
            if envelope.method == "tools/call" { request.setValue(envelope.name, forHTTPHeaderField: "mcp-name") }
            do {
                return try await send(
                    request, progressToken: envelope.progressToken, isToolCall: envelope.method == "tools/call",
                    onProgress: onProgress)
            } catch is Unauthorized {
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
        try await files(
            method: "GET", path: "files/\(card)/\(index)", body: nil, type: nil, at: origin, clientID: clientID)
    }

    /// A chat file's bytes in one form (`GET /chat-files/<token>?form=`), at 60 s: a first `playable` may transcode
    /// for longer than a read's 10 s, and a slow file is not a sleeping Mac.
    func readChatFile(_ token: String, form: ChatFileForm) async throws -> Data {
        try await files(
            method: "GET", path: "chat-files/\(token)", query: [URLQueryItem(name: "form", value: form.rawValue)],
            body: nil, type: nil, timeout: 60)
    }

    public func clearChatFileCache() { fileCache.removeAllCachedResponses() }

    /// One `POST /web-address/proof` (`WebAddressProof`): this install's proof, or nil to ask what to prove.
    func webAddressProof(_ proof: WebAddressProof.Proof?, at origin: URL? = nil, clientID: String? = nil)
        async throws -> WebAddressProof.Answer
    {
        // An empty body, never nil: the Mac may first ask the relay and Let's Encrypt, past a read's 10 seconds.
        let body = try proof.map { try JSONEncoder().encode($0) } ?? Data()
        let data = try await files(
            method: "POST", path: "web-address/proof", body: body, type: "application/json", at: origin,
            clientID: clientID)
        return WebAddressProof.Answer(data)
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
            let transport = path.hasPrefix("chat-files/") ? fileHTTP : http
            let (data, answer) = try await transport.data(for: request)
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

    private func send(
        _ request: URLRequest, progressToken: String?, isToolCall: Bool, onProgress: (@Sendable (Data) -> Void)?
    ) async throws -> String {
        // A call with no progress to give is one JSON body: read whole (`AsyncBytes` is slow byte by byte, and the inbox is large).
        guard let onProgress else {
            let (data, answer) = try await http.data(for: request)
            try Self.check(answer)
            guard let result = try Self.message(data, progressToken: nil, isToolCall: isToolCall, onProgress: nil)
            else {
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
                        Data(event.utf8), progressToken: progressToken, isToolCall: isToolCall, onProgress: onProgress)
                {
                    return result
                }
            }
        } catch let error as MCPError { throw error } catch let error as URLError where error.code == .timedOut {
            throw MCPError.timedOut
        } catch { throw MCPError.streamDropped }
        guard !isStream else { throw MCPError.streamDropped }
        guard
            let result = try Self.message(
                whole, progressToken: progressToken, isToolCall: isToolCall, onProgress: onProgress)
        else {
            throw MCPError.failed("Life's answer holds no result.")
        }
        return result
    }

    /// One JSON-RPC message: a progress of ours goes to `onProgress`; the result gives the tool's text, or (not a tool
    /// call: a poll) the whole result as JSON. Nil: neither.
    private static func message(
        _ data: Data, progressToken: String?, isToolCall: Bool, onProgress: (@Sendable (Data) -> Void)?
    ) throws -> String? {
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
        guard message.id == 1, let result = message.result else { return nil }
        guard isToolCall else {
            let whole = try JSONSerialization.jsonObject(with: data) as? [String: Any]
            guard let raw = whole?["result"] else { return nil }
            return String(decoding: try JSONSerialization.data(withJSONObject: raw), as: UTF8.self)
        }
        guard let text = result.content?.first?.text else { return nil }
        if result.isError == true { throw MCPError.refused(text) }
        return text
    }

    /// A JSON-RPC request: `tools/call` of tool `name` with its arguments, or `events/poll` of event `name` past `cursor`.
    private struct Envelope<Arguments: Encodable>: Encodable {
        let method: String
        let name: String
        let arguments: Arguments
        var progressToken: String? = nil
        var answerKey: String? = nil
        var cursor: String? = nil
        var wait: Int? = nil

        func encode(to encoder: any Encoder) throws {
            var root = encoder.container(keyedBy: Key.self)
            try root.encode("2.0", forKey: .jsonrpc)
            try root.encode(1, forKey: .id)
            try root.encode(method, forKey: .method)
            var params = root.nestedContainer(keyedBy: Key.self, forKey: .params)
            try params.encode(name, forKey: .name)
            try params.encode(arguments, forKey: .arguments)
            try params.encodeIfPresent(cursor, forKey: .cursor)
            try params.encodeIfPresent(wait, forKey: .wait)
            var meta = params.nestedContainer(keyedBy: Key.self, forKey: .meta)
            try meta.encode([String: String](), forKey: .capabilities)
            try meta.encode(["name": "Life for iPhone", "version": "1"], forKey: .clientInfo)
            try meta.encode(MCPClient.protocolVersion, forKey: .protocolVersion)
            try meta.encodeIfPresent(progressToken, forKey: .progressToken)
            try meta.encodeIfPresent(answerKey, forKey: .answerKey)
        }

        enum Key: String, CodingKey {
            case jsonrpc, id, method, params, name, arguments, cursor, wait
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
            /// A tool call's; a poll's result has none.
            let content: [Content]?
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
