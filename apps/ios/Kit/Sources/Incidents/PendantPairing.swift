import CaptureTypes
import PendantProtocol

/// How pairing a pendant is going, for the pairing sheet and the onboarding alike: looking for it, pairing, paired, or
/// why it failed, in the words he reads.
public enum PendantPairing: Hashable, Sendable {
    case looking, pairing, paired, failed(String)

    /// Its phase now: given up before it paired, or another app holding it, is a failure; a first sync is paired.
    /// Paired but not caught up yet is never given up: a first sync can take long.
    public static func of(
        connection: ConnectionState, hasCaughtUp: Bool, hasGivenUp: Bool, firmwareRevision: String? = nil
    ) -> PendantPairing {
        if connection == .scanTimedOut { return .failed("No pendant found") }
        if case .busyElsewhere = connection, let revision = firmwareRevision, OmiFirmware.isTooOld(revision) {
            return .failed(firmwareTooOld(revision))
        }
        if hasGivenUp {
            switch foundCount(connection: connection, hasCaughtUp: hasCaughtUp) {
            case 0: return .failed(nothingAnswered)
            case 1: return .failed(didNotPair)
            default: break
            }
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

    public static let nothingAnswered =
        "It did not answer. Keep it close and charged, close its own app (Omi or Limitless) on every phone, then try again."
    public static let didNotPair =
        "Found one, but it did not pair. Close its own app on every phone and forget it in Settings › Bluetooth if listed. Try again looks for another one nearby."

    public static func firmwareTooOld(_ revision: String) -> String {
        "This Omi runs firmware \(revision), too old for Life. Update it in the Omi app, under Device Settings, then try again."
    }

    /// How many of the checks passed: found, paired with this phone, first sync.
    public static func foundCount(connection: ConnectionState, hasCaughtUp: Bool) -> Int {
        switch connection {
        case .ready, .resting: hasCaughtUp ? 3 : 2
        case .connecting, .discovering, .pairingPending, .disconnected, .busyElsewhere: 1
        default: 0
        }
    }
}
