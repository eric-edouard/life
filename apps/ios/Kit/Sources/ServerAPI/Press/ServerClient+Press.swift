import Foundation
import LifeWire
import Wire

extension ServerClient {
    /// `maySend` is asked again right before the sound leaves, on each try: signing in may take seconds, in which he can pause.
    @preconcurrency
    public func pressTurns(
        _ ogg: Data, from: Date, to: Date, maySend: @Sendable () -> Bool
    ) async throws -> [MainSessionRequest.Press.Turn] {
        struct Hearing: Decodable { let turns: [MainSessionRequest.Press.Turn] }
        var request = try request("dictation/press", method: "POST")
        request.url?.append(queryItems: [
            URLQueryItem(name: "from", value: from.formatted(.wire)),
            URLQueryItem(name: "to", value: to.formatted(.wire)),
        ])
        request.setValue("audio/ogg", forHTTPHeaderField: "Content-Type")
        request.timeoutInterval = 30
        let answer = try await reporting {
            let (data, response) = try await authorized(request) { signed in
                guard maySend() else { throw CancellationError() }
                return try await session.upload(for: signed, from: ogg)
            }
            return try Self.check(data, response)
        }
        return try decode(Hearing.self, answer).turns
    }
}
