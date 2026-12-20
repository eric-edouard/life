import Foundation
import LifeWire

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
    /// 900 s at their limits (`homeserverInstallStepsOf`, `host/messaging/bridges.ts`), then its own start and the
    /// bridge's; `bridges.test.ts` checks it stays above.
    public static let signInTimeout: TimeInterval = 1_800

    /// One local messaging sign-in step (`POST /network/sign-in` on `LOCAL_PORT`, never `/mcp`).
    public func signInToNetwork(_ request: SignInRequest) async throws -> SignInReply {
        guard let endpoint = URL(string: url + "network/sign-in") else {
            throw NetworkSignInError.unreachable
        }
        var req = URLRequest(url: endpoint)
        req.httpMethod = "POST"
        req.timeoutInterval = Self.signInTimeout
        req.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONEncoder().encode(request)
        let data: Data
        let res: URLResponse
        do {
            (data, res) = try await URLSession.shared.data(for: req)
        } catch {
            HelperRead.log(error)
            throw NetworkSignInError.unreachable
        }
        let status = (res as? HTTPURLResponse)?.statusCode ?? 0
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
