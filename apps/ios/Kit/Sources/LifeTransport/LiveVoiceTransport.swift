import Foundation
import LifeWire

/// Result of `POST /live-voice/input`.
public enum LiveVoiceInputStatus: Equatable, Sendable {
    case taken
    case repeated
    case ended
}

/// Narrow network boundary for a live voice conversation, mockable in unit tests and Debug replay.
public protocol LiveVoiceNetwork: Sendable {
    func stream(
        greets: Bool,
        receive: @MainActor @Sendable @escaping (LiveVoiceEvent) -> Void
    ) async throws
    func sendInput(_ input: LiveVoiceInputRequest) async throws -> LiveVoiceInputStatus
    func end(conversation: String) async
}

/// Live network implementation backed by `MCPLifeAPI` over the paired Mac link.
public struct MCPLiveVoiceNetwork: LiveVoiceNetwork {
    private let api: MCPLifeAPI
    private let target: PairingTarget

    public init(api: MCPLifeAPI, target: PairingTarget) {
        self.api = api
        self.target = target
    }

    public func stream(
        greets: Bool,
        receive: @MainActor @Sendable @escaping (LiveVoiceEvent) -> Void
    ) async throws {
        try await api.streamLiveVoice(greets: greets, for: target, receive: receive)
    }

    public func sendInput(_ input: LiveVoiceInputRequest) async throws -> LiveVoiceInputStatus {
        try await api.sendLiveVoiceInput(input, for: target)
    }

    public func end(conversation: String) async {
        try? await api.endLiveVoice(conversation: conversation, for: target)
    }
}

/// Remembers the last known `GET /live-voice` answer per paired Life so the composer's first frame is right.
public struct LiveVoicePresenceCache: Sendable {
    private let prefix = "liveVoice.presence."

    public init() {}

    public func read(for target: PairingTarget, in defaults: UserDefaults = .standard) -> LiveVoiceInfo? {
        guard let data = defaults.data(forKey: key(for: target)) else { return nil }
        return try? JSONDecoder().decode(LiveVoiceInfo.self, from: data)
    }

    public func write(_ info: LiveVoiceInfo?, for target: PairingTarget, in defaults: UserDefaults = .standard) {
        let storageKey = key(for: target)
        if let info, let data = try? JSONEncoder().encode(info) {
            defaults.set(data, forKey: storageKey)
        } else {
            defaults.removeObject(forKey: storageKey)
        }
    }

    private func key(for target: PairingTarget) -> String {
        "\(prefix)\(target.origin.absoluteString)|\(target.clientID ?? "")"
    }
}

extension MCPLifeAPI {
    /// `GET /live-voice`: 204 when no live voice plugin is enabled, else `{ id, name, appearance }`.
    public func liveVoice(for target: PairingTarget) async throws -> LiveVoiceInfo? {
        let pairing = try await client.session.pairing(for: target)
        let data: Data = try await client.files(
            method: "GET", path: "live-voice", type: nil, timeout: 15, of: pairing,
            words: { String(bytes: $0, encoding: .utf8) ?? "" }
        ) { request in
            var request = request
            request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
            return try await client.http.data(for: request, followingRedirects: false)
        }
        return data.isEmpty ? nil : try JSONDecoder().decode(LiveVoiceInfo.self, from: data)
    }

    /// `GET /live-voice/conversation?greets=0|1`: NDJSON stream with a 20 s idle limit.
    @preconcurrency public func streamLiveVoice(
        greets: Bool,
        for target: PairingTarget,
        receive: @MainActor @Sendable (LiveVoiceEvent) -> Void
    ) async throws {
        struct StreamResult {
            let body: Data
        }
        let pairing = try await client.session.pairing(for: target)
        let query = [URLQueryItem(name: "greets", value: greets ? "1" : "0")]
        let _: StreamResult = try await client.files(
            method: "GET", path: "live-voice/conversation", query: query, type: nil, timeout: 20, of: pairing,
            words: { String(bytes: $0.body, encoding: .utf8) ?? "" }
        ) { request in
            var request = request
            request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
            let (bytes, response) = try await client.http.session.bytes(for: request, delegate: NoRedirect())
            guard let http = response as? HTTPURLResponse else { throw MCPError.streamDropped }
            guard http.statusCode == 200 else {
                var body = Data()
                for try await byte in bytes { body.append(byte) }
                return (StreamResult(body: body), http)
            }
            for try await line in bytes.lines where !line.isEmpty {
                try Task.checkCancellation()
                let event = try JSONDecoder().decode(LiveVoiceEvent.self, from: Data(line.utf8))
                if event != .unknown {
                    await receive(event)
                }
            }
            return (StreamResult(body: Data()), http)
        }
    }

    /// `POST /live-voice/input`: 200 `{ taken }`, 409 once the conversation is over.
    public func sendLiveVoiceInput(
        _ input: LiveVoiceInputRequest, for target: PairingTarget
    ) async throws -> LiveVoiceInputStatus {
        struct InputResult {
            let status: LiveVoiceInputStatus
            let body: Data
        }
        let pairing = try await client.session.pairing(for: target)
        let encoded = try JSONEncoder().encode(input)
        let result: InputResult = try await client.files(
            method: "POST", path: "live-voice/input", type: "application/json", timeout: 15, of: pairing,
            words: { String(bytes: $0.body, encoding: .utf8) ?? "" }
        ) { request in
            var request = request
            request.httpBody = encoded
            request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
            let (data, response) = try await client.http.data(for: request, followingRedirects: false)
            if response.statusCode == 409 {
                // Treat 409 as a clean terminal status rather than an error thrown by `client.files`.
                let okResponse = HTTPURLResponse(
                    url: response.url ?? request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
                return (InputResult(status: .ended, body: data), okResponse)
            }
            if (200..<300).contains(response.statusCode) {
                let decoded = try? JSONDecoder().decode(LiveVoiceInputResponse.self, from: data)
                let status: LiveVoiceInputStatus = decoded?.taken == "repeated" ? .repeated : .taken
                return (InputResult(status: status, body: data), response)
            }
            return (InputResult(status: .ended, body: data), response)
        }
        return result.status
    }

    /// `POST /live-voice/end`: 204.
    public func endLiveVoice(conversation: String, for target: PairingTarget) async throws {
        let pairing = try await client.session.pairing(for: target)
        let body = try JSONEncoder().encode(["conversation": conversation])
        let _: Data = try await client.files(
            method: "POST", path: "live-voice/end", type: "application/json", timeout: 10, of: pairing,
            words: { String(bytes: $0, encoding: .utf8) ?? "" }
        ) { request in
            var request = request
            request.httpBody = body
            request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
            return try await client.http.data(for: request, followingRedirects: false)
        }
    }

    /// `GET /live-voice/voices`: available voices for the enabled live voice plugin.
    public func liveVoiceVoices(for target: PairingTarget) async throws -> [LiveVoiceVoice] {
        let pairing = try await client.session.pairing(for: target)
        let data: Data = try await client.files(
            method: "GET", path: "live-voice/voices", type: nil, timeout: 20, of: pairing,
            words: { String(bytes: $0, encoding: .utf8) ?? "" }
        ) { request in
            var request = request
            request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
            return try await client.http.data(for: request, followingRedirects: false)
        }
        return try JSONDecoder().decode(LiveVoiceVoicesResponse.self, from: data).voices
    }

    /// `GET /live-voice/voices/:id/sample`: WAV audio bytes for one voice.
    public func liveVoiceSample(voiceId: String, for target: PairingTarget) async throws -> Data {
        let pairing = try await client.session.pairing(for: target)
        let escaped = voiceId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? voiceId
        return try await client.files(
            method: "GET", path: "live-voice/voices/\(escaped)/sample", type: nil, timeout: 30, of: pairing,
            words: { String(bytes: $0, encoding: .utf8) ?? "" }
        ) { request in
            var request = request
            request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
            return try await client.http.data(for: request, followingRedirects: false)
        }
    }
}
