import Foundation
import os

/// The gateway's status reads on this Mac (`apps/server/src/host/http/status-reads.ts`, the local port) and the key
/// that opens them.
public struct Status: Decodable, Sendable {
    public let url: String
    public let key: String

    /// One read, decoded: nil while the gateway doesn't answer.
    public func read<T: Decodable>(_ path: String) async -> T? {
        guard let url = URL(string: url + path) else { return nil }
        var req = URLRequest(url: url)
        req.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
        guard let (data, res) = try? await URLSession.shared.data(for: req),
            (res as? HTTPURLResponse)?.statusCode == 200
        else { return nil }
        do {
            return try JSONDecoder.life().decode(T.self, from: data)
        } catch {
            // The gateway answered in a shape the app doesn't know: an update of one without the other.
            Logger(subsystem: "app.life.mac", category: "status").error("\(path): \(error)")
            return nil
        }
    }

    /// Every integration, in the order a user meets them: what the setup window and the menu show.
    public func integrations() async -> [Integration]? { await read("status/integrations") }

    /// One local messaging sign-in step (`POST /network/sign-in` on `LOCAL_PORT`, never `/mcp`).
    /// Uses a 900 s timeout so first-time Synapse setup (`uv venv` + `uv pip install`) and held waits never time out early.
    public func signInToNetwork(_ request: SignInRequest) async throws -> SignInReply {
        guard let endpoint = URL(string: url + "network/sign-in") else {
            throw NetworkSignInError.unreachable
        }
        var req = URLRequest(url: endpoint)
        req.httpMethod = "POST"
        req.timeoutInterval = 900
        req.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONEncoder().encode(request)
        let data: Data
        let res: URLResponse
        do {
            (data, res) = try await URLSession.shared.data(for: req)
        } catch {
            throw NetworkSignInError.unreachable
        }
        let status = (res as? HTTPURLResponse)?.statusCode ?? 0
        if status == 200 {
            return try SignInReply.parsed(data)
        }
        struct ErrorBody: Decodable { let error: String? }
        if let message = (try? JSONDecoder().decode(ErrorBody.self, from: data))?.error, !message.isEmpty {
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
            if let at = try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(s) { return at }
            return try Date.ISO8601FormatStyle().parse(s)
        }
        return d
    }
}
