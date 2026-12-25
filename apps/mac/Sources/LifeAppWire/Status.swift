import Foundation
import LifeWire

/// Disk-derived on-demand semantic search model download status (`GET /status/embedder`).
public struct EmbedderModelStatus: Decodable, Equatable, Sendable {
    public enum State: String, Decodable, Equatable, Sendable {
        case disabled, downloading, pending, ready
    }

    public let state: State
    public let downloadedBytes: Int64
    public let totalBytes: Int64

    public init(state: State, downloadedBytes: Int64, totalBytes: Int64) {
        self.state = state
        self.downloadedBytes = downloadedBytes
        self.totalBytes = totalBytes
    }

    public var fraction: Double {
        guard totalBytes > 0 else { return 0 }
        return min(1, max(0, Double(downloadedBytes) / Double(totalBytes)))
    }
}

/// The gateway's status reads on this Mac (`apps/server/src/host/http/status-reads.ts`, the local port) and the key
/// that opens them.
public struct Status: Decodable, Sendable {
    public let url: String
    public let key: String

    /// Bounded local HTTP timeout for short status reads and mutations (avoids 60 s silent stalls on restarting gateways).
    public static let localTimeout: TimeInterval = 10

    public func readResult<T: Decodable>(
        _ path: String, timeout: TimeInterval = localTimeout
    ) async -> Result<T, HelperReadFailure> {
        guard let url = URL(string: url + path) else {
            HelperRead.log(URLError(.badURL)); return .failure(.unreachable)
        }
        var req = URLRequest(url: url)
        req.timeoutInterval = timeout
        req.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
        let data: Data
        let response: URLResponse
        do { (data, response) = try await URLSession.shared.data(for: req) } catch {
            HelperRead.log(error); return .failure(.unreachable)
        }
        guard let status = (response as? HTTPURLResponse)?.statusCode else {
            HelperRead.log(URLError(.badServerResponse)); return .failure(.unreachable)
        }
        guard status == 200 else { HelperRead.log(HelperReadFailure.http(status)); return .failure(.http(status)) }
        do { return .success(try HelperRead.decode(T.self, from: data)) } catch { return .failure(.decode) }
    }

    public func integrations() async -> Result<[Integration], HelperReadFailure> {
        await readResult("status/integrations")
    }

    public func embedderModel() async -> Result<EmbedderModelStatus, HelperReadFailure> {
        await readResult("status/embedder")
    }

    public static let settingsSaveFallbackError = "Life couldn’t save this setting. Try again."

    /// Reads Life's full settings catalog and current values (`GET /status/settings`).
    public func settings() async -> Result<SettingsView, HelperReadFailure> {
        await readResult("status/settings")
    }

    /// Writes setting changes (`POST /status/settings`), returning `nil` on HTTP 200 or a user-facing refusal/error
    /// message.
    public func changeSettings(_ changes: [SettingChangeRequest.Change], confirmed: Bool) async -> String? {
        guard let endpoint = URL(string: url + "status/settings") else {
            HelperRead.log(URLError(.badURL))
            return HelperReadFailure.unreachable.reason
        }
        var req = URLRequest(url: endpoint)
        req.httpMethod = "POST"
        req.timeoutInterval = Self.localTimeout
        req.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        do {
            req.httpBody = try JSONEncoder().encode(SettingChangeRequest(changes: changes, confirmed: confirmed))
        } catch {
            HelperRead.log(error)
            return Self.settingsSaveFallbackError
        }
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await URLSession.shared.data(for: req)
        } catch {
            HelperRead.log(error)
            return HelperReadFailure.unreachable.reason
        }
        guard let status = (response as? HTTPURLResponse)?.statusCode else {
            HelperRead.log(URLError(.badServerResponse))
            return HelperReadFailure.unreachable.reason
        }
        if status == 200 { return nil }
        if status == 400 { return Self.decodeSettingsError(from: data) }
        HelperRead.log(HelperReadFailure.http(status))
        return Self.settingsSaveFallbackError
    }

    /// Decodes a `400 { "error": "..." }` body from `POST /status/settings`, falling back to a plain failure message.
    public static func decodeSettingsError(from data: Data) -> String {
        struct ErrorBody: Decodable { let error: String? }
        let body: ErrorBody
        do {
            body = try HelperRead.decode(ErrorBody.self, from: data)
        } catch {
            return settingsSaveFallbackError
        }
        guard let message = body.error?.trimmingCharacters(in: .whitespacesAndNewlines),
            !message.isEmpty
        else {
            return settingsSaveFallbackError
        }
        return message
    }

    /// Toggles on-demand semantic search download (`POST /status/embedder`, routed through `settings-gate.ts` with `by: "tap"`).
    public func setSemanticModel(enabled: Bool) async -> Result<EmbedderModelStatus, HelperReadFailure> {
        guard let endpoint = URL(string: url + "status/embedder") else {
            HelperRead.log(URLError(.badURL))
            return .failure(.unreachable)
        }
        var req = URLRequest(url: endpoint)
        req.httpMethod = "POST"
        req.timeoutInterval = Self.localTimeout
        req.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        do {
            req.httpBody = try JSONEncoder().encode(["enabled": enabled])
        } catch {
            HelperRead.log(error)
            return .failure(.decode)
        }
        let data: Data
        let response: URLResponse
        do { (data, response) = try await URLSession.shared.data(for: req) } catch {
            HelperRead.log(error)
            return .failure(.unreachable)
        }
        guard let status = (response as? HTTPURLResponse)?.statusCode else {
            HelperRead.log(URLError(.badServerResponse))
            return .failure(.unreachable)
        }
        guard status == 200 else { HelperRead.log(HelperReadFailure.http(status)); return .failure(.http(status)) }
        do { return .success(try HelperRead.decode(EmbedderModelStatus.self, from: data)) } catch {
            return .failure(.decode)
        }
    }

    /// Reads active menu-bar handoffs (`GET /status/handoffs`). Pass `after` and `waitMs` to long-poll for changes.
    public func handoffs(after: String? = nil, waitMs: Int = 0) async -> Result<
        ComputerHandoffsReply, HelperReadFailure
    > {
        var query: [String] = []
        if let after, !after.isEmpty { query.append("after=\(after)") }
        if waitMs > 0 { query.append("wait=\(waitMs)") }
        let suffix = query.isEmpty ? "" : "?\(query.joined(separator: "&"))"
        let timeout = max(Self.localTimeout, TimeInterval(waitMs) / 1000 + Self.localTimeout)
        return await readResult("status/handoffs\(suffix)", timeout: timeout)
    }

    /// Acknowledges that Life's menu bar holds these handed-off steps (`POST /status/handoffs/ack`).
    public func acknowledgeHandoffs(_ ids: [String]) async -> Bool {
        guard !ids.isEmpty else { return true }
        return await postLocal("status/handoffs/ack", body: ["ids": ids])
    }

    /// Opens a handed-off step ONLY when the owner clicks it in Life's menu bar (`POST /status/handoffs/open`).
    public func openHandoff(_ id: String) async -> Bool {
        await postLocal("status/handoffs/open", body: ["id": id])
    }

    /// Dismisses a handed-off step from Life's menu bar (`POST /status/handoffs/dismiss`).
    public func dismissHandoff(_ id: String) async -> Bool {
        await postLocal("status/handoffs/dismiss", body: ["id": id])
    }

    private func postLocal<Body: Encodable>(_ path: String, body: Body) async -> Bool {
        guard let endpoint = URL(string: url + path) else {
            HelperRead.log(URLError(.badURL))
            return false
        }
        var req = URLRequest(url: endpoint)
        req.httpMethod = "POST"
        req.timeoutInterval = Self.localTimeout
        req.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        do {
            req.httpBody = try JSONEncoder().encode(body)
        } catch {
            HelperRead.log(error)
            return false
        }
        let response: URLResponse
        do {
            (_, response) = try await URLSession.shared.data(for: req)
        } catch {
            HelperRead.log(error)
            return false
        }
        guard let status = (response as? HTTPURLResponse)?.statusCode else {
            HelperRead.log(URLError(.badServerResponse))
            return false
        }
        guard status == 200 else {
            HelperRead.log(HelperReadFailure.http(status))
            return false
        }
        return true
    }

    /// How long one sign-in step may take: safely above the homeserver's first install, whose uv steps alone may take
    /// 900 s at their limits (`homeserverInstallStepsOf`, `host/bridges/bridges.ts`), then its own start and the
    /// bridge's; `bridges.test.ts` checks it stays above.
    public static let signInTimeout: TimeInterval = 1_800

    /// Callback receiving live setup stage tokens from `/network/sign-in`.
    public typealias SignInStageHandler = @Sendable (String) -> Void

    /// One local messaging sign-in step (`POST /network/sign-in` on `LOCAL_PORT`, never `/mcp`).
    /// Streams NDJSON stage lines when the host supports them, cancelling the request cleanly when the calling Task is cancelled.
    public func signInToNetwork(
        _ request: SignInRequest,
        onStage: SignInStageHandler? = nil
    ) async throws -> SignInReply {
        guard let endpoint = URL(string: url + "network/sign-in") else {
            throw NetworkSignInError.unreachable
        }
        var req = URLRequest(url: endpoint)
        req.httpMethod = "POST"
        req.timeoutInterval = Self.signInTimeout
        req.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("application/x-ndjson, application/json", forHTTPHeaderField: "Accept")
        req.httpBody = try JSONEncoder().encode(request)
        let bytes: URLSession.AsyncBytes
        let res: URLResponse
        do {
            (bytes, res) = try await URLSession.shared.bytes(for: req)
        } catch {
            if Task.isCancelled || error is CancellationError || (error as? URLError)?.code == .cancelled {
                throw CancellationError()
            }
            HelperRead.log(error)
            throw NetworkSignInError.unreachable
        }
        let http = res as? HTTPURLResponse
        let status = http?.statusCode ?? 0
        let contentType = http?.value(forHTTPHeaderField: "Content-Type")?.lowercased() ?? ""
        if status == 200, contentType.contains("application/x-ndjson") {
            struct StreamLine: Decodable {
                let stage: String?
                let error: String?
            }
            do {
                for try await line in bytes.lines {
                    let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
                    if trimmed.isEmpty { continue }
                    let lineData = Data(trimmed.utf8)
                    let meta: StreamLine
                    do {
                        meta = try HelperRead.decode(StreamLine.self, from: lineData)
                    } catch {
                        return try SignInReply.parsed(lineData)
                    }
                    if let stage = meta.stage, !stage.isEmpty {
                        onStage?(stage)
                        continue
                    }
                    if let message = meta.error, !message.isEmpty {
                        throw NetworkSignInError.refused(message)
                    }
                    return try SignInReply.parsed(lineData)
                }
            } catch let error as NetworkSignInError {
                throw error
            } catch {
                if Task.isCancelled || error is CancellationError || (error as? URLError)?.code == .cancelled {
                    throw CancellationError()
                }
                HelperRead.log(error)
                throw NetworkSignInError.unreachable
            }
            if Task.isCancelled { throw CancellationError() }
            throw NetworkSignInError.unreachable
        }
        var data = Data()
        do {
            for try await byte in bytes { data.append(byte) }
        } catch {
            if Task.isCancelled || error is CancellationError || (error as? URLError)?.code == .cancelled {
                throw CancellationError()
            }
            HelperRead.log(error)
            throw NetworkSignInError.unreachable
        }
        if status == 200 {
            return try SignInReply.parsed(data)
        }
        struct ErrorBody: Decodable { let error: String? }
        let body: ErrorBody
        do { body = try HelperRead.decode(ErrorBody.self, from: data) } catch { throw NetworkSignInError.unreachable }
        HelperRead.log(HelperReadFailure.http(status))
        if let message = body.error, !message.isEmpty {
            throw NetworkSignInError.refused(message)
        }
        throw NetworkSignInError.unreachable
    }
}

extension JSONDecoder {
    /// Life's instants: ISO 8601, with milliseconds or without.
    public static func life() -> JSONDecoder {
        let d = JSONDecoder()
        d.dateDecodingStrategy = .custom { decoder in
            let s = try decoder.singleValueContainer().decode(String.self)
            do { return try Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(s) } catch {
                return try Date.ISO8601FormatStyle().parse(s)
            }
        }
        return d
    }
}
