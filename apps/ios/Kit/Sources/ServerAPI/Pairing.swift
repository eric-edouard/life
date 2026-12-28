import Foundation
import LifeTransport
import MacLink

extension Pairing {
    /// The app could not save the voice endpoint.
    public struct NotKept: Error, Equatable {
        public init() { /* constructed when keep fails */  }
    }

    /// Probes the switches through the phone's Life session before saving the voice endpoint. A refused or unreachable
    /// candidate throws with its reason and `keep` is never called, so the pairing in use stays.
    public func pair(
        life: LifeSession, session: URLSession = MacLinkURLProtocol.makeURLSession(), keep: @Sendable (Pairing) -> Bool
    )
        async throws
    {
        let client = ServerClient(
            server: { server }, session: session, token: { nil }, macLink: { macLink }, life: life)
        var request = try client.request("switches")
        request.timeoutInterval = 15
        _ = try await client.send(request)
        guard keep(self) else { throw NotKept() }
    }
}
