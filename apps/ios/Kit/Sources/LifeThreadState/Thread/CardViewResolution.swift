import LifeWire
/// The full-screen Ask view's own state: what resolving its link or push found, and whether a read is under way.
/// `ThreadRequests` holds what the field may target on it; the door holds the order of pages.
public struct CardViewResolution: Equatable, Sendable {
    /// What the view shows. One case at a time: an ask can't be at once not found and out of reach.
    public enum Phase: Equatable, Sendable {
        /// Nothing found yet: a cached ask, else the skeleton.
        case loading
        /// The ask shown, the newest card standing in for the one opened.
        case ask(String)
        /// Not an ask: the fetched link's page (`LifeStore.links`).
        case evidence
        /// No longer waiting on him: "Already handled".
        case notFound
        case unreachable
        case failed(String)
    }

    /// What the view's entry in `ThreadRequests` becomes once a resolution lands.
    public enum OpenedAskChange: Equatable, Sendable {
        /// The ask is shown: the field targets it.
        case open(String)
        /// A fetched page that is not a card: the field targets its ref.
        case evidence(String)
        /// Settled: nothing is targeted, nothing underneath leaks through.
        case clear
        /// Not resolved yet: nothing is targeted until a retry finds it.
        case unresolve
    }

    public var phase = Phase.loading
    /// A read is under way: the retry buttons are off until it lands.
    public var isResolving = false

    public init() {}

    /// The ask shown, once resolved.
    public var ref: String? { if case .ask(let ref) = phase { ref } else { nil } }

    /// Takes `resolution` of the view opened on `link` (nil for a push), whose fetched page is `fetched`, if any;
    /// `latest` is the newest card standing in for a ref. Returns what its opened-ask entry becomes.
    public mutating func apply(
        _ resolution: LifeLinkRead.Resolution, link: String?, fetched: LifeLinkRead?, latest: (String) -> String
    ) -> OpenedAskChange? {
        switch resolution {
        case .ask(let found):
            let ref = latest(found)
            phase = .ask(ref)
            return .open(ref)
        case .fetched:
            phase = .evidence
            guard let fetched else { return .unresolve }
            if fetched.isMissing { return .clear }
            return link.map(OpenedAskChange.evidence)
        case .unreachable:
            phase = .unreachable
        case .failed(let message):
            phase = .failed(message)
        case .notFound:
            phase = .notFound
            return .clear
        case .stalePairing:
            break
        }
        return nil
    }
}
