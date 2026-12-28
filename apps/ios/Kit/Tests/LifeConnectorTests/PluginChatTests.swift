import Foundation
@testable import LifeTransport
import LifeWire
import Testing

struct PluginChatTests {
    private func state(messages: String = "", flags: String = "") throws -> PluginChat {
        let json = """
            {"chat":{"name":"Side chat","model":{"id":"example-large","name":"Example Large"},"models":[],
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
}
