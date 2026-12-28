import Foundation
import LifeTransport
import MacLink

extension Pairing {
    /// The Keychain did not take the token.
    public struct NotKept: Error, Equatable {
        public init() { /* constructed when Keychain refuses credentials */  }
    }

    /// Keeps this pairing only once the server it names accepts its token: one authed read (the owner's switches, a few
    /// bytes where the feed from the start is not). A refused or unreachable
    /// candidate throws with its reason and `keep` is never called, so the pairing in use stays.
    public func pair(life: LifeSession, session: URLSession = MacLinkURLProtocol.makeURLSession(), keep: @Sendable (Pairing) -> Bool)
        async throws
    {
        let client = ServerClient(server: { server }, session: session, token: { nil }, macLink: { macLink }, life: life)
        var request = try client.request("switches")
        request.timeoutInterval = 15
        _ = try await client.send(request)
        guard keep(self) else { throw NotKept() }
    }
}
