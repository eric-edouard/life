import Foundation
import LifeWire
import MacLink

/// Unlocking his computer: straight on the Mac link and nowhere else, so without a link nothing is sent.
extension MCPClient {
    /// Past the 20 s the computer gives its helper to be ready.
    private static let unlockStartIdle = Duration.seconds(25)
    /// Past the 50 s the computer gives a try, whose helper ends itself after 30.
    private static let unlockFinishIdle = Duration.seconds(55)

    public func startUnlock() async throws -> UnlockStartAnswer {
        try await unlock("unlock/start", body: nil, idle: Self.unlockStartIdle)
    }

    /// `sealed` opens only in the helper that made this try's key.
    public func finishUnlock(sealed: Data) async throws -> UnlockFinishAnswer {
        try await unlock(
            "unlock/finish", body: try JSONEncoder().encode(["sealed": sealed.base64EncodedString()]),
            idle: Self.unlockFinishIdle)
    }

    private func unlock<Answer: Decodable & Sendable>(
        _ path: String, body: Data?, idle: Duration
    ) async throws -> Answer {
        let data: Data = try await files(
            method: "POST", path: path, type: body == nil ? nil : "application/json",
            timeout: Self.readTimeoutSeconds, of: try await session.pairing(), words: { (_: Data) in "" },
            exchange: { request in
                var request = request
                request.httpBody = body
                return try await Self.whole(request, idle: idle)
            })
        return try JSONDecoder().decode(Answer.self, from: data)
    }
}
