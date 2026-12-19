import CaptureTypes
import PendantProtocol

/// How pairing a pendant is going, for the pairing sheet and the onboarding alike: looking for it, pairing, paired, or
/// why it failed, in the words he reads.
public enum PendantPairing: Hashable, Sendable {
    case looking, pairing, paired, failed(String)
    /// Several heard while pairing a new one: he picks his, closest first. Never given up: it waits for him.
    case choosing([DiscoveredPendant])

    /// Its phase now: given up before it paired, or another app holding it, is a failure; a first sync is paired.
    /// Paired but not caught up yet is never given up: a first sync can take long.
    public static func of(
        connection: ConnectionState, hasCaughtUp: Bool, hasGivenUp: Bool, firmwareRevision: String? = nil
    ) -> PendantPairing {
        if let failure = Failure.of(
            connection: connection, hasCaughtUp: hasCaughtUp, hasGivenUp: hasGivenUp,
            firmwareRevision: firmwareRevision)
        {
            return .failed(failure == .firmwareTooOld ? firmwareTooOld(firmwareRevision ?? "") : failure.words)
        }
        switch connection {
        case .choosing(let heard):
            return .choosing(heard)
        case .ready, .resting:
            return hasCaughtUp ? .paired : .pairing
        case .connecting, .discovering, .pairingPending, .disconnected:
            return .pairing
        default: return .looking
        }
    }

    /// Why it failed, by class: its raw value is developer reporting's `reason` (`pendant_pairing_failed`).
    public enum Failure: String, Sendable {
        case scanTimedOut = "scan_timed_out"
        case nothingAnswered = "nothing_answered"
        case didNotPair = "did_not_pair"
        case busyElsewhere = "busy_elsewhere"
        case firmwareTooOld = "firmware_too_old"

        public static func of(
            connection: ConnectionState, hasCaughtUp: Bool, hasGivenUp: Bool, firmwareRevision: String? = nil
        ) -> Failure? {
            if connection == .scanTimedOut { return .scanTimedOut }
            if case .choosing = connection { return nil }
            // An Omi too old to answer looks held by another app: its firmware says why.
            if case .busyElsewhere = connection, let revision = firmwareRevision, OmiFirmware.isTooOld(revision) {
                return .firmwareTooOld
            }
            if hasGivenUp {
                switch foundCount(connection: connection, hasCaughtUp: hasCaughtUp) {
                case 0: return .nothingAnswered
                case 1: return .didNotPair
                default: break
                }
            }
            if case .busyElsewhere = connection { return .busyElsewhere }
            return nil
        }

        /// What he reads; a firmware too old names its revision (`PendantPairing.firmwareTooOld`).
        public var words: String {
            switch self {
            case .scanTimedOut: "No pendant found"
            case .nothingAnswered: PendantPairing.nothingAnswered
            case .didNotPair: PendantPairing.didNotPair
            case .busyElsewhere: "It did not answer. Another app may hold it. Close that connection and try again."
            case .firmwareTooOld: "This Omi’s firmware is too old for Life. Update it in the Omi app, then try again."
            }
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
