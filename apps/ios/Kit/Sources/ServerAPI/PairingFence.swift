import Foundation
import LifeTransport
import MacLink
import Synchronization

/// The phone's pairing generation for the Voice server: every client it hands out is pinned to one pairing and refuses
/// each request once the pairing changed (`advance`), so nothing started under the old pairing reaches the new server or
/// lands from the old one.
public final class PairingFence: Sendable {
    private let generation = Mutex(0)

    private let life: LifeSession?
    public init(life: LifeSession? = nil) { self.life = life }

    /// A new pairing: every client handed out before refuses from now on.
    public func advance() { generation.withLock { $0 += 1 } }

    /// `pairing`'s client, current until the next `advance`; nil when not paired.
    public func client(
        _ pairing: ServerClient.PinnedPairing?, session: URLSession = MacLinkURLProtocol.makeURLSession(),
        heard: @escaping @Sendable ((any Error)?, Date) -> Void = { _, _ in }
    ) -> ServerClient? {
        guard let pairing else { return nil }
        let current = generation.withLock { $0 }
        return .pinned(
            pairing, session: session, life: life, isCurrent: { [self] in generation.withLock { $0 } == current },
            heard: heard)
    }
}
