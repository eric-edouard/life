import CaptureTypes

/// How pairing a pendant is going, for the pairing sheet and the onboarding alike: looking for it, pairing, paired, or
/// why it failed, in the words he reads.
public enum PendantPairing: Hashable, Sendable {
    case looking, pairing, paired, failed(String)

    /// Its phase now: given up with nothing found, or another app holding it, is a failure; a first sync is paired.
    public static func of(connection: ConnectionState, hasCaughtUp: Bool, hasGivenUp: Bool) -> PendantPairing {
        if connection == .scanTimedOut { return .failed("No pendant found") }
        if hasGivenUp && foundCount(connection: connection, hasCaughtUp: hasCaughtUp) == 0 {
            return .failed("It did not answer. Keep it close and hold its button again.")
        }
        switch connection {
        case .busyElsewhere:
            return .failed("It did not answer. Another app may hold it. Close that connection and try again.")
        case .ready, .resting:
            return hasCaughtUp ? .paired : .pairing
        case .connecting, .discovering, .pairingPending, .disconnected:
            return .pairing
        default: return .looking
        }
    }

    /// How many of the decisions passed: found, paired with this phone, first sync.
    public static func foundCount(connection: ConnectionState, hasCaughtUp: Bool) -> Int {
        switch connection {
        case .ready, .resting: hasCaughtUp ? 3 : 2
        case .connecting, .discovering, .pairingPending, .disconnected, .busyElsewhere: 1
        default: 0
        }
    }
}
