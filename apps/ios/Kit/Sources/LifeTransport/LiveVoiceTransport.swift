import Foundation
import LifeWire
import MacLink
import Synchronization

/// Result of `POST /live-voice/input`.
public enum LiveVoiceInputStatus: Equatable, Sendable {
    case taken
    case repeated
    case ended
}

/// Result of `POST /live-voice/screen`.
public enum LiveVoiceScreenStatus: Equatable, Sendable {
    case sent
    /// 404: older computer without `/live-voice/screen`.
    case unsupported
    /// 409: conversation has ended.
    case ended
}

/// Narrow network boundary for a live voice conversation, mockable in unit tests and Debug replay.
public protocol LiveVoiceNetwork: Sendable {
    /// `resume`: the conversation whose connection was lost. `ready` says whether the computer still held it.
    @preconcurrency func stream(
        greets: Bool,
        resume: String?,
        receive: @MainActor @Sendable @escaping (LiveVoiceEvent) -> Void
    ) async throws
    func sendInput(_ input: LiveVoiceInputRequest) async throws -> LiveVoiceInputStatus
    func sendScreen(_ screen: LiveVoiceScreenRequest) async throws -> LiveVoiceScreenStatus
    /// `byDevice`: the device's own sound ended it, not his End.
    func end(conversation: String, byDevice: Bool) async
}

/// Live network implementation backed by `MCPLifeAPI` over the paired Mac link.
public struct MCPLiveVoiceNetwork: LiveVoiceNetwork {
    private let api: MCPLifeAPI
    private let target: PairingTarget

    public init(api: MCPLifeAPI, target: PairingTarget) {
        self.api = api
        self.target = target
    }

    @preconcurrency public func stream(
        greets: Bool,
        resume: String?,
        receive: @MainActor @Sendable @escaping (LiveVoiceEvent) -> Void
    ) async throws {
        try await api.streamLiveVoice(greets: greets, resume: resume, for: target, receive: receive)
    }

    public func sendInput(_ input: LiveVoiceInputRequest) async throws -> LiveVoiceInputStatus {
        try await api.sendLiveVoiceInput(input, for: target)
    }

    public func sendScreen(_ screen: LiveVoiceScreenRequest) async throws -> LiveVoiceScreenStatus {
        try await api.sendLiveVoiceScreen(screen, for: target)
    }

    public func end(conversation: String, byDevice: Bool) async {
        do {
            try await api.endLiveVoice(conversation: conversation, byDevice: byDevice, for: target)
        } catch {
            // Best-effort end signal on teardown.
        }
    }
}

/// Remembers the last known `GET /live-voice` answer per paired Life so the composer's first frame is right.
public struct LiveVoicePresenceCache: Sendable {
    public init() {}

    public func read(for target: PairingTarget, in defaults: UserDefaults = .standard) -> LiveVoiceInfo? {
        guard let data = defaults.data(forKey: "liveVoice.presence.\(name(of: target))") else { return nil }
        do {
            return try JSONDecoder().decode(LiveVoiceInfo.self, from: data)
        } catch {
            return nil
        }
    }

    public func write(_ info: LiveVoiceInfo?, for target: PairingTarget, in defaults: UserDefaults = .standard) {
        var data: Data?
        do {
            data = try info.map { try JSONEncoder().encode($0) }
        } catch {
            data = nil
        }
        // A nil value removes the key.
        defaults.set(data, forKey: "liveVoice.presence.\(name(of: target))")
    }

    private func name(of target: PairingTarget) -> String {
        "\(target.origin.absoluteString)|\(target.clientID ?? "")"
    }
}

/// Incremental NDJSON parser for `GET /live-voice/conversation`: buffers arbitrary chunk splits by newline
/// with a strict per-line byte cap so an unterminated line can never grow without bound.
public struct LiveVoiceNDJSONParser: Sendable {
    /// 2 MiB cap per line: plenty for base64 PCM chunks, bounded against malformed streams.
    public static let defaultMaxLineBytes = 2 * 1024 * 1024

    private let maxLineBytes: Int
    private var buffer = Data()

    public init(maxLineBytes: Int = defaultMaxLineBytes) {
        self.maxLineBytes = maxLineBytes
    }

    public mutating func take(_ chunk: Data) throws -> [LiveVoiceEvent] {
        guard !chunk.isEmpty else { return [] }
        buffer.append(chunk)
        var events: [LiveVoiceEvent] = []
        while let newline = buffer.firstIndex(of: 0x0A) {
            var line = buffer[buffer.startIndex..<newline]
            if line.last == 0x0D { line = line.dropLast() }
            let nextStart = buffer.index(after: newline)
            buffer.removeSubrange(buffer.startIndex..<nextStart)
            if line.isEmpty { continue }
            guard line.count <= maxLineBytes else { throw MCPError.streamDropped }
            let event = try JSONDecoder().decode(LiveVoiceEvent.self, from: Data(line))
            if event != .unknown { events.append(event) }
        }
        guard buffer.count <= maxLineBytes else { throw MCPError.streamDropped }
        return events
    }

    public mutating func finish() throws -> [LiveVoiceEvent] {
        var line = buffer[...]
        buffer.removeAll(keepingCapacity: false)
        if line.last == 0x0D { line = line.dropLast() }
        guard !line.isEmpty else { return [] }
        guard line.count <= maxLineBytes else { throw MCPError.streamDropped }
        let event = try JSONDecoder().decode(LiveVoiceEvent.self, from: Data(line))
        return event == .unknown ? [] : [event]
    }
}

extension MCPLifeAPI {
    /// The computer says it is alive every 5 s: silent for two of those, the connection is lost.
    private static let liveVoiceStreamIdle = Duration.seconds(10)

    /// All live-voice calls require the paired Mac link; refuse before anything is sent when absent.
    private func liveVoicePairing(for target: PairingTarget) async throws -> LifeEndpoint {
        let pairing = try await client.session.pairing(for: target)
        guard pairing.macLink != nil else { throw MCPError.failed(MCPClient.macLinkRequiredReason) }
        return pairing
    }

    /// `GET /live-voice`: 204 when no live voice is ready, else `{ id, name, appearance }`.
    public func liveVoice(for target: PairingTarget) async throws -> LiveVoiceInfo? {
        let pairing = try await liveVoicePairing(for: target)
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

    /// `GET /live-voice/conversation?greets=0|1&resume=`: NDJSON stream directly over `MacLinkDialer.shared.exchange`
    /// with an idle limit so ending resets only this stream and never drops the shared link.
    /// Keeps the 401 bearer refresh; never re-issues the GET after a dropped connection.
    @preconcurrency public func streamLiveVoice(
        greets: Bool,
        resume: String? = nil,
        for target: PairingTarget,
        receive: @MainActor @Sendable @escaping (LiveVoiceEvent) -> Void
    ) async throws {
        struct StreamResult {
            let body: Data
        }
        struct Reading {
            var head: HTTPURLResponse?
            var parser = LiveVoiceNDJSONParser()
            var errorBody = Data()
            var failure: (any Error)?
        }
        let pairing = try await liveVoicePairing(for: target)
        guard let macLink = pairing.macLink else { throw MCPError.failed(MCPClient.macLinkRequiredReason) }
        var query = [URLQueryItem(name: "greets", value: greets ? "1" : "0")]
        if let resume { query.append(URLQueryItem(name: "resume", value: resume)) }
        let _: StreamResult = try await client.files(
            method: "GET", path: "live-voice/conversation", query: query, type: nil, timeout: 20, of: pairing,
            words: { String(bytes: $0.body, encoding: .utf8) ?? "" }
        ) { request in
            var request = request
            request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
            let (events, yieldEvents) = AsyncStream<LiveVoiceEvent>.makeStream()
            let consumer = Task {
                for await event in events {
                    await receive(event)
                }
            }
            let reading = Mutex(Reading())
            do {
                try await MacLinkDialer.shared.exchange(request, with: macLink, idle: Self.liveVoiceStreamIdle) {
                    head in
                    reading.withLock { $0.head = head }
                } body: { chunk in
                    let parsed = reading.withLock { state -> [LiveVoiceEvent] in
                        guard state.failure == nil else { return [] }
                        guard state.head?.statusCode == 200 else {
                            if state.errorBody.count < 64 * 1024 { state.errorBody.append(chunk) }
                            return []
                        }
                        do { return try state.parser.take(chunk) } catch {
                            state.failure = error
                            return []
                        }
                    }
                    for event in parsed { yieldEvents.yield(event) }
                }
            } catch {
                yieldEvents.finish()
                consumer.cancel()
                // Wrap as `MCPError` (never `LifeHTTP.ConnectionLost`) so `client.files` never re-issues the GET.
                throw MCPError.of(error)
            }
            let tail = reading.withLock { state -> [LiveVoiceEvent] in
                guard state.failure == nil, state.head?.statusCode == 200 else { return [] }
                do { return try state.parser.finish() } catch {
                    state.failure = error
                    return []
                }
            }
            for event in tail { yieldEvents.yield(event) }
            yieldEvents.finish()
            await consumer.value
            let (head, errorBody, failure) = reading.withLock { ($0.head, $0.errorBody, $0.failure) }
            if let failure { throw failure }
            guard let head else { throw MCPError.streamDropped }
            return (StreamResult(body: errorBody), head)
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
        let pairing = try await liveVoicePairing(for: target)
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
                guard let url = response.url ?? request.url,
                    let okResponse = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)
                else { throw MCPError.streamDropped }
                return (InputResult(status: .ended, body: data), okResponse)
            }
            if (200..<300).contains(response.statusCode) {
                let status: LiveVoiceInputStatus
                do {
                    let decoded = try JSONDecoder().decode(LiveVoiceInputResponse.self, from: data)
                    status = decoded.taken == "repeated" ? .repeated : .taken
                } catch {
                    status = .taken
                }
                return (InputResult(status: status, body: data), response)
            }
            return (InputResult(status: .ended, body: data), response)
        }
        return result.status
    }

    /// `POST /live-voice/screen`: 204 accepted, 404 unsupported (older computer), 409 ended.
    public func sendLiveVoiceScreen(
        _ request: LiveVoiceScreenRequest, for target: PairingTarget
    ) async throws -> LiveVoiceScreenStatus {
        struct ScreenResult {
            let status: LiveVoiceScreenStatus
            let body: Data
        }
        let pairing = try await liveVoicePairing(for: target)
        let encoded = try JSONEncoder().encode(request)
        let result: ScreenResult = try await client.files(
            method: "POST", path: "live-voice/screen", type: "application/json", timeout: 10, of: pairing,
            words: { String(bytes: $0.body, encoding: .utf8) ?? "" }
        ) { req in
            var req = req
            req.httpBody = encoded
            req.setValue("no-store", forHTTPHeaderField: "Cache-Control")
            let (data, response) = try await client.http.data(for: req, followingRedirects: false)
            if response.statusCode == 404 || response.statusCode == 409 {
                guard let url = response.url ?? req.url,
                    let okResponse = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)
                else { throw MCPError.streamDropped }
                let status: LiveVoiceScreenStatus = response.statusCode == 404 ? .unsupported : .ended
                return (ScreenResult(status: status, body: data), okResponse)
            }
            return (ScreenResult(status: .sent, body: data), response)
        }
        return result.status
    }

    /// `POST /live-voice/end`: 204.
    public func endLiveVoice(conversation: String, byDevice: Bool, for target: PairingTarget) async throws {
        let pairing = try await liveVoicePairing(for: target)
        var ending = ["conversation": conversation]
        if byDevice { ending["by"] = "device" }
        let body = try JSONEncoder().encode(ending)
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

    /// `POST /live-voice/key`: 204 once kept or removed (nil); refused with the provider's reason. Never sent again.
    public func changeLiveVoiceKey(_ key: String?, of provider: String, for target: PairingTarget) async throws {
        struct Change: Encodable {
            let key: String?
            let provider: String

            enum CodingKeys: String, CodingKey { case key, provider }

            func encode(to encoder: any Encoder) throws {
                var c = encoder.container(keyedBy: CodingKeys.self)
                // A key left out is not a key removed: null says it.
                try c.encode(key, forKey: .key)
                try c.encode(provider, forKey: .provider)
            }
        }
        let pairing = try await liveVoicePairing(for: target)
        let body = try JSONEncoder().encode(Change(key: key, provider: provider))
        let _: Data = try await client.files(
            method: "POST", path: "live-voice/key", type: "application/json", timeout: 20, of: pairing,
            words: { String(bytes: $0, encoding: .utf8) ?? "" }
        ) { request in
            var request = request
            request.httpBody = body
            request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
            return try await client.http.data(for: request, followingRedirects: false)
        }
    }

    /// `GET /live-voice/voices`: the voices of the live voice he talks with.
    public func liveVoiceVoices(for target: PairingTarget) async throws -> [LiveVoiceVoice] {
        let pairing = try await liveVoicePairing(for: target)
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
        let pairing = try await liveVoicePairing(for: target)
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
