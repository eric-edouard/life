import Foundation
import Glance
import LifeReadState
import LifeWire
import Observation

/// Whether the paired Life can be reached right now, and which pairing is active.
/// Owned by `LifeStore` and injected beside it (`View.stores(in:)`), so views that only check
/// reachability or pairing never observe the whole store.
@MainActor @Observable
internal final class LifeReachability {
    /// The Life this phone is paired with: set by a pairing, gone once Life no longer knows it.
    internal private(set) var pairedOrigin: URL?
    /// Nonsecret identifier of the active pairing (`endpoint.clientID`), distinguishing Mac Link Macs on loopback.
    internal private(set) var pairedClientID: String?
    /// Since when the newest reads have found Life out of reach.
    internal private(set) var lostSince: Date?
    /// When this phone first saw Life out of reach (`noteReach`): a path that is gone makes no read to date it.
    internal private(set) var seenOutOfReachAt: Date?

    /// How the newest settled read ended: with the path, whether Life can be reached (`whyOutOfReach`).
    /// Kept out of observation (its `asked` moves on every read); `lost` is the part a screen watches, set only when it changes.
    @ObservationIgnored private var connection = LifeConnection()
    private var lost: MCPError?
    private let path: NetworkPath
    internal let now: @Sendable () -> Date
    private let generation: PairingGeneration

    internal init(
        path: NetworkPath,
        now: @escaping @Sendable () -> Date,
        generation: PairingGeneration,
        origin: URL?,
        clientID: String?
    ) {
        self.path = path
        self.now = now
        self.generation = generation
        self.pairedOrigin = origin
        self.pairedClientID = clientID
    }

    deinit {}

    internal var isPaired: Bool { pairedOrigin != nil }
    /// The Life the phone is paired with now, as an answer decided now captures it (`PairedLife`).
    internal var pairedLife: PairedLife? {
        pairedOrigin.map {
            PairedLife(target: PairingTarget(origin: $0, clientID: pairedClientID), generation: generation.current)
        }
    }
    /// Whether the phone has a network path at all; back, the reads are made again.
    internal var hasPath: Bool { path.network != .none }
    /// Why Life cannot be reached now (no internet, or the newest read found the Mac out of reach), nil when it can.
    internal var whyOutOfReach: String? {
        _ = lost  // the observed part of `connection`
        return connection.whyNot(hasPath: hasPath)
    }
    internal var isOutOfReach: Bool { whyOutOfReach != nil }
    /// Since when Life cannot be reached, the same on every screen that says so (`OutOfReachNotice.title(since:)`, `messagingLine(since:)`).
    internal var outOfReachSince: Date? { isOutOfReach ? lostSince ?? seenOutOfReachAt : nil }
    /// Out of reach because the phone has no way out (not because the Mac does not answer).
    internal var isOffline: Bool { !hasPath || lost == .offline }
    /// Out of reach because the computer refused this phone's pairing.
    internal var isUnknownPhone: Bool { hasPath && lost == .unknownPhone }
    /// The one shared out-of-reach reason read by every surface.
    internal var reach: AskedAsk.Reach {
        if !hasPath || lost == .offline { return .offline }
        if lost == .unknownPhone { return .unknownPhone }
        if lost == .unreachable { return .computerNotAnswering }
        return .here
    }
    internal var lastAsked: Date { connection.asked }

    internal func setPairing(origin: URL?, clientID: String?) {
        pairedOrigin = origin
        pairedClientID = clientID
    }

    /// Notes a settled read's outcome; returns `true` when `lost` changed.
    internal func recordConnection<V: Sendable>(_ event: ReadState<V>.Event, asked: Date) -> Bool {
        connection.note(event, asked: asked)
        guard lost != connection.lost else { return false }
        lost = connection.lost
        lostSince = lost == nil ? nil : lostSince ?? asked
        return true
    }

    /// Dates the first sight of Life out of reach, for a path that is gone; clears it once Life is back.
    internal func noteReach() {
        seenOutOfReachAt = isOutOfReach ? seenOutOfReachAt ?? now() : nil
    }

    internal func resetConnection() {
        (connection, lost, lostSince) = (LifeConnection(), nil, nil)
    }
}
