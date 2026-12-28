import Foundation
import LifeWire

/// Only the open page holds this projection. No feed, local history or outbox.
public struct PluginChat: Decodable, Equatable, Sendable {
    public struct Model: Decodable, Identifiable, Equatable, Sendable {
        public let id, name: String
    }

    public struct Switches: Codable, Equatable, Sendable {
        public var continueConversation: Bool
        public var knowsSituation: Bool {
            didSet { if accessToLife { knowsSituation = true } }
        }
        public var accessToLife: Bool {
            didSet { if accessToLife { knowsSituation = true } }
        }
    }

    public struct Message: Decodable, Identifiable, Equatable, Sendable {
        public let id, by, text, at, ended: String
        public let why: String?
    }

    public let name: String
    public let model: Model
    public let models: [Model]
    public var switches: Switches
    public let messages: [Message]
    public let isReplying: Bool
    public let deletion, unavailable: String?

    public var asksBeforeLeaving: Bool { deletion == nil && (!messages.isEmpty || isReplying) }
    public var canSend: Bool { deletion == nil && unavailable == nil && !isReplying }
    /// Short composer prompt from the model's first word ("Example Large" -> "Message Example").
    public var composerPrompt: String {
        let first = model.name.trimmingCharacters(in: .whitespacesAndNewlines)
            .split(whereSeparator: \.isWhitespace).first
        return first.map { "Message \($0)" } ?? "Message"
    }
    public var retryText: String? {
        guard canSend, let last = messages.last, last.by == "model",
            last.ended == "failed" || last.ended == "stopped"
        else { return nil }
        return messages.last { $0.by == "owner" }?.text
    }

    public enum Event: Decodable, Sendable {
        case chat(PluginChat), reply(String)

        private enum Key: CodingKey { case chat, reply }

        public init(from decoder: any Decoder) throws {
            let values = try decoder.container(keyedBy: Key.self)
            if values.contains(.chat) {
                self = .chat(try values.decode(PluginChat.self, forKey: .chat))
            } else {
                self = .reply(try values.decode(String.self, forKey: .reply))
            }
        }
    }

    public enum Action: Sendable {
        case send(id: UUID, text: String, model: String, switches: Switches)
        case model(String), stop, delete

        var path: String {
            switch self {
            case .send: "send"
            case .model: "model"
            case .stop: "stop"
            case .delete: "delete"
            }
        }

        func body() throws -> Data? {
            struct Send: Encodable {
                let id: UUID
                let text, model: String
                let switches: Switches
            }
            switch self {
            case let .send(id, text, model, switches):
                return try JSONEncoder().encode(Send(id: id, text: text, model: model, switches: switches))
            case .model(let id): return try JSONEncoder().encode(["model": id])
            case .stop, .delete: return nil
            }
        }
    }
}

extension MCPLifeAPI {
    public func pluginChat(for target: PairingTarget) async throws -> PluginChat? {
        let data = try await pluginChatRequest(nil, for: target)
        return data.isEmpty ? nil : try JSONDecoder().decode(PluginChat.self, from: data)
    }

    public func changePluginChat(_ action: PluginChat.Action, for target: PairingTarget) async throws {
        _ = try await pluginChatRequest(action, for: target)
    }

    private func pluginChatRequest(_ action: PluginChat.Action?, for target: PairingTarget) async throws -> Data {
        let pairing = try await client.session.pairing(for: target)
        let path = action.map { "plugin-chat/\($0.path)" } ?? "plugin-chat"
        let body = try action?.body()
        return try await client.files(
            method: action == nil ? "GET" : "POST", path: path, type: body == nil ? nil : "application/json",
            timeout: 30, of: pairing, words: { String(bytes: $0, encoding: .utf8) ?? "" }
        ) { request in
            var request = request
            request.httpBody = body
            request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
            return try await client.http.data(for: request, followingRedirects: false)
        }
    }

    /// Streams NDJSON events. Returns `false` when the server answers 204 (no plugin and no kept chat).
    @discardableResult
    @preconcurrency public func streamPluginChat(
        for target: PairingTarget, receive: @MainActor @Sendable (PluginChat.Event) -> Void
    ) async throws -> Bool {
        struct StreamResult {
            let active: Bool
            let body: Data
        }
        let pairing = try await client.session.pairing(for: target)
        let result: StreamResult = try await client.files(
            method: "GET", path: "plugin-chat/stream", type: nil, timeout: 40, of: pairing,
            words: { String(bytes: $0.body, encoding: .utf8) ?? "" }
        ) { request in
            var request = request
            request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
            let (bytes, response) = try await client.http.session.bytes(for: request, delegate: NoRedirect())
            guard let http = response as? HTTPURLResponse else { throw MCPError.streamDropped }
            if http.statusCode == 204 { return (StreamResult(active: false, body: Data()), http) }
            guard http.statusCode == 200 else {
                var body = Data()
                for try await byte in bytes { body.append(byte) }
                return (StreamResult(active: false, body: body), http)
            }
            for try await line in bytes.lines where !line.isEmpty {
                try Task.checkCancellation()
                let event = try JSONDecoder().decode(PluginChat.Event.self, from: Data(line.utf8))
                await receive(event)
            }
            return (StreamResult(active: true, body: Data()), http)
        }
        return result.active
    }
}
