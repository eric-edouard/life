import Foundation
import LifeWire

/// The gateway's status reads on this Mac (`apps/server/src/host/http/status-reads.ts`, the local port) and the key
/// that opens them.
public struct Status: Decodable, Sendable {
    public let url: String
    public let key: String

    public func readResult<T: Decodable>(_ path: String) async -> Result<T, HelperReadFailure> {
        guard let url = URL(string: url + path) else {
            HelperRead.log(URLError(.badURL)); return .failure(.unreachable)
        }
        var req = URLRequest(url: url)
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
