import Foundation
import LifeWire

/// Only the open page holds this projection. No feed, local history or outbox.
public struct PluginChat: Decodable, Equatable, Sendable {
    public struct Model: Decodable, Identifiable, Equatable, Sendable {
        public let id: String
        public let name: String
        public let detail: String?
        public let variant: String?
        public let family: String
        public let takesPictures: Bool

        public init(
            id: String, name: String, detail: String? = nil, variant: String? = nil,
            family: String? = nil, takesPictures: Bool = true
        ) {
            self.id = id
            self.name = name
            self.detail = detail
            self.variant = variant
            self.family = family ?? id
            self.takesPictures = takesPictures
        }

        private enum CodingKeys: String, CodingKey {
            case id, name, detail, variant, family, takesPictures
        }

        public init(from decoder: any Decoder) throws {
            let values = try decoder.container(keyedBy: CodingKeys.self)
            id = try values.decode(String.self, forKey: .id)
            name = try values.decode(String.self, forKey: .name)
            detail = try values.decodeIfPresent(String.self, forKey: .detail)
            variant = try values.decodeIfPresent(String.self, forKey: .variant)
            family = try values.decodeIfPresent(String.self, forKey: .family) ?? id
            takesPictures = try values.decodeIfPresent(Bool.self, forKey: .takesPictures) ?? true
        }

        /// Quiet detail for the header pill: `detail`, plus `variant` when one is active.
        public var pillDetail: String? {
            let parts = [detail, variant]
                .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
                .filter { !$0.isEmpty }
            return parts.isEmpty ? nil : parts.joined(separator: " · ")
        }

        /// Spoken by VoiceOver: name and detail, never a raw id.
        public var voiceOverLabel: String {
            if let pillDetail { return "\(name), \(pillDetail)" }
            return name
        }

        /// Row label in the model menu's variants section ("Standard" when none).
        public var variantLabel: String {
            let trimmed = variant?.trimmingCharacters(in: .whitespacesAndNewlines)
            return (trimmed?.isEmpty == false ? trimmed : nil) ?? "Standard"
        }
    }

    public struct ModelFamily: Identifiable, Equatable, Sendable {
        public var id: String { family }
        public let family: String
        public let title: String
        public let subtitle: String?
        public let targetID: String
    }

    public struct Step: Decodable, Equatable, Sendable {
        public let verb: String
        public let what: String?

        public init(verb: String, what: String? = nil) {
            self.verb = verb
            self.what = what
        }
    }

    /// What is left with the plugin's host, in Life's words.
    public struct Budget: Decodable, Equatable, Sendable {
        /// 0 to 1.
        public let fraction: Double
        public let text: String
    }

    public struct Switches: Codable, Equatable, Sendable {
        public var continueConversation: Bool
        public var knowsSituation: Bool {
            didSet { if accessToLife { knowsSituation = true } }
        }
        public var accessToLife: Bool {
            didSet { if accessToLife { knowsSituation = true } }
        }
        /// It gets nothing of Life's: no recent conversation, situation or lookup.
        public var isApart: Bool { !continueConversation && !knowsSituation && !accessToLife }
    }

    public struct Message: Decodable, Identifiable, Equatable, Sendable {
        public let id, by, text, at, ended: String
        public let why: String?
        public let files: [ThreadFile]?
    }

    public struct OutboundFile: Equatable, Sendable {
        public let url: URL
        public let name: String
        public let type: String

        public init(url: URL, name: String, type: String) {
            (self.url, self.name, self.type) = (url, name, type)
        }

        public var isImage: Bool { type.hasPrefix("image/") }
    }

    public let name: String
    public let pluginId: String?
    public let appearance: IntegrationAppearance?
    public let model: Model
    public let models: [Model]
    public var switches: Switches
    public let messages: [Message]
    public let isReplying: Bool
    public let step: Step?
    public let budget: Budget?
    public let deletion, unavailable: String?

    public var asksBeforeLeaving: Bool { deletion == nil && (!messages.isEmpty || isReplying) }
    public var canSend: Bool { deletion == nil && unavailable == nil && !isReplying }
    public var composerPrompt: String { "Message or hold to talk" }

    /// One menu row per `family` in list order, keeping the active model's id for the chosen family.
    public var modelFamilies: [ModelFamily] {
        var order: [String] = []
        var grouped: [String: [Model]] = [:]
        for entry in models {
            if grouped[entry.family] == nil { order.append(entry.family) }
            grouped[entry.family, default: []].append(entry)
        }
        return order.compactMap { family in
            guard let entries = grouped[family], let first = entries.first else { return nil }
            let rep = entries.first { $0.variant == nil } ?? first
            let detail = rep.detail?.trimmingCharacters(in: .whitespacesAndNewlines)
            let parts = [
                detail?.isEmpty == false ? detail : nil,
                rep.takesPictures ? nil : "No pictures",
            ].compactMap(\.self)
            let targetID = family == model.family ? model.id : rep.id
            return ModelFamily(
                family: family,
                title: rep.name,
                subtitle: parts.isEmpty ? nil : parts.joined(separator: " · "),
                targetID: targetID
            )
        }
    }

    /// Variants available for the currently selected model's family.
    public var selectedFamilyVariants: [Model] {
        models.filter { $0.family == model.family }
    }

    public var retryMessage: Message? {
        guard canSend, let last = messages.last, last.by == "model",
            last.ended == "failed" || last.ended == "stopped"
        else { return nil }
        return messages.last { $0.by == "owner" }
    }

    public var retryText: String? { retryMessage?.text }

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
        case send(
            id: UUID, text: String, model: String, switches: Switches,
            files: [OutboundFile] = [], again: String? = nil)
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
                let again: String?
            }
            switch self {
            case let .send(id, text, model, switches, _, again):
                return try JSONEncoder().encode(
                    Send(id: id, text: text, model: model, switches: switches, again: again))
            case .model(let id): return try JSONEncoder().encode(["model": id])
            case .stop, .delete: return nil
            }
        }
    }

    /// Streams one `message` JSON part and each `files` part into a temporary multipart body file.
    /// Caller deletes the returned URL once the request completes.
    public static func multipartBody(json: Data, files: [OutboundFile], boundary: String) throws -> URL {
        let output = try Uploads.newFile()
        do {
            FileManager.default.createFile(atPath: output.path, contents: nil)
            let writer = try FileHandle(forWritingTo: output)
            defer { closeHandle(writer) }
            func write(_ string: String) throws {
                try writer.write(contentsOf: Data(string.utf8))
            }
            try write("--\(boundary)\r\n")
            try write("Content-Disposition: form-data; name=\"message\"\r\n")
            try write("Content-Type: application/json\r\n\r\n")
            try writer.write(contentsOf: json)
            try write("\r\n")
            for file in files {
                let safeName = sanitizeHeaderParam(file.name, fallback: "file")
                let safeType = sanitizeHeaderValue(file.type, fallback: "application/octet-stream")
                try write("--\(boundary)\r\n")
                try write("Content-Disposition: form-data; name=\"files\"; filename=\"\(safeName)\"\r\n")
                try write("Content-Type: \(safeType)\r\n\r\n")
                let reader = try FileHandle(forReadingFrom: file.url)
                defer { closeHandle(reader) }
                while let chunk = try reader.read(upToCount: 65_536), !chunk.isEmpty {
                    try writer.write(contentsOf: chunk)
                }
                try write("\r\n")
            }
            try write("--\(boundary)--\r\n")
            return output
        } catch {
            removeTempFile(output)
            throw error
        }
    }

    internal static func removeTempFile(_ url: URL) {
        do { try FileManager.default.removeItem(at: url) } catch {}
    }

    private static func closeHandle(_ handle: FileHandle) {
        do { try handle.close() } catch {}
    }

    private static func sanitizeHeaderParam(_ value: String, fallback: String) -> String {
        let cleaned =
            value
            .replacingOccurrences(of: "\r", with: "")
            .replacingOccurrences(of: "\n", with: "")
            .replacingOccurrences(of: "\\", with: "_")
            .replacingOccurrences(of: "\"", with: "_")
        return cleaned.isEmpty ? fallback : cleaned
    }

    private static func sanitizeHeaderValue(_ value: String, fallback: String) -> String {
        let cleaned =
            value
            .replacingOccurrences(of: "\r", with: "")
            .replacingOccurrences(of: "\n", with: "")
            .trimmingCharacters(in: .whitespaces)
        return cleaned.isEmpty ? fallback : cleaned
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

    /// Downloads one side-chat attachment (`GET /plugin-chat/files/<id>`) into a temp file for the caller to move or delete.
    public func readPluginChatFile(_ id: String, for target: PairingTarget) async throws -> URL {
        let pairing = try await client.session.pairing(for: target)
        return try await client.files(
            method: "GET", path: "plugin-chat/files/\(id)", type: nil, timeout: MCPClient.fileIdleSeconds,
            of: pairing, words: { _ in "" }
        ) { request in
            var request = request
            request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
            let (file, answer) = try await client.http.download(for: request)
            if !(200..<300).contains(answer.statusCode) { PluginChat.removeTempFile(file) }
            return (file, answer)
        }
    }

    private func pluginChatRequest(_ action: PluginChat.Action?, for target: PairingTarget) async throws -> Data {
        let pairing = try await client.session.pairing(for: target)
        let path = action.map { "plugin-chat/\($0.path)" } ?? "plugin-chat"
        if case let .send(_, _, _, _, files, _) = action, !files.isEmpty {
            let json = try action?.body() ?? Data()
            let boundary = "LifeBoundary-\(UUID().uuidString)"
            let bodyFile = try PluginChat.multipartBody(json: json, files: files, boundary: boundary)
            defer { PluginChat.removeTempFile(bodyFile) }
            return try await client.files(
                method: "POST", path: path, type: "multipart/form-data; boundary=\(boundary)",
                timeout: MCPClient.fileIdleSeconds, of: pairing,
                words: { String(bytes: $0, encoding: .utf8) ?? "" }
            ) { request in
                var request = request
                request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
                return try await client.http.upload(bodyFile, as: request, sent: { _ in })
            }
        }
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
