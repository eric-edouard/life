import Foundation

extension ServerClient {
    public enum WakeModelDownload: Sendable, Equatable {
        case notFound
        case notModified
        case downloaded(data: Data, sha256: String, threshold: Float, name: String)
    }

    /// Downloads the owner's local wake-word model from the Mac (`GET /wake-model`). Returns `.notModified` when
    /// `ifNoneMatch` matches the server's SHA-256 ETag, or `.notFound` when no model is installed.
    public func downloadWakeModel(ifNoneMatch: String? = nil) async throws -> WakeModelDownload {
        try await reporting {
            guard isCurrent() else { throw CancellationError() }
            var req = try request("wake-model", method: "GET")
            if let ifNoneMatch, !ifNoneMatch.isEmpty {
                req.setValue("\"\(ifNoneMatch)\"", forHTTPHeaderField: "If-None-Match")
            }
            let (data, response) = try await authorized(req) { try await session.data(for: $0) }
            guard isCurrent() else { throw CancellationError() }
            guard let http = response as? HTTPURLResponse else { throw ClientError.notHTTP }
            switch http.statusCode {
            case 404:
                return .notFound
            case 304:
                return .notModified
            case 200:
                let etag = (http.value(forHTTPHeaderField: "ETag") ?? "")
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                    .replacingOccurrences(of: "\"", with: "")
                let threshold = Float(http.value(forHTTPHeaderField: "X-Wake-Threshold") ?? "") ?? 0.94
                let name = http.value(forHTTPHeaderField: "X-Wake-Model-Name") ?? "wake-model.onnx"
                return .downloaded(data: data, sha256: etag, threshold: threshold, name: name)
            default:
                _ = try Self.check(data, response)
                return .notFound
            }
        }
    }
}
