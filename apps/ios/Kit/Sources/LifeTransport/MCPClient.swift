import Wire
import LifeWire
import Foundation
import MacLink
import Synchronization

/// One call to Life's connector: a POST of JSON-RPC `tools/call` to `<origin>/mcp`, answered as JSON or as an event
/// stream (progress, then the result). Nothing outside this file knows JSON-RPC or SSE. Retries at most once after a
/// 401 with a fresh token, and at most once on a dropped connection for explicitly allowlisted idempotent reads.
public struct MCPClient: Sendable {
    private struct Unauthorized: Error {}

    /// Pure, zero-inference phone connector read tools safe to retry once if a stale connection drops before an answer.
    /// Fails closed on all unknown tools and explicitly excludes `read_hey_life_request_end` (starts LLM inference).
    static let idempotentReadTools: Set<String> = [
        "fetch",
        "read_agent_work",
        "read_chat_list",
        "read_connected_lives",
        "read_design_catalog",
        "read_hey_life_readiness",
        "read_instructions",
        "read_integrations",
        "read_life_calendar_appointment",
        "read_life_conversation",
        "read_matter",
        "read_message_versions",
        "read_messaging_chat_page",
        "read_model_spending",
        "read_next_calendar_event",
        "read_pending_owner_requests",
        "read_people_and_organization_pictures",
        "read_people_and_organizations",
        "read_registered_agents",
        "read_screen_words_today",
        "read_settings",
        "read_system_resource_samples",
        "read_voice_note_transcript",
        "search_chat_messages",
        "search_phone",
    ]

    /// The card options this app carries out itself (the computer's `APP_ACTS`): one it leaves out is never on a card here.
    static let carriesOut = [
        "open_encryption", "runsAdmin", "showsComputer", "signsIn", "unlocksHost", "verifiesOwner",
    ]

    /// A JSON-RPC request: `tools/call` of tool `name` with its arguments, or `events/poll` of event `name` past `cursor`.
    private struct Envelope<Arguments: Encodable>: Encodable {
        let method: String
        let name: String
        let arguments: Arguments
        var progressToken: String? = nil
        var answerKey: String? = nil
        var isFromChat = false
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
            try meta.encode(MCPClient.carriesOut, forKey: .carriesOut)
            if isFromChat { try meta.encode(true, forKey: .fromChat) }
        }

        enum Key: String, CodingKey {
            case jsonrpc, id, method, params, name, arguments, cursor, wait
            case meta = "_meta"
            case capabilities = "io.modelcontextprotocol/clientCapabilities"
            case clientInfo = "io.modelcontextprotocol/clientInfo"
            case protocolVersion = "io.modelcontextprotocol/protocolVersion"
            case progressToken
            case answerKey = "life/answerKey"
            case carriesOut = "life/carriesOut"
            case fromChat = "life/fromChat"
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
            /// The refusal's kind (`_meta` `life/refusal`): read, never its words' prefix.
            struct Meta: Decodable {
                let refusal: String?
                enum CodingKeys: String, CodingKey { case refusal = "life/refusal" }
            }
            let content: [Content]?
            let isError: Bool?
            let meta: Meta?
            enum CodingKeys: String, CodingKey {
                case content, isError
                case meta = "_meta"
            }
        }
        struct Failure: Decodable { let message: String }
        let id: Int?
        let method: String?
        let params: Params?
        let result: Result?
        let error: Failure?
    }

    static let protocolVersion = "2026-07-28"
    /// A read gives up after this many seconds of silence: the Mac is asleep or the tunnel is down.
    static let readTimeoutSeconds: TimeInterval = 10
    /// A call with progress (an answer, an agent change, an edit) gives up after this many seconds with no byte: an idle
    /// timeout, so the stream's steady progress keeps it alive.
    static let actionIdleTimeoutSeconds: TimeInterval = 15
    /// Asking a card with files gives up after this many seconds: the Mac reads every file whole before it answers.
    static let askWithFilesTimeoutSeconds: TimeInterval = 300
    /// Shown when a secret (password, code, or session cookie) would leave without the end-to-end encrypted Mac link.
    public static let macLinkRequiredReason =
        "Passwords leave this phone only over Life’s encrypted link. Pair it again by scanning the code on your computer."

    public typealias ActivityRegistration =
        @Sendable (String, Bool, Int64?, Int64) throws -> (generation: Int64, key: Data?)
    let activityRegistration: ActivityRegistration
    var enrollment = ActivityEnrollment.device
    let session: LifeSession
    let http: LifeHTTP
    internal var readBody: @Sendable (URLRequest, Bool) async throws -> (Data, HTTPURLResponse)
    private let fileHTTP: LifeHTTP
    let fileCache: URLCache
    /// Each chat file read under way, by token and form: a second ask (a row and the page's read ahead) waits for it.
    let chatFileReads = ChatFileReads()
    /// Where this client's calls record what only it sees (`life.call.failed`): the app's `appEvent` in the app.
    let events: @Sendable (String, [String: String]) -> Void

    public init(
        session: LifeSession, urlSession: URLSession? = nil,
        activityRegistration: @escaping ActivityRegistration = { _, _, _, _ in throw MCPError.notPaired },
        events: @escaping @Sendable (String, [String: String]) -> Void = AppEvents.record
    ) {
        self.session = session
        self.activityRegistration = activityRegistration
        self.events = events
        http = LifeHTTP(session: urlSession ?? MacLinkURLProtocol.makeURLSession())
        readBody = { [http] in try await http.data(for: $0, reportConnectionLost: $1) }
        let cache = URLCache(memoryCapacity: 64 * 1024 * 1024, diskCapacity: 0, directory: nil)
        fileCache = cache
        fileHTTP = LifeHTTP(session: urlSession ?? MacLinkURLProtocol.makeURLSession())
    }

    /// The tool's answer text (JSON, as the tool wrote it). `onProgress` gets each progress message of the stream. `answerKey`
    /// is the one key of one tap of his, the same on every repeat of it: Life then answers a repeat with the first answer's result.
    /// `isFromChat`: his Send on a chat page's own draft (`AnswerRequest`).
    /// `target`: the Life the call targets (`PairingTarget`); it goes there with that Life's bearer or not at all.
    /// Nil: the Life paired now. `timeout`: optional override (e.g. `NotificationService`'s 20 s budget).
    public func call(
        _ tool: String, _ arguments: some Encodable & Sendable = [:] as [String: String], answerKey: String? = nil,
        isFromChat: Bool = false, for target: PairingTarget? = nil, timeout: TimeInterval? = nil,
        requiresMacLink: Bool = false,
        onProgress: (@Sendable (Data) -> Void)? = nil
    ) async throws -> String {
        let token = onProgress == nil ? nil : UUID().uuidString
        do {
            return try await attempt(
                Envelope(
                    method: "tools/call", name: tool, arguments: arguments, progressToken: token,
                    answerKey: answerKey, isFromChat: isFromChat),
                timeout: timeout ?? (onProgress == nil ? Self.readTimeoutSeconds : Self.actionIdleTimeoutSeconds),
                for: target, requiresMacLink: requiresMacLink, onProgress: onProgress)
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
            timeout: Double(milliseconds) / 1000 + Self.pollMarginSeconds, for: nil, onProgress: nil)
    }

    /// How long past its `wait` a held poll may take before the Mac counts as out of reach.
    static let pollMarginSeconds: TimeInterval = 15

    /// One JSON-RPC request (`tools/call` or `events/poll`) to `/mcp`, with the pairing's bearer, again once with a
    /// fresh one after a 401: the one request path of every connector call.
    private func attempt(
        _ envelope: Envelope<some Encodable>, timeout: TimeInterval, for target: PairingTarget?,
        requiresMacLink: Bool = false, onProgress: (@Sendable (Data) -> Void)?
    ) async throws -> String {
        let body = try JSONEncoder().encode(envelope)
        // One pairing for the whole call, its retry included: its URL, clientID and bearer, never a later pairing's.
        let pairing = try await session.pairing(for: target)
        if requiresMacLink, pairing.macLink == nil {
            throw MCPError.failed(Self.macLinkRequiredReason)
        }
        let url = pairing.origin.appending(path: "mcp")
        let canRetryDrop =
            onProgress == nil && envelope.answerKey == nil
            && (envelope.method == "events/poll"
                || (envelope.method == "tools/call" && Self.idempotentReadTools.contains(envelope.name)))
        let deadline = ContinuousClock.now.advanced(by: .seconds(timeout))
        var bearer = try await session.bearer(of: pairing)
        var retriedDrop = false
        var refreshedBearer = false
        while true {
            let attemptTimeout: TimeInterval
            if (retriedDrop || refreshedBearer) && envelope.method != "events/poll" {
                let remaining = Self.remainingSeconds(until: deadline)
                guard remaining > 0 else { throw MCPError.unreachable }
                attemptTimeout = remaining
            } else {
                attemptTimeout = timeout
            }
            var request = URLRequest(url: url)
            request.macLink = pairing.macLink
            request.httpMethod = "POST"
            request.httpBody = body
            request.timeoutInterval = attemptTimeout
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
                    reportConnectionLost: envelope.answerKey != nil || canRetryDrop && !retriedDrop,
                    onProgress: onProgress)
            } catch is LifeHTTP.ConnectionLost {
                // His tap may have left on the connection it lost: it never reads as one that could not be made.
                guard canRetryDrop else { throw MCPError.streamDropped }
                retriedDrop = true
            } catch is Unauthorized {
                guard !refreshedBearer else { throw MCPError.unknownPhone }
                refreshedBearer = true
                bearer = try await session.refreshed(rejecting: bearer, of: pairing)
            }
        }
    }

    /// Remaining wall-clock seconds until `deadline` (clamped at 0) so internal drop/refresh retries share one budget.
    private static func remainingSeconds(until deadline: ContinuousClock.Instant) -> TimeInterval {
        let d = ContinuousClock.now.duration(to: deadline).components
        let seconds = TimeInterval(d.seconds) + TimeInterval(d.attoseconds) / 1e18
        return max(0, seconds)
    }

    /// How long a file's upload or download may move nothing: it may last as long as its bytes keep going.
    static let fileIdleSeconds: TimeInterval = 60

    /// A refusal's own words, from its answer.
    static func refusal(_ data: Data) -> String { String(decoding: data.prefix(400), as: UTF8.self) }

    /// One exchange with Life's file door, its body and answer in memory.
    func files(
        method: String, path: String, query: [URLQueryItem] = [], body: Data?, type: String?,
        timeout: TimeInterval = readTimeoutSeconds, for target: PairingTarget? = nil
    ) async throws -> Data {
        // A chat file already read comes from memory, kept here: URLSession never answers the Mac link's
        // requests from its cache (a custom URLProtocol), whichever way the pairing goes.
        let isChatFile = method == "GET" && path.hasPrefix("chat-files/")
        let transport = path.hasPrefix("chat-files/") ? fileHTTP : http
        return try await files(
            method: method, path: path, query: query, type: type, timeout: timeout,
            of: try await session.pairing(for: target),
            words: Self.refusal,
            exchange: { [fileCache, chatFileReads] request, reportConnectionLost in
                var request = request
                request.httpBody = body
                let fileEpoch = isChatFile ? chatFileReads.state.withLock { $0.epoch } : 0
                if isChatFile, let kept = fileCache.cachedResponse(for: request),
                    let answer = kept.response as? HTTPURLResponse
                {
                    return (kept.data, answer)
                }
                let (data, answer) = try await transport.data(
                    for: request, reportConnectionLost: reportConnectionLost)
                if isChatFile, (200..<300).contains(answer.statusCode), !Task.isCancelled {
                    chatFileReads.state.withLock { state in
                        guard state.epoch == fileEpoch else { return }
                        fileCache.storeCachedResponse(
                            CachedURLResponse(response: answer, data: data, storagePolicy: .allowedInMemoryOnly),
                            for: request)
                    }
                }
                return (data, answer)
            })
    }

    /// One exchange with Life's file door, with `pairing`'s bearer, again once with a fresh one after a 401. `words`
    /// reads a refusal's from its answer.
    func files<Answer>(
        method: String, path: String, query: [URLQueryItem] = [], type: String?, timeout: TimeInterval,
        of pairing: LifeEndpoint, words: (Answer) -> String,
        exchange: (URLRequest) async throws -> (Answer, HTTPURLResponse)
    ) async throws -> Answer {
        try await files(
            method: method, path: path, query: query, type: type, timeout: timeout, of: pairing, words: words,
            exchange: { request, _ in try await exchange(request) })
    }

    /// One exchange with Life's file door, sharing a single drop-retry budget (GET only) with the 401 refresh.
    func files<Answer>(
        method: String, path: String, query: [URLQueryItem] = [], type: String?, timeout: TimeInterval,
        of pairing: LifeEndpoint, words: (Answer) -> String,
        exchange: (URLRequest, Bool) async throws -> (Answer, HTTPURLResponse)
    ) async throws -> Answer {
        if ["recovery-key", "storage/encryption"].contains(path), pairing.macLink == nil {
            throw MCPError.failed(Self.macLinkRequiredReason)
        }
        let canRetryDrop = method == "GET"
        var bearer = try await session.bearer(of: pairing)
        var retriedDrop = false
        var refreshedBearer = false
        while true {
            // Query items, never a `?` in the path (`appending(path:)` percent-encodes it); none, no bare `?` either.
            let url = pairing.origin.appending(path: path)
            var request = URLRequest(url: query.isEmpty ? url : url.appending(queryItems: query))
            request.macLink = pairing.macLink
            request.httpMethod = method
            request.timeoutInterval = timeout
            request.setValue("Bearer \(bearer)", forHTTPHeaderField: "authorization")
            if let type { request.setValue(type, forHTTPHeaderField: "content-type") }
            let (data, answer): (Answer, HTTPURLResponse)
            do {
                (data, answer) = try await exchange(request, canRetryDrop && !retriedDrop)
            } catch is LifeHTTP.ConnectionLost where canRetryDrop && !retriedDrop {
                retriedDrop = true
                continue
            }
            switch answer.statusCode {
            case 401:
                guard !refreshedBearer else { throw MCPError.unknownPhone }
                refreshedBearer = true
                bearer = try await session.refreshed(rejecting: bearer, of: pairing)
            // Life's own words. A gateway's page is no refusal: the message may have arrived.
            case let status
            where path.hasPrefix("plugin-chat")
                && ((400..<500).contains(status) || status == 503)
                && answer.value(forHTTPHeaderField: "content-type")?.lowercased().hasPrefix("text/plain") == true:
                throw MCPError.refused(words(data))
            case 413 where path == "vault/items/replace":
                throw VaultSyncPayloadTooLarge()
            // His sign-in, admin and vault refusals are Life's own words (`sign-in-routes.ts`, `admin-routes.ts`,
            // `vault-routes.ts`, `backup-routes.ts`, `computer-sign-in-routes.ts`, `google-accounts-routes.ts`,
            // `new-phone-routes.ts`): never secrets.
            case let status
            where
                (path.hasPrefix("sign-in") || path.hasPrefix("admin/") || path.hasPrefix("vault/")
                || path == "code-saves" || path.hasPrefix("backup") || path.hasPrefix("computer-sign-in")
                || path.hasPrefix("google-accounts") || path == "phone/new-phone-code")
                && [400, 403, 409, 413].contains(status):
                throw MCPError.failed(words(data))
            // A Life too old to know this report: anything else that fails is worth the same report again.
            case 400 where path == "reporting/phone": throw MCPError.refused(words(data))
            case 409 where path == "live-activity-token" && method == "PUT":
                guard let body = data as? Data else { throw MCPError.unreachable }
                throw try JSONDecoder().decode(StaleActivityKey.self, from: body)
            // The Mac's disk is full, or his chat can't take the file, in Life's own words.
            case 422 where path == "files", 507 where path == "files": throw MCPError.failed(words(data))
            // Only Life 0.17 and older cap a file (25 MiB).
            case 413 where path == "files":
                throw MCPError.failed("Update Life on your computer to send files over 25 MB.")
            // Nothing came for a minute (the phone slept): as a dropped connection.
            case 408 where path == "files": throw MCPError.streamDropped
            case 404 where path.hasPrefix("files") || path.hasPrefix("chat-files/"):
                throw MCPError.failed("Life no longer has this file.")
            case 410: throw MCPError.gone
            case 502, 503, 504, 530: throw MCPError.unreachable
            case 200..<300: return data
            default: throw MCPError.failed("Life answered \(answer.statusCode).")
            }
        }
    }

    /// What a proxy or a tunnel answers for a computer that gave it no answer.
    private static func isGateways(_ answer: HTTPURLResponse) -> Bool {
        [502, 503, 504, 530].contains(answer.statusCode)
    }

    static func check(_ answer: HTTPURLResponse) throws {
        guard answer.statusCode != 401 else { throw Unauthorized() }
        if isGateways(answer) { throw MCPError.unreachable }
        guard (200..<300).contains(answer.statusCode) else {
            throw MCPError.failed("Life answered \(answer.statusCode).")
        }
    }

    private func send(
        _ request: URLRequest, progressToken: String?, isToolCall: Bool, reportConnectionLost: Bool,
        onProgress: (@Sendable (Data) -> Void)?
    ) async throws -> String {
        // A call with no progress to give is one JSON body: read whole (`AsyncBytes` is slow byte by byte, and some reads are large).
        guard let onProgress else {
            let (data, answer) = try await readBody(request, reportConnectionLost)
            try Self.check(answer)
            guard let result = try Self.message(data, progressToken: nil, isToolCall: isToolCall, onProgress: nil)
            else {
                throw MCPError.failed("Life’s answer holds no result.")
            }
            return result
        }
        let (bytes, response): (URLSession.AsyncBytes, URLResponse)
        do { (bytes, response) = try await http.session.bytes(for: request) } catch let error as URLError
            where error.code == .timedOut
        {
            throw MCPError.timedOut
        } catch let error as URLError where reportConnectionLost && error.code == .networkConnectionLost {
            throw LifeHTTP.ConnectionLost()
        } catch { throw MCPError.of(error) }
        guard let http = response as? HTTPURLResponse else { throw MCPError.failed("Not an HTTP answer.") }
        // A proxy may answer so after it passed the call on.
        if reportConnectionLost, Self.isGateways(http) { throw LifeHTTP.ConnectionLost() }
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
            throw MCPError.failed("Life’s answer holds no result.")
        }
        return result
    }

    /// One JSON-RPC message: a progress of ours goes to `onProgress`; the result gives the tool's text, or (not a tool
    /// call: a poll) the whole result as JSON. Nil: neither.
    private static func message(
        _ data: Data, progressToken: String?, isToolCall: Bool, onProgress: (@Sendable (Data) -> Void)?
    ) throws -> String? {
        guard let message = try? JSONDecoder.json().decode(Message.self, from: data) else {
            throw MCPError.failed("Life’s answer is not JSON-RPC.")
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
        if result.isError == true {
            switch result.meta?.refusal {
            case "invalid_arguments": throw MCPError.invalidArguments(text)
            case "already_removed": throw MCPError.alreadyRemoved
            default: throw MCPError.refused(text)
            }
        }
        return text
    }
}

/// The form a chat file is served in (`/chat-files`' `form`).
public enum ChatFileForm: String, Sendable {
    case thumb, full, playable, lottie
}

/// The chat file reads under way (`MCPClient.readChatFile`), shared by every copy of one client.
final class ChatFileReads: Sendable {
    struct State {
        var epoch = 0
        var running: [String: Task<Data, any Error>] = [:]
    }
    let state = Mutex(State())
}

public struct ActivityKeyRenewed: Error {}
