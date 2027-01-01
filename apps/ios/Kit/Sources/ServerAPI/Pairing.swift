import Foundation
import LifeTransport
import MacLink

extension Pairing {
    /// The app could not save the voice endpoint.
    public struct NotKept: Error, Equatable {
        public init() { /* constructed when keep fails */  }
    }

    /// The host may still be starting voice after accepting the phone. Repeat only the switches read.
    public func pair(
        life: LifeSession,
        session: URLSession = MacLinkURLProtocol.makeURLSession(),
        sleep: @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) },
        keep: @Sendable (Pairing) -> Bool
    )
        async throws
    {
        let client = ServerClient(
            server: { server }, session: session, token: { nil }, macLink: { macLink }, life: life)
        var request = try client.request("switches")
        request.timeoutInterval = 15
        try Task.checkCancellation()
        do {
            _ = try await client.send(request)
        } catch {
            guard Self.isTransientProbeFailure(error) else { throw error }
            try await sleep(.seconds(1))
            try Task.checkCancellation()
            _ = try await client.send(request)
        }
        try Task.checkCancellation()
        guard keep(self) else { throw NotKept() }
    }

    private static func isTransientProbeFailure(_ error: any Error) -> Bool {
        if case ServerClient.ClientError.server(let status, _, _) = error {
            return [502, 503, 504, 530].contains(status)
        }
        if let urlError = error as? URLError {
            return urlError.code == .timedOut
        }
        return false
    }
}
