@testable import LifeTransport
import Foundation
import MacLink
import Synchronization
import Testing

@testable import ServerAPI

/// A stored voice address for another computer cannot use this computer's grant, even at the same origin.
@Test func aLifePairingWithAnotherMacsKeyHoldsVoiceRequests() async throws {
    let host = newHost()
    let lifeMac = try #require(
        MacLinkAddress(mac: String(repeating: "a1", count: 32), relay: "https://relay.example./"))
    let voiceMac = try #require(
        MacLinkAddress(mac: String(repeating: "b2", count: 32), relay: "https://relay.example./"))
    let seen = Mutex<[MacLinkAddress?]>([])
    let session = Stub.session(host: host) { request in
        seen.withLock { $0.append(request.macLink) }
        if request.url.path.hasSuffix("/token") { return tokenReply(access: "access-2") }
        return .json(request.url.path.hasSuffix("/mcp") ? resultMessage("{}") : "{}")
    }
    let held = credentials(host: host, expiresIn: 0)
    let endpoint = held.endpoint
    let grant = LifeSession(
            store: MemoryStore(
                LifeCredentials(
                    endpoint: LifeEndpoint(
                        origin: endpoint.origin, clientID: endpoint.clientID, tokenEndpoint: endpoint.tokenEndpoint,
                        resource: endpoint.resource, macLink: lifeMac),
                    tokens: held.tokens)),
            oauth: LifeOAuth(session: session, now: { epoch }), now: { epoch })
    let life = MCPClient(session: grant, urlSession: session)
    let server = testURL("https://\(host)/voice")
    let other = ServerClient.pinned(.init(server: server, macLink: voiceMac), session: session, life: grant)
    await #expect(throws: ServerClient.ClientError.notPaired) { try await other.send(other.request("switches")) }
    #expect(seen.withLock { $0.isEmpty })
    let voice = ServerClient.pinned(.init(server: server, macLink: lifeMac), session: session, life: grant)
    _ = try await voice.send(voice.request("switches"))
    _ = try await life.call("read_pending_owner_requests")
    #expect(seen.withLock { $0 } == [lifeMac, lifeMac, lifeMac])
}
