import Foundation
import LifeThreadState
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
        #expect(chat.switches.isApart)
        chat.switches.continueConversation = true
        #expect(!chat.switches.isApart)
        chat.switches.continueConversation = false
        let id = UUID()
        let action = PluginChat.Action.send(id: id, text: "Hello", model: "example-large", switches: chat.switches)
        let data = try #require(try action.body())
        let body = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect(body["id"] as? String == id.uuidString)
        #expect(body["model"] as? String == "example-large")
        #expect((body["switches"] as? [String: Bool])?["accessToLife"] == false)
    }

    @Test func composerPromptUsesSharedCopy() throws {
        #expect(try state(modelName: "Example 4 Flash").composerPrompt == "Message or hold to talk")
        #expect(try state(modelName: "example/raw-id:fastest").composerPrompt == "Message or hold to talk")
    }

    @Test func pluginChatComposerOwnerRules() {
        let a = ComposerOwner.pluginChat(UUID())
        let b = ComposerOwner.pluginChat(UUID())
        #expect(a.canSend)
        #expect(!a.keepsDictationRecovery)
        #expect(ComposerOwner.thread.keepsDictationRecovery)
        #expect(a.continuesComposer(into: a))
        #expect(!a.continuesComposer(into: b))
        #expect(!a.continuesComposer(into: .thread))
        #expect(!ComposerOwner.thread.continuesComposer(into: a))
        #expect(!a.disarmsPendingSend(into: .thread))
    }

    @Test func decodesServerWireFixture() throws {
        let chat = try JSONDecoder().decode(PluginChat.self, from: Data(wireText("life/plugin_chat.json").utf8))
        #expect(chat.name == "Side chat")
        #expect(chat.model.id == "acme/example-70b-preview:nitro")
        #expect(chat.model.name == "Example 70B")
        #expect(chat.model.detail == "Preview")
        #expect(chat.model.variant == "Fastest")
        #expect(chat.model.family == "acme/example-70b-preview")
        #expect(chat.model.takesPictures)
        #expect(chat.modelFamilies.count == 1)
        #expect(chat.selectedFamilyVariants.map(\.variantLabel) == ["Fastest", "Cheapest"])
        #expect(chat.messages.first?.files == [ThreadFile(id: "att-1", name: "photo.png", type: "image/png", size: 12)])
        #expect(chat.step == PluginChat.Step(verb: "Checking", what: "your list"))
        #expect(chat.budget?.fraction == 0.75)
        #expect(chat.budget?.text == "$7.50 left")
        #expect(try state().budget == nil)
        #expect(chat.isReplying)
    }

    @Test func modelDisplayFamiliesVariantsAndStep() throws {
        let json = """
            {"chat":{
                "name":"Side chat",
                "model":{"id":"example/example-4-flash:fastest","name":"Example 4 Flash","detail":"1214","variant":"Fastest","family":"example/example-4-flash","takesPictures":true},
                "models":[
                    {"id":"example/example-4-flash","name":"Example 4 Flash","detail":"1214","family":"example/example-4-flash","takesPictures":true},
                    {"id":"example/example-4-flash:fastest","name":"Example 4 Flash","detail":"1214","variant":"Fastest","family":"example/example-4-flash","takesPictures":true},
                    {"id":"example/example-4-mini","name":"Example 4 Mini","detail":"0901","family":"example/example-4-mini","takesPictures":false}
                ],
                "switches":{"continueConversation":true,"knowsSituation":false,"accessToLife":false},
                "messages":[
                    {"id":"m1","by":"owner","text":"","at":"2026-01-01T10:01:00Z","ended":"done","files":[
                        {"id":"f1","name":"Photo.jpg","type":"image/jpeg","size":4200}
                    ]}
                ],
                "isReplying":true,
                "step":{"verb":"Looking up","what":"Thursday calendar"}
            }}
            """
        let event = try JSONDecoder().decode(PluginChat.Event.self, from: Data(json.utf8))
        guard case .chat(let chat) = event else { Issue.record("Expected chat"); return }
        #expect(chat.model.pillDetail == "1214 · Fastest")
        #expect(chat.model.voiceOverLabel == "Example 4 Flash, 1214 · Fastest")
        #expect(!chat.model.voiceOverLabel.contains("example/"))
        #expect(chat.step == PluginChat.Step(verb: "Looking up", what: "Thursday calendar"))
        #expect(chat.messages.first?.files?.count == 1)
        #expect(chat.messages.first?.files?.first?.name == "Photo.jpg")

        let families = chat.modelFamilies
        #expect(families.count == 2)
        #expect(families[0].title == "Example 4 Flash")
        #expect(families[0].subtitle == "1214")
        #expect(families[0].targetID == "example/example-4-flash:fastest")
        #expect(families[1].title == "Example 4 Mini")
        #expect(families[1].subtitle == "0901 · No pictures")
        #expect(families[1].targetID == "example/example-4-mini")

        let variants = chat.selectedFamilyVariants
        #expect(variants.map(\.variantLabel) == ["Standard", "Fastest"])
    }

    @Test func multipartEncodingStreamsMessageAndFiles() throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "plugin-chat-mp-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }

        let img = dir.appending(path: "photo.jpg")
        let pdf = dir.appending(path: "notes.pdf")
        try Data([0xFF, 0xD8, 0xFF, 0xE0]).write(to: img)
        try Data("%PDF-1.7\nhello".utf8).write(to: pdf)

        let json = Data(#"{"id":"1","text":"Check these"}"#.utf8)
        let bodyURL = try PluginChat.multipartBody(
            json: json,
            files: [
                .init(url: img, name: "photo \"1\".jpg", type: "image/jpeg"),
                .init(url: pdf, name: "notes.pdf", type: "application/pdf"),
            ],
            boundary: "TestBoundary"
        )
        defer { try? FileManager.default.removeItem(at: bodyURL) }

        let raw = try Data(contentsOf: bodyURL)
        let text = String(decoding: raw, as: UTF8.self)
        #expect(text.contains("--TestBoundary\r\nContent-Disposition: form-data; name=\"message\""))
        #expect(text.contains(#"{"id":"1","text":"Check these"}"#))
        #expect(text.contains("name=\"files\"; filename=\"photo _1_.jpg\""))
        #expect(text.contains("Content-Type: image/jpeg"))
        #expect(text.contains("name=\"files\"; filename=\"notes.pdf\""))
        #expect(text.contains("Content-Type: application/pdf"))
        #expect(text.contains("%PDF-1.7\nhello"))
        #expect(text.hasSuffix("--TestBoundary--\r\n"))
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
                return Reply(
                    status: 409, headers: ["content-type": "text/plain; charset=utf-8"],
                    chunks: [Data("Still replying.".utf8)])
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

    @Test(arguments: [400, 403, 404, 405, 409, 413, 415, 422, 503])
    func pluginChatTextPlainRefusalMapsToRefused(status: Int) async throws {
        let host = newHost()
        let credentials = credentials(host: host)
        let session = Stub.session(host: host) { _ in
            Reply(
                status: status, headers: ["content-type": "text/plain; charset=utf-8"],
                chunks: [Data("Server refusal \(status).".utf8)])
        }
        let life = LifeSession(
            store: MemoryStore(credentials), oauth: LifeOAuth(session: session, now: { epoch }), now: { epoch })
        let api = MCPLifeAPI(client: MCPClient(session: life, urlSession: session))
        let switches = try state().switches
        await #expect(throws: MCPError.refused("Server refusal \(status).")) {
            try await api.changePluginChat(
                .send(id: UUID(), text: "Hello", model: "example-large", switches: switches),
                for: PairingTarget(credentials.endpoint))
        }
    }

    @Test(arguments: [400, 403, 404, 405, 409, 413, 415, 422, 502, 503, 504, 530])
    func gatewayPageIsNoRefusal(status: Int) async throws {
        let host = newHost()
        let credentials = credentials(host: host)
        let session = Stub.session(host: host) { _ in
            Reply(status: status, headers: ["content-type": "text/html"], chunks: [Data("<html>".utf8)])
        }
        let life = LifeSession(
            store: MemoryStore(credentials), oauth: LifeOAuth(session: session, now: { epoch }), now: { epoch })
        let api = MCPLifeAPI(client: MCPClient(session: life, urlSession: session))
        let switches = try state().switches
        do {
            try await api.changePluginChat(
                .send(id: UUID(), text: "Hello", model: "example-large", switches: switches),
                for: PairingTarget(credentials.endpoint))
            Issue.record("Expected error for status \(status)")
        } catch let error as MCPError {
            if case .refused = error {
                Issue.record("HTML \(status) must not be treated as refused")
            }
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

        // 2. Drop and reconnect (reconnecting lasts only reconnectDelay on a busy runner).
        server.dropStreams()
        try await waitUntil { session.reconnecting || server.streamCount >= 2 }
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

    @Test @MainActor func multipartSendRefusalRetryAgainAndBlockedPicture() async throws {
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

        let dir = FileManager.default.temporaryDirectory.appending(path: "plugin-chat-sess-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let img = dir.appending(path: "board.jpg")
        try Data([0xFF, 0xD8, 0xFF, 0xD9]).write(to: img)
        let outbound = PluginChat.OutboundFile(url: img, name: "board.jpg", type: "image/jpeg")

        let initial = try #require(try await api.pluginChat(for: target))
        let session = PluginChatSession(initial, target: target, api: api, reconnectDelay: .milliseconds(50))
        let followTask = Task { await session.follow() }
        defer { followTask.cancel() }
        try await waitUntil { server.streamCount >= 1 }

        // 1. Refused multipart send (real 415) restores draft + merges with words typed meanwhile.
        server.setNextSendRefusal("This chat can’t read that kind of file.")
        var restored = false
        session.draft = "Check this"
        session.send(session.draft, files: [outbound], onRestore: { restored = true })
        session.draft = "And this too"
        try await waitUntil { !session.sending && !session.busy && session.problem != nil }
        #expect(session.problem == "This chat can’t read that kind of file.")
        #expect(session.draft == "Check this\nAnd this too")
        #expect(restored)

        // 2. Successful multipart send clears draft, calls onDrop, and double-tap sends once.
        var dropped = false
        session.draft = "Check this"
        session.send(session.draft, files: [outbound], onDrop: { dropped = true })
        session.send("Second tap", files: [outbound])
        try await waitUntil { session.chat.isReplying && !session.sending && dropped }
        #expect(server.multipartSendCount == 1)
        #expect(session.draft.isEmpty)

        // 3. Step update arrives while replying, and GET /plugin-chat/files/<id> downloads bytes.
        server.pushStep(verb: "Looking up", what: "notes")
        try await waitUntil { session.chat.step == PluginChat.Step(verb: "Looking up", what: "notes") }
        let fileID = try #require(session.chat.messages.last?.files?.first?.id)
        let downloaded = try #require(await session.readFile(fileID))
        defer { try? FileManager.default.removeItem(at: downloaded) }
        #expect(try Data(contentsOf: downloaded) == Data([0xFF, 0xD8, 0xFF, 0xD9]))

        // 4. Failed turn with files: retry() reuses the same send id across network drop, then sends `again`.
        server.finishReply(text: "", ended: "failed", why: "Timed out.")
        try await waitUntil { !session.chat.isReplying && session.chat.retryMessage != nil }
        let failedOwnerID = try #require(session.chat.retryMessage?.id)
        server.setNextSendMode(.dropBeforeAccept)
        session.retry()
        try await waitUntil { !session.sending && session.problem != nil }
        let firstRetryID = try #require(server.lastSendID)
        session.retry()
        try await waitUntil { session.chat.isReplying }
        #expect(server.lastSendID == firstRetryID)
        #expect(server.lastAgainID == failedOwnerID)
        #expect(server.multipartSendCount == 1)
        server.finishReply(text: "Done.", ended: "done")
        try await waitUntil { !session.chat.isReplying }

        // 5. Timed-out send that actually landed on server clears only sent words (keeps newer words) and confirms files.
        server.setNextSendMode(.acceptThenDrop)
        var confirmedLate = false
        session.draft = "Landed words"
        session.send(
            session.draft, files: [outbound],
            onRestore: {},
            onDrop: { confirmedLate = true })
        try await waitUntil { !session.sending && session.problem != nil }
        #expect(session.draft == "Landed words")
        session.draft = "Landed words\nNewer words"
        server.broadcastCurrentState()
        try await waitUntil { session.chat.isReplying && confirmedLate }
        #expect(session.draft == "Newer words")
        #expect(session.problem == nil)
        server.finishReply(text: "Got it.", ended: "done")
        try await waitUntil { !session.chat.isReplying }

        // 6. Stop while sending when server did NOT take it restores words.
        server.setNextSendMode(.holdAndDrop)
        var stopRestored = false
        session.draft = "Will stop before accept"
        session.send(session.draft, files: [outbound], onRestore: { stopRestored = true })
        try await waitUntil { session.sending }
        session.stop()
        try await waitUntil { !session.sending && stopRestored }
        #expect(session.draft == "Will stop before accept")

        // 7. Stop while sending when server DID take it stops the reply and drops files (does not restore draft).
        server.setNextSendMode(.holdAfterAccept)
        var stopDropped = false
        var stopRestoredLanded = false
        session.draft = "Will stop after accept"
        session.send(
            session.draft, files: [outbound],
            onRestore: { stopRestoredLanded = true },
            onDrop: { stopDropped = true })
        try await waitUntil { session.sending && server.heldSendCount == 1 }
        session.stop()
        try await waitUntil {
            stopDropped && !session.chat.isReplying && session.chat.messages.last?.ended == "stopped"
        }
        #expect(!stopRestoredLanded)
        #expect(session.draft.isEmpty)

        // 8. Delete while sending cancels the running send instead of being blocked by busy.
        server.setNextSendMode(.holdAndDrop)
        session.draft = "Deleting mid-send"
        session.send(session.draft, files: [outbound])
        try await waitUntil { session.sending }
        session.perform(.delete)
        try await waitUntil { session.showsDeletion && session.chat.deletion == "deleting" }
        server.finishDeleteToEmpty()
        try await waitUntil { !session.showsDeletion && session.chat.messages.isEmpty }

        // 9. Picture blocked when model does not take pictures.
        server.setTakesPictures(false)
        try await waitUntil { !session.chat.model.takesPictures }
        session.draft = "Look"
        session.send(session.draft, files: [outbound])
        #expect(!session.sending)
        #expect(session.draft == "Look")

        // 10. clearLocal wipes draft, calls onClearLocal and bumps resetCount.
        var cleared = false
        let beforeReset = session.resetCount
        session.onClearLocal = { cleared = true }
        session.clearLocal()
        #expect(cleared)
        #expect(session.draft.isEmpty)
        #expect(session.resetCount == beforeReset + 1)
    }

    @Test @MainActor func stopWhileSendingMessageLandsAfterGetSaidAbsent() async throws {
        let (server, session, dir, outbound) = try await makeLiveTestSession()
        defer { server.stop(); try? FileManager.default.removeItem(at: dir) }

        server.setNextSendMode(.holdAndDrop)
        var restoreCount = 0
        var dropCount = 0
        session.draft = "Late landing"
        session.send(
            session.draft, files: [outbound],
            onRestore: { restoreCount += 1 },
            onDrop: { dropCount += 1 })
        try await waitUntil { session.sending && server.lastSendID != nil }
        let sentID = try #require(server.lastSendID)

        // Stop while sending: GET returns no message -> restores words once, keeps uncertainSend(stoppedByOwner).
        session.stop()
        try await waitUntil { !session.sending && restoreCount == 1 }
        #expect(session.draft == "Late landing")
        #expect(dropCount == 0)
        #expect(server.stopCount >= 1)

        // User types more words; then the stopped send lands later with isReplying = true.
        session.draft = "Late landing\nFresh note"
        server.injectOwnerMessageAndReply(id: sentID, text: "Late landing")
        try await waitUntil {
            dropCount == 1 && !session.chat.isReplying && session.chat.messages.last?.ended == "stopped"
        }
        #expect(session.draft == "Fresh note")
        #expect(session.problem == nil)
        #expect(restoreCount == 1)
    }

    @Test @MainActor func stopWhileSendingReplyingWithoutIdRestoresAndKeepsTempFiles() async throws {
        let (server, session, dir, outbound) = try await makeLiveTestSession()
        defer { server.stop(); try? FileManager.default.removeItem(at: dir) }

        server.setNextSendMode(.holdReplyingWithoutMessage)
        var restoreCount = 0
        var dropCount = 0
        session.draft = "Preparing files"
        session.send(
            session.draft, files: [outbound],
            onRestore: { restoreCount += 1 },
            onDrop: { dropCount += 1 })
        try await waitUntil { session.sending && server.heldSendCount == 1 }

        // Stop while server reports isReplying=true WITHOUT the message id: must restore words & keep temp file.
        session.stop()
        try await waitUntil { !session.sending && restoreCount == 1 }
        #expect(session.draft == "Preparing files")
        #expect(dropCount == 0)
        #expect(FileManager.default.fileExists(atPath: outbound.url.path))
    }

    @Test @MainActor func stopWhileSendingOlderEventBetweenStopAndGet() async throws {
        let (server, session, dir, outbound) = try await makeLiveTestSession()
        defer { server.stop(); try? FileManager.default.removeItem(at: dir) }

        server.setNextSendMode(.holdAndDrop)
        server.setDelayNextGet(.milliseconds(180))
        var restoreCount = 0
        var dropCount = 0
        session.draft = "Race with older event"
        session.send(
            session.draft, files: [outbound],
            onRestore: { restoreCount += 1 },
            onDrop: { dropCount += 1 })
        try await waitUntil { session.sending && server.lastSendID != nil }
        let sentID = try #require(server.lastSendID)

        session.stop()
        // Broadcast an older stream event before GET finishes.
        server.broadcastCurrentState()
        try await waitUntil { !session.sending && restoreCount == 1 }
        #expect(restoreCount == 1)
        #expect(session.draft == "Race with older event")

        // uncertainSend was NOT forgotten by the older event: a later arrival still clears and drops it.
        server.injectOwnerMessageAndReply(id: sentID, text: "Race with older event")
        try await waitUntil { dropCount == 1 && !session.chat.isReplying }
        #expect(restoreCount == 1)
        #expect(session.draft.isEmpty)
    }

    @Test @MainActor func stopOnASlowConnectionGivesWordsBackWithoutWaitingForIt() async throws {
        let (server, session, dir, outbound) = try await makeLiveTestSession()
        defer { server.stop(); try? FileManager.default.removeItem(at: dir) }

        server.setNextSendMode(.holdAndDrop)
        server.setDelayNextGet(.seconds(20))
        var restoreCount = 0
        session.draft = "Slow connection"
        session.send(session.draft, files: [outbound], onRestore: { restoreCount += 1 })
        try await waitUntil { session.sending && server.lastSendID != nil }

        session.stop()
        try await waitUntil { restoreCount == 1 }
        #expect(session.draft == "Slow connection")
    }

    @Test @MainActor func sendAgainAfterStopReusesIdAndClearsStoppedByOwner() async throws {
        let (server, session, dir, outbound) = try await makeLiveTestSession()
        defer { server.stop(); try? FileManager.default.removeItem(at: dir) }

        server.setNextSendMode(.holdAndDrop)
        var restoreCount = 0
        session.draft = "Retry after stop"
        session.send(session.draft, files: [outbound], onRestore: { restoreCount += 1 })
        try await waitUntil { session.sending && server.lastSendID != nil }
        let firstID = try #require(server.lastSendID)

        session.stop()
        try await waitUntil { !session.sending && restoreCount == 1 }
        let stopsAfterFirst = server.stopCount

        // Sending the exact same words & files again reuses firstID and is no longer stoppedByOwner.
        var dropped = false
        session.send(session.draft, files: [outbound], onDrop: { dropped = true })
        try await waitUntil { session.chat.isReplying && dropped }
        #expect(server.lastSendID == firstID)
        #expect(server.stopCount == stopsAfterFirst)
    }

    @Test @MainActor func streamConfirmsSendBeforePostDropsLeavesNoProblem() async throws {
        let (server, session, dir, outbound) = try await makeLiveTestSession()
        defer { server.stop(); try? FileManager.default.removeItem(at: dir) }

        server.setNextSendMode(.broadcastThenDropPost)
        var dropped = false
        session.draft = "Confirmed via stream first"
        session.send(session.draft, files: [outbound], onDrop: { dropped = true })
        try await waitUntil { session.chat.isReplying && dropped && !session.sending }
        // Wait past the server's delayed POST drop so a stale sendTask would have errored if not retired.
        try await Task.sleep(for: .milliseconds(250))
        #expect(session.problem == nil)
        #expect(session.draft.isEmpty)
    }

    @MainActor
    private func makeLiveTestSession() async throws -> (
        Decision7Server, PluginChatSession, URL, PluginChat.OutboundFile
    ) {
        let server = try await Decision7Server.start()
        let origin = testURL("http://127.0.0.1:\(server.port)")
        let creds = LifeCredentials(
            endpoint: LifeEndpoint(
                origin: origin, clientID: "client-1",
                tokenEndpoint: testURL("http://127.0.0.1:\(server.port)/auth/oauth2/token"),
                resource: "http://127.0.0.1:\(server.port)/mcp"),
            tokens: LifeTokens(access: "access-1", refresh: "refresh-1", expiresAt: epoch.addingTimeInterval(3600)))
        let urlSession = URLSession(configuration: .ephemeral)
        let life = LifeSession(
            store: MemoryStore(creds), oauth: LifeOAuth(session: urlSession, now: { epoch }), now: { epoch })
        let api = MCPLifeAPI(client: MCPClient(session: life, urlSession: urlSession))
        let target = PairingTarget(creds.endpoint)

        let dir = FileManager.default.temporaryDirectory.appending(path: "plugin-chat-stop-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let img = dir.appending(path: "board.jpg")
        try Data([0xFF, 0xD8, 0xFF, 0xD9]).write(to: img)
        let outbound = PluginChat.OutboundFile(url: img, name: "board.jpg", type: "image/jpeg")

        let initial = try #require(try await api.pluginChat(for: target))
        let session = PluginChatSession(initial, target: target, api: api, reconnectDelay: .milliseconds(50))
        let followTask = Task { await session.follow() }
        // Keep followTask alive via session.onClearLocal cancellation when needed; server.stop() ends streams.
        _ = followTask
        try await waitUntil { server.streamCount >= 1 }
        return (server, session, dir, outbound)
    }

    /// Only a failing test waits this long. Five seconds ran out on a busy hosted Mac (29 Dec).
    @MainActor
    private func waitUntil(
        timeout: Duration = .seconds(30),
        sourceLocation: SourceLocation = #_sourceLocation,
        _ condition: @MainActor () -> Bool
    ) async throws {
        let deadline = ContinuousClock.now + timeout
        while !condition() {
            if ContinuousClock.now >= deadline {
                Issue.record("Timed out waiting for condition", sourceLocation: sourceLocation)
                throw CancellationError()
            }
            try await Task.sleep(for: .milliseconds(15))
        }
    }
}

/// Minimal local HTTP/1.1 + chunked NDJSON server speaking decision 7 for real-session tests.
private final class Decision7Server: Sendable {
    enum DeleteMode: Sendable { case immediate, retrying, gone204, alreadyEmpty }
    enum SendMode: Sendable {
        case normal, dropBeforeAccept, acceptThenDrop, holdAndDrop, holdAfterAccept,
            holdReplyingWithoutMessage, broadcastThenDropPost
    }

    private struct State: Sendable {
        var model: [String: AnySendable] = [
            "id": .string("example/example-4-flash"),
            "name": .string("Example 4 Flash"),
            "detail": .string("1214"),
            "family": .string("example/example-4-flash"),
            "takesPictures": .bool(true),
        ]
        var switches: [String: Bool] = [
            "continueConversation": true, "knowsSituation": true, "accessToLife": false,
        ]
        var messages: [[String: AnySendable]] = []
        var step: [String: String]?
        var isReplying = false
        var deletion: String?
        var unavailable: String?
        var gone = false
        var deleteMode: DeleteMode = .immediate
        var nextSendRefusal: String?
        var nextSendMode: SendMode = .normal
        var delayNextGet: Duration?
        var multipartSendCount = 0
        var lastSendID: String?
        var lastAgainID: String?
        var heldSendCount = 0
        var stopCount = 0
        var storedFiles: [String: Data] = [:]
        var seenSendIDs: Set<String> = []
        var streamCount = 0
        var nextID = 100
    }

    private enum AnySendable: Sendable {
        case string(String), bool(Bool), int(Int), array([[String: AnySendable]])

        var jsonValue: Any {
            switch self {
            case .string(let s): s
            case .bool(let b): b
            case .int(let i): i
            case .array(let list): list.map { $0.mapValues(\.jsonValue) }
            }
        }
    }

    private let listener: NWListener
    private let queue = DispatchQueue(label: "plugin-chat-test-server")
    private let state = Mutex(State())
    private let streams = Mutex<[ObjectIdentifier: NWConnection]>([:])
    private let boundPort = Mutex<UInt16>(0)

    var port: UInt16 { boundPort.withLock { $0 } }

    var streamCount: Int { state.withLock { $0.streamCount } }
    var multipartSendCount: Int { state.withLock { $0.multipartSendCount } }
    var lastSendID: String? { state.withLock { $0.lastSendID } }
    var lastAgainID: String? { state.withLock { $0.lastAgainID } }
    var heldSendCount: Int { state.withLock { $0.heldSendCount } }
    var stopCount: Int { state.withLock { $0.stopCount } }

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

    func setNextSendRefusal(_ reason: String?) {
        state.withLock { $0.nextSendRefusal = reason }
    }

    func setNextSendMode(_ mode: SendMode) {
        state.withLock { $0.nextSendMode = mode }
    }

    func setDelayNextGet(_ delay: Duration?) {
        state.withLock { $0.delayNextGet = delay }
    }

    func injectOwnerMessageAndReply(id: String, text: String) {
        state.withLock { s in
            s.messages.append([
                "id": .string(id), "by": .string("owner"), "text": .string(text),
                "at": .string("2026-01-01T10:04:00Z"), "ended": .string("done"),
            ])
            s.isReplying = true
        }
        broadcastState()
    }

    func broadcastCurrentState() {
        broadcastState()
    }

    func setTakesPictures(_ takes: Bool) {
        state.withLock { $0.model["takesPictures"] = .bool(takes) }
        broadcastState()
    }

    func pushStep(verb: String, what: String? = nil) {
        state.withLock { s in
            var dict = ["verb": verb]
            if let what { dict["what"] = what }
            s.step = dict
        }
        broadcastState()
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
            s.step = nil
            s.nextID += 1
            var msg: [String: AnySendable] = [
                "id": .string("m-\(s.nextID)"), "by": .string("model"), "text": .string(text),
                "at": .string("2026-01-01T10:05:00Z"), "ended": .string(ended),
            ]
            if let why { msg["why"] = .string(why) }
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
                var contentType = ""
                for line in lines.dropFirst() {
                    let lower = line.lowercased()
                    if lower.hasPrefix("content-length:") {
                        contentLength = Int(line.split(separator: ":")[1].trimmingCharacters(in: .whitespaces)) ?? 0
                    } else if lower.hasPrefix("content-type:") {
                        contentType = String(line.dropFirst("content-type:".count)).trimmingCharacters(in: .whitespaces)
                    }
                }
                let bodyStart = headerEnd.upperBound
                if buf.count - bodyStart >= contentLength {
                    let body = Data(buf[bodyStart..<(bodyStart + contentLength)])
                    self.route(conn, method: method, path: path, contentType: contentType, body: body)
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

    private func route(_ conn: NWConnection, method: String, path: String, contentType: String, body: Data) {
        if method == "GET", path.hasPrefix("/plugin-chat/files/") {
            let fileID = String(path.dropFirst("/plugin-chat/files/".count))
            if let bytes = state.withLock({ $0.storedFiles[fileID] }) {
                sendHTTP(conn, status: "200 OK", contentType: "application/octet-stream", body: bytes)
            } else {
                sendHTTP(conn, status: "404 Not Found", contentType: "text/plain", body: Data("Not found.".utf8))
            }
            return
        }
        switch (method, path) {
        case ("GET", "/plugin-chat"):
            let delay = state.withLock { s -> Duration? in
                let d = s.delayNextGet; s.delayNextGet = nil; return d
            }
            let respond: @Sendable () -> Void = {
                if let payload = self.stateJSON() {
                    self.sendHTTP(conn, status: "200 OK", contentType: "application/json", body: payload)
                } else {
                    self.sendHTTP(conn, status: "204 No Content", contentType: nil, body: Data())
                }
            }
            if let delay {
                let ms = Int(delay / .milliseconds(1))
                queue.asyncAfter(deadline: .now() + .milliseconds(ms), execute: respond)
            } else {
                respond()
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
            if let refusal = state.withLock({ s -> String? in
                let r = s.nextSendRefusal; s.nextSendRefusal = nil; return r
            }) {
                sendHTTP(
                    conn, status: "415 Unsupported Media Type", contentType: "text/plain",
                    body: Data(refusal.utf8))
                return
            }
            let sendMode = state.withLock { s -> SendMode in
                let m = s.nextSendMode; s.nextSendMode = .normal; return m
            }
            let jsonBytes: Data
            var uploadedFiles: [(name: String, type: String, bytes: Data)] = []
            if contentType.lowercased().hasPrefix("multipart/form-data"),
                let boundaryRange = contentType.range(of: "boundary=")
            {
                let boundary = String(contentType[boundaryRange.upperBound...])
                let parts = parseMultipart(body: body, boundary: boundary)
                guard let msgPart = parts.first(where: { $0.name == "message" }) else {
                    sendHTTP(conn, status: "400 Bad Request", contentType: "text/plain", body: Data("Bad send.".utf8))
                    return
                }
                jsonBytes = msgPart.bytes
                uploadedFiles = parts.filter { $0.name == "files" }.map { ($0.filename ?? "file", $0.type, $0.bytes) }
                if sendMode == .normal { state.withLock { $0.multipartSendCount += 1 } }
            } else {
                jsonBytes = body
            }
            guard let json = (try? JSONSerialization.jsonObject(with: jsonBytes)) as? [String: Any],
                let id = json["id"] as? String, let text = json["text"] as? String
            else {
                sendHTTP(conn, status: "400 Bad Request", contentType: "text/plain", body: Data("Bad send.".utf8))
                return
            }
            state.withLock { $0.lastSendID = id }
            if sendMode == .dropBeforeAccept {
                conn.cancel()
                return
            }
            if sendMode == .holdAndDrop {
                queue.asyncAfter(deadline: .now() + .milliseconds(400)) { conn.cancel() }
                return
            }
            if sendMode == .holdReplyingWithoutMessage {
                state.withLock { s in
                    s.isReplying = true
                    s.heldSendCount += 1
                }
                broadcastState()
                queue.asyncAfter(deadline: .now() + .milliseconds(400)) { conn.cancel() }
                return
            }
            let again = json["again"] as? String
            let accepted: Bool = state.withLock { s in
                if s.seenSendIDs.contains(id) { return true }
                if s.isReplying || s.deletion != nil { return false }
                s.seenSendIDs.insert(id)
                s.lastAgainID = again
                var fileDicts: [[String: AnySendable]] = []
                for f in uploadedFiles {
                    s.nextID += 1
                    let fid = "file-\(s.nextID)"
                    s.storedFiles[fid] = f.bytes
                    fileDicts.append([
                        "id": .string(fid), "name": .string(f.name),
                        "type": .string(f.type), "size": .int(f.bytes.count),
                    ])
                }
                var msg: [String: AnySendable] = [
                    "id": .string(id), "by": .string("owner"), "text": .string(text),
                    "at": .string("2026-01-01T10:04:00Z"), "ended": .string("done"),
                ]
                if !fileDicts.isEmpty { msg["files"] = .array(fileDicts) }
                s.messages.append(msg)
                s.isReplying = true
                return true
            }
            if sendMode == .acceptThenDrop {
                conn.cancel()
                return
            }
            if sendMode == .holdAfterAccept {
                state.withLock { $0.heldSendCount += 1 }
                queue.asyncAfter(deadline: .now() + .milliseconds(400)) { conn.cancel() }
                return
            }
            if sendMode == .broadcastThenDropPost {
                broadcastState()
                queue.asyncAfter(deadline: .now() + .milliseconds(120)) { conn.cancel() }
                return
            }
            if accepted {
                sendHTTP(conn, status: "202 Accepted", contentType: nil, body: Data())
                broadcastState()
            } else {
                sendHTTP(conn, status: "409 Conflict", contentType: "text/plain", body: Data("Still replying.".utf8))
            }
        case ("POST", "/plugin-chat/stop"):
            state.withLock { s in
                s.stopCount += 1
                if s.isReplying {
                    s.isReplying = false
                    s.step = nil
                    if !s.messages.isEmpty {
                        s.nextID += 1
                        s.messages.append([
                            "id": .string("m-\(s.nextID)"), "by": .string("model"), "text": .string(""),
                            "at": .string("2026-01-01T10:05:00Z"), "ended": .string("stopped"),
                        ])
                    }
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
            let modelDict = s.model.mapValues(\.jsonValue)
            var dict: [String: Any] = [
                "name": "Side chat",
                "model": modelDict,
                "models": [modelDict],
                "switches": s.switches,
                "messages": s.messages.map { $0.mapValues(\.jsonValue) },
                "isReplying": s.isReplying,
            ]
            dict["step"] = s.step ?? NSNull()
            dict["deletion"] = s.deletion ?? NSNull()
            dict["unavailable"] = s.unavailable ?? NSNull()
            return try? JSONSerialization.data(withJSONObject: dict)
        }
    }

    private func parseMultipart(body: Data, boundary: String) -> [(
        name: String, filename: String?, type: String, bytes: Data
    )] {
        let delimiter = Data("--\(boundary)".utf8)
        let crlfcrlf = Data("\r\n\r\n".utf8)
        var results: [(String, String?, String, Data)] = []
        var cursor = body.startIndex
        while let start = body.range(of: delimiter, in: cursor..<body.endIndex) {
            let after = start.upperBound
            if body[after...].starts(with: Data("--".utf8)) { break }
            let partStart = body[after...].starts(with: Data("\r\n".utf8)) ? after + 2 : after
            guard let next = body.range(of: delimiter, in: partStart..<body.endIndex) else { break }
            let partEnd =
                next.lowerBound >= 2 && body[(next.lowerBound - 2)..<next.lowerBound] == Data("\r\n".utf8)
                ? next.lowerBound - 2 : next.lowerBound
            let part = body[partStart..<partEnd]
            if let sep = part.range(of: crlfcrlf) {
                let headerStr = String(bytes: part[..<sep.lowerBound], encoding: .utf8) ?? ""
                let data = Data(part[sep.upperBound...])
                var name = ""
                var filename: String?
                var type = "application/octet-stream"
                for line in headerStr.split(separator: "\r\n") {
                    let lower = line.lowercased()
                    if lower.hasPrefix("content-disposition:") {
                        if let n = extractParam("name", from: String(line)) { name = n }
                        filename = extractParam("filename", from: String(line))
                    } else if lower.hasPrefix("content-type:") {
                        type = String(line.dropFirst("content-type:".count)).trimmingCharacters(in: .whitespaces)
                    }
                }
                results.append((name, filename, type, data))
            }
            cursor = next.lowerBound
        }
        return results
    }

    private func extractParam(_ key: String, from header: String) -> String? {
        guard let r = header.range(of: "\(key)=\"") else { return nil }
        let rest = header[r.upperBound...]
        guard let end = rest.firstIndex(of: "\"") else { return nil }
        return String(rest[..<end])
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
