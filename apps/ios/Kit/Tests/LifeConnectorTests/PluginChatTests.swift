import Foundation
@testable import LifeTransport
import LifeWire
import Network
import Synchronization
import Testing

struct PluginChatTests {
    private func state(modelName: String = "Example Large", messages: String = "", flags: String = "") throws
        -> PluginChat
    {
        let json = """
            {"chat":{"name":"Side chat","model":{"id":"example-large","name":"\(modelName)"},"models":[],
            "switches":{"continueConversation":false,"knowsSituation":false,"accessToLife":false},
            "messages":[\(messages)],\(flags)"isReplying":false}}
            """
        let event = try JSONDecoder().decode(PluginChat.Event.self, from: Data(json.utf8))
        guard case .chat(let chat) = event else { throw CancellationError() }
        return chat
    }

    @Test func switchesAndSend() throws {
        var chat = try state()
        #expect(!chat.asksBeforeLeaving)
        chat.switches.accessToLife = true
        #expect(chat.switches.knowsSituation)
        chat.switches.knowsSituation = false
        #expect(chat.switches.knowsSituation)
        chat.switches.accessToLife = false
        #expect(chat.switches.knowsSituation)
        chat.switches.knowsSituation = false
        #expect(!chat.switches.knowsSituation)
        let id = UUID()
        let action = PluginChat.Action.send(id: id, text: "Hello", model: "example-large", switches: chat.switches)
        let data = try #require(try action.body())
        let body = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect(body["id"] as? String == id.uuidString)
        #expect(body["model"] as? String == "example-large")
        #expect((body["switches"] as? [String: Bool])?["accessToLife"] == false)
    }

    @Test func composerPromptUsesFirstWord() throws {
        #expect(try state(modelName: "Example Large").composerPrompt == "Message Example")
        #expect(try state(modelName: "Example").composerPrompt == "Message Example")
        #expect(try state(modelName: "   ").composerPrompt == "Message")
        #expect(try state(modelName: #"  Example\tTwo  "#).composerPrompt == "Message Example")
    }

    @Test func leaveRetryAndDeletion() throws {
        let messages = """
            {"by":"owner","id":"1","text":"Hello","at":"2026-01-01T10:01:00Z","ended":"done"},
            {"by":"model","id":"2","text":"","at":"2026-01-01T10:02:00Z","ended":"stopped"}
            """
        let kept = try state(messages: messages)
        #expect(kept.asksBeforeLeaving)
        #expect(kept.retryText == "Hello")
        let missing = try state(messages: messages, flags: #""unavailable":"Plugin removed.","#)
        #expect(missing.asksBeforeLeaving)
        #expect(missing.retryText == nil)
        for phase in ["deleting", "retrying"] {
            let deleting = try state(messages: messages, flags: "\"deletion\":\"\(phase)\",")
            #expect(!deleting.asksBeforeLeaving)
            #expect(!deleting.canSend)
        }
    }

    @Test func wholeReply() throws {
        let data = Data(#"{"reply":"Two words"}"#.utf8)
        let event = try JSONDecoder().decode(PluginChat.Event.self, from: data)
        guard case .reply(let words) = event else { Issue.record("Expected a reply"); return }
        #expect(words == "Two words")
    }

    @Test @MainActor func authenticatedChatOnly() async throws {
        let host = newHost()
        let credentials = credentials(host: host)
        let session = Stub.session(host: host) { request in
            #expect(request.headers.first { $0.key.lowercased() == "authorization" }?.value == "Bearer access-1")
            #expect(request.headers.first { $0.key.lowercased() == "cache-control" }?.value == "no-store")
            switch (request.method, request.url.path) {
            case ("GET", "/plugin-chat"): return Reply(status: 204)
            case ("GET", "/plugin-chat/stream"):
                return .stream("\n", "{\"reply\":\"A\"}\n", "{\"reply\":\"A B\"}\n")
            case ("POST", "/plugin-chat/model"):
                #expect(request.json["model"] as? String == "example-large")
                return Reply(status: 202)
            case ("POST", "/plugin-chat/stop"), ("POST", "/plugin-chat/delete"):
                #expect(request.body.isEmpty)
                return Reply(status: 202)
            case ("POST", "/plugin-chat/send"):
                #expect(request.json["text"] as? String == "Hello")
                return Reply(status: 409, chunks: [Data("Still replying.".utf8)])
            default:
                Issue.record("Unexpected route")
                return Reply(status: 404)
            }
        }
        let life = LifeSession(
            store: MemoryStore(credentials), oauth: LifeOAuth(session: session, now: { epoch }), now: { epoch })
        let api = MCPLifeAPI(client: MCPClient(session: life, urlSession: session))
        let target = PairingTarget(credentials.endpoint)
        #expect(try await api.pluginChat(for: target) == nil)
        var replies: [String] = []
        try await api.streamPluginChat(for: target) {
            if case .reply(let words) = $0 { replies.append(words) }
        }
        #expect(replies == ["A", "A B"])
        try await api.changePluginChat(.model("example-large"), for: target)
        try await api.changePluginChat(.stop, for: target)
        try await api.changePluginChat(.delete, for: target)
        let switches = try state().switches
        await #expect(throws: MCPError.refused("Still replying.")) {
            try await api.changePluginChat(
                .send(id: UUID(), text: "Hello", model: "example-large", switches: switches), for: target)
        }
        await #expect(throws: MCPError.notPaired) {
            _ = try await api.pluginChat(for: PairingTarget(origin: target.origin, clientID: "different"))
        }
    }

    @Test(arguments: [(502, "text/html"), (503, "text/html"), (504, "text/html"), (530, "text/html")])
    func gatewayPageIsNoRefusal(status: Int, type: String) async throws {
        let host = newHost()
        let credentials = credentials(host: host)
        let session = Stub.session(host: host) { _ in
            Reply(status: status, headers: ["content-type": type], chunks: [Data("<html>".utf8)])
        }
        let life = LifeSession(
            store: MemoryStore(credentials), oauth: LifeOAuth(session: session, now: { epoch }), now: { epoch })
        let api = MCPLifeAPI(client: MCPClient(session: life, urlSession: session))
        let switches = try state().switches
        await #expect(throws: MCPError.unreachable) {
            try await api.changePluginChat(
                .send(id: UUID(), text: "Hello", model: "example-large", switches: switches),
                for: PairingTarget(credentials.endpoint))
        }
    }

    @Test @MainActor func liveSessionAgainstLocalServer() async throws {
        let server = try await Decision7Server.start()
        defer { server.stop() }

        let origin = testURL("http://127.0.0.1:\(server.port)")
        let creds = LifeCredentials(
            endpoint: LifeEndpoint(
                origin: origin, clientID: "client-1",
                tokenEndpoint: testURL("http://127.0.0.1:\(server.port)/auth/oauth2/token"),
                resource: "http://127.0.0.1:\(server.port)/mcp"),
            tokens: LifeTokens(access: "access-1", refresh: "refresh-1", expiresAt: epoch.addingTimeInterval(3600)))
        let urlSession = URLSession(configuration: .ephemeral)
        defer { urlSession.invalidateAndCancel() }
        let life = LifeSession(
            store: MemoryStore(creds), oauth: LifeOAuth(session: urlSession, now: { epoch }), now: { epoch })
        let api = MCPLifeAPI(client: MCPClient(session: life, urlSession: urlSession))
        let target = PairingTarget(creds.endpoint)

        let initial = try #require(try await api.pluginChat(for: target))
        let session = PluginChatSession(initial, target: target, api: api, reconnectDelay: .milliseconds(50))
        #expect(!session.asksBeforeLeaving)

        let followTask = Task { await session.follow() }
        defer { followTask.cancel() }

        // 1. Streaming answer
        try await waitUntil { server.streamCount >= 1 }
        session.draft = "Plan Thursday"
        session.send(session.draft)
        try await waitUntil { session.chat.isReplying && session.draft.isEmpty && !session.sending }
        #expect(session.asksBeforeLeaving)

        server.pushReply("First")
        try await waitUntil { session.reply == "First" }
        server.pushReply("First **second**")
        try await waitUntil { session.reply == "First **second**" }
        server.finishReply(text: "First **second**", ended: "done")
        try await waitUntil { !session.chat.isReplying && session.chat.messages.count == 2 }
        #expect(session.reply.isEmpty)
        #expect(session.chat.messages.last?.text == "First **second**")

        // 2. Drop and reconnect
        server.dropStreams()
        try await waitUntil { session.reconnecting }
        try await waitUntil { server.streamCount >= 2 && !session.reconnecting }

        // 3. Stop mid-reply
        session.send("What do I cut?")
        try await waitUntil { session.chat.isReplying }
        server.pushReply("Partial")
        try await waitUntil { session.reply == "Partial" }
        session.perform(.stop)
        try await waitUntil {
            !session.chat.isReplying && session.chat.messages.last?.ended == "stopped"
        }
        #expect(session.chat.retryText == "What do I cut?")

        // 4. Try again after stopped/failed
        let retryText = try #require(session.chat.retryText)
        session.send(retryText)
        try await waitUntil { session.chat.isReplying }
        server.finishReply(text: "The call.", ended: "done")
        try await waitUntil {
            !session.chat.isReplying && session.chat.messages.last?.text == "The call."
        }
        #expect(session.chat.retryText == nil)

        // 5. Delete to the empty chat
        session.perform(.delete)
        try await waitUntil { session.showsDeletion && session.chat.deletion == "deleting" }
        #expect(!session.asksBeforeLeaving)
        server.finishDeleteToEmpty()
        try await waitUntil { !session.showsDeletion && session.chat.messages.isEmpty }
        #expect(!session.asksBeforeLeaving)
        #expect(!session.gone)

        // 6. Delete that retries, then finishes to empty
        session.send("Another question")
        try await waitUntil { session.chat.isReplying }
        server.finishReply(text: "Short answer.", ended: "done")
        try await waitUntil { !session.chat.isReplying && session.chat.messages.count == 2 }
        server.setDeleteMode(.retrying)
        session.perform(.delete)
        try await waitUntil { session.chat.deletion == "retrying" && session.showsDeletion }
        #expect(!session.asksBeforeLeaving)
        server.finishDeleteToEmpty()
        try await waitUntil { !session.showsDeletion && session.chat.messages.isEmpty }

        // 7. Plugin gone (unavailable), then deleted -> 204 closes the page (session.gone == true)
        session.send("Last question")
        try await waitUntil { session.chat.isReplying }
        server.finishReply(text: "Final answer.", ended: "done")
        try await waitUntil { !session.chat.isReplying && session.chat.messages.count == 2 }
        server.markUnavailable("This plugin is no longer available.")
        try await waitUntil { session.chat.unavailable == "This plugin is no longer available." }
        #expect(session.asksBeforeLeaving)
        #expect(!session.chat.canSend)

        server.setDeleteMode(.gone204)
        session.perform(.delete)
        try await waitUntil { session.chat.deletion == "deleting" }
        server.finishDeleteToGone()
        try await waitUntil { session.gone }
        #expect(!session.asksBeforeLeaving)

        // 8. Stream 204 closes a newly-followed session immediately without needing GET /plugin-chat.
        let staleSession = PluginChatSession(initial, target: target, api: api, reconnectDelay: .milliseconds(50))
        let staleFollow = Task { await staleSession.follow() }
        defer { staleFollow.cancel() }
        try await waitUntil { staleSession.gone }
        #expect(!staleSession.asksBeforeLeaving)
    }

    @Test @MainActor func deleteAfterOtherDeviceAlreadyDeletedClearsDeleting() async throws {
        let server = try await Decision7Server.start()
        defer { server.stop() }
        server.setDeleteMode(.alreadyEmpty)

        let origin = testURL("http://127.0.0.1:\(server.port)")
        let creds = LifeCredentials(
            endpoint: LifeEndpoint(
                origin: origin, clientID: "client-1",
                tokenEndpoint: testURL("http://127.0.0.1:\(server.port)/auth/oauth2/token"),
                resource: "http://127.0.0.1:\(server.port)/mcp"),
            tokens: LifeTokens(access: "access-1", refresh: "refresh-1", expiresAt: epoch.addingTimeInterval(3600)))
        let urlSession = URLSession(configuration: .ephemeral)
        defer { urlSession.invalidateAndCancel() }
        let life = LifeSession(
            store: MemoryStore(creds), oauth: LifeOAuth(session: urlSession, now: { epoch }), now: { epoch })
        let api = MCPLifeAPI(client: MCPClient(session: life, urlSession: urlSession))
        let target = PairingTarget(creds.endpoint)

        let staleMessages = """
            {"by":"owner","id":"1","text":"Old","at":"2026-01-01T10:01:00Z","ended":"done"}
            """
        let session = PluginChatSession(try state(messages: staleMessages), target: target, api: api)
        #expect(session.asksBeforeLeaving)
        // Server is already empty and sends no stream event; POST /delete 202 + fresh GET /plugin-chat clears Deleting…
        session.perform(.delete)
        try await waitUntil { !session.showsDeletion && session.chat.messages.isEmpty }
        #expect(!session.busy)
    }

    @MainActor
    private func waitUntil(
        timeout: Duration = .seconds(5), _ condition: @MainActor () -> Bool
    ) async throws {
        let deadline = ContinuousClock.now + timeout
        while !condition() {
            if ContinuousClock.now >= deadline {
                Issue.record("Timed out waiting for condition")
                throw CancellationError()
            }
            try await Task.sleep(for: .milliseconds(15))
        }
    }
}

/// Minimal local HTTP/1.1 + chunked NDJSON server speaking decision 7 for real-session tests.
private final class Decision7Server: Sendable {
    enum DeleteMode: Sendable { case immediate, retrying, gone204, alreadyEmpty }

    private struct State: Sendable {
        var model = ["id": "example-large", "name": "Example Large"]
        var switches: [String: Bool] = [
            "continueConversation": true, "knowsSituation": true, "accessToLife": false,
        ]
        var messages: [[String: String]] = []
        var isReplying = false
        var deletion: String?
        var unavailable: String?
        var gone = false
        var deleteMode: DeleteMode = .immediate
        var seenSendIDs: Set<String> = []
        var streamCount = 0
        var nextID = 100
    }

    private let listener: NWListener
    private let queue = DispatchQueue(label: "plugin-chat-test-server")
    private let state = Mutex(State())
    private let streams = Mutex<[ObjectIdentifier: NWConnection]>([:])
    private let boundPort = Mutex<UInt16>(0)

    var port: UInt16 { boundPort.withLock { $0 } }

    var streamCount: Int { state.withLock { $0.streamCount } }

    static func start() async throws -> Decision7Server {
        let params = NWParameters.tcp
        params.requiredLocalEndpoint = NWEndpoint.hostPort(host: .ipv4(.loopback), port: .any)
        let listener = try NWListener(using: params)
        let server = Decision7Server(listener: listener)
        listener.newConnectionHandler = { [weak server] conn in
            server?.handle(conn)
        }
        let port: UInt16 = try await withCheckedThrowingContinuation { cont in
            let resumed = Mutex(false)
            listener.stateUpdateHandler = { state in
                switch state {
                case .ready:
                    if let raw = listener.port?.rawValue,
                        resumed.withLock({
                            let ok = !$0; $0 = true; return ok
                        })
                    {
                        cont.resume(returning: raw)
                    }
                case .failed(let err):
                    if resumed.withLock({
                        let ok = !$0; $0 = true; return ok
                    }) {
                        cont.resume(throwing: err)
                    }
                default: break
                }
            }
            listener.start(queue: server.queue)
        }
        server.boundPort.withLock { $0 = port }
        return server
    }

    private init(listener: NWListener) {
        self.listener = listener
    }

    func stop() {
        listener.cancel()
        let active = streams.withLock { s -> [NWConnection] in
            let all = Array(s.values)
            s.removeAll()
            return all
        }
        for c in active { c.cancel() }
    }

    func setDeleteMode(_ mode: DeleteMode) {
        state.withLock { $0.deleteMode = mode }
    }

    func markUnavailable(_ reason: String) {
        state.withLock { $0.unavailable = reason }
        broadcastState()
    }

    func pushReply(_ words: String) {
        let line = jsonLine(["reply": words])
        broadcast(line)
    }

    func finishReply(text: String, ended: String, why: String? = nil) {
        state.withLock { s in
            s.isReplying = false
            s.nextID += 1
            var msg: [String: String] = [
                "id": "m-\(s.nextID)", "by": "model", "text": text,
                "at": "2026-01-01T10:05:00Z", "ended": ended,
            ]
            if let why { msg["why"] = why }
            s.messages.append(msg)
        }
        broadcastState()
    }

    func dropStreams() {
        let active = streams.withLock { s -> [NWConnection] in
            let all = Array(s.values)
            s.removeAll()
            return all
        }
        for c in active { c.cancel() }
    }

    func finishDeleteToEmpty() {
        state.withLock { s in
            s.messages = []
            s.isReplying = false
            s.deletion = nil
        }
        broadcastState()
    }

    func finishDeleteToGone() {
        state.withLock { s in
            s.messages = []
            s.isReplying = false
            s.deletion = nil
            s.gone = true
        }
        let active = streams.withLock { s -> [NWConnection] in
            let all = Array(s.values)
            s.removeAll()
            return all
        }
        for c in active {
            let end = Data("0\r\n\r\n".utf8)
            c.send(content: end, completion: .contentProcessed { _ in c.cancel() })
        }
    }

    private func handle(_ conn: NWConnection) {
        conn.start(queue: queue)
        readRequest(conn, buffer: Data())
    }

    private func readRequest(_ conn: NWConnection, buffer: Data) {
        conn.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, isComplete, error in
            guard let self else { return }
            var buf = buffer
            if let data { buf.append(data) }
            if let headerEnd = buf.range(of: Data("\r\n\r\n".utf8)) {
                let head = String(bytes: buf[..<headerEnd.lowerBound], encoding: .utf8) ?? ""
                let lines = head.split(separator: "\r\n")
                let first = lines.first?.split(separator: " ") ?? []
                let method = first.count > 0 ? String(first[0]) : "GET"
                let path = first.count > 1 ? String(first[1]) : "/"
                var contentLength = 0
                for line in lines.dropFirst() where line.lowercased().hasPrefix("content-length:") {
                    contentLength = Int(line.split(separator: ":")[1].trimmingCharacters(in: .whitespaces)) ?? 0
                }
                let bodyStart = headerEnd.upperBound
                if buf.count - bodyStart >= contentLength {
                    let body = Data(buf[bodyStart..<(bodyStart + contentLength)])
                    self.route(conn, method: method, path: path, body: body)
                    return
                }
            }
            if isComplete || error != nil {
                conn.cancel()
                return
            }
            self.readRequest(conn, buffer: buf)
        }
    }

    private func route(_ conn: NWConnection, method: String, path: String, body: Data) {
        switch (method, path) {
        case ("GET", "/plugin-chat"):
            if let payload = stateJSON() {
                sendHTTP(conn, status: "200 OK", contentType: "application/json", body: payload)
            } else {
                sendHTTP(conn, status: "204 No Content", contentType: nil, body: Data())
            }
        case ("GET", "/plugin-chat/stream"):
            guard let first = stateJSON() else {
                sendHTTP(conn, status: "204 No Content", contentType: nil, body: Data())
                return
            }
            state.withLock { $0.streamCount += 1 }
            let header =
                "HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nTransfer-Encoding: chunked\r\nCache-Control: no-store\r\n\r\n"
            let firstLine = Data("{\"chat\":".utf8) + first + Data("}\n".utf8)
            let chunk = chunked(firstLine)
            let key = ObjectIdentifier(conn)
            streams.withLock { $0[key] = conn }
            conn.send(content: Data(header.utf8) + chunk, completion: .contentProcessed { _ in })
        case ("POST", "/plugin-chat/send"):
            guard let json = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any],
                let id = json["id"] as? String, let text = json["text"] as? String
            else {
                sendHTTP(conn, status: "400 Bad Request", contentType: "text/plain", body: Data("Bad send.".utf8))
                return
            }
            let accepted: Bool = state.withLock { s in
                if s.seenSendIDs.contains(id) { return true }
                if s.isReplying || s.deletion != nil { return false }
                s.seenSendIDs.insert(id)
                s.messages.append([
                    "id": id, "by": "owner", "text": text,
                    "at": "2026-01-01T10:04:00Z", "ended": "done",
                ])
                s.isReplying = true
                return true
            }
            if accepted {
                sendHTTP(conn, status: "202 Accepted", contentType: nil, body: Data())
                broadcastState()
            } else {
                sendHTTP(conn, status: "409 Conflict", contentType: "text/plain", body: Data("Still replying.".utf8))
            }
        case ("POST", "/plugin-chat/stop"):
            state.withLock { s in
                if s.isReplying {
                    s.isReplying = false
                    s.nextID += 1
                    s.messages.append([
                        "id": "m-\(s.nextID)", "by": "model", "text": "",
                        "at": "2026-01-01T10:05:00Z", "ended": "stopped",
                    ])
                }
            }
            sendHTTP(conn, status: "202 Accepted", contentType: nil, body: Data())
            broadcastState()
        case ("POST", "/plugin-chat/delete"):
            let mode = state.withLock { s -> DeleteMode in
                s.isReplying = false
                if s.deleteMode == .alreadyEmpty {
                    s.messages = []
                    s.deletion = nil
                } else {
                    s.deletion = s.deleteMode == .retrying ? "retrying" : "deleting"
                }
                return s.deleteMode
            }
            sendHTTP(conn, status: "202 Accepted", contentType: nil, body: Data())
            if mode != .alreadyEmpty { broadcastState() }
        case ("POST", "/plugin-chat/model"):
            sendHTTP(conn, status: "202 Accepted", contentType: nil, body: Data())
            broadcastState()
        default:
            sendHTTP(conn, status: "404 Not Found", contentType: "text/plain", body: Data("Not found.".utf8))
        }
    }

    private func sendHTTP(_ conn: NWConnection, status: String, contentType: String?, body: Data) {
        var header = "HTTP/1.1 \(status)\r\nContent-Length: \(body.count)\r\nConnection: close\r\n"
        if let contentType { header += "Content-Type: \(contentType)\r\n" }
        header += "\r\n"
        conn.send(content: Data(header.utf8) + body, completion: .contentProcessed { _ in conn.cancel() })
    }

    private func stateJSON() -> Data? {
        state.withLock { s in
            guard !s.gone else { return nil }
            var dict: [String: Any] = [
                "name": "Side chat",
                "model": s.model,
                "models": [s.model],
                "switches": s.switches,
                "messages": s.messages,
                "isReplying": s.isReplying,
            ]
            dict["deletion"] = s.deletion ?? NSNull()
            dict["unavailable"] = s.unavailable ?? NSNull()
            return try? JSONSerialization.data(withJSONObject: dict)
        }
    }

    private func jsonLine(_ dict: [String: Any]) -> Data {
        let data = (try? JSONSerialization.data(withJSONObject: dict)) ?? Data()
        return data + Data("\n".utf8)
    }

    private func broadcastState() {
        guard let payload = stateJSON() else { return }
        broadcast(Data("{\"chat\":".utf8) + payload + Data("}\n".utf8))
    }

    private func broadcast(_ line: Data) {
        let frame = chunked(line)
        let active = streams.withLock { Array($0.values) }
        for conn in active {
            conn.send(content: frame, completion: .contentProcessed { _ in })
        }
    }

    private func chunked(_ data: Data) -> Data {
        Data("\(String(data.count, radix: 16))\r\n".utf8) + data + Data("\r\n".utf8)
    }
}
