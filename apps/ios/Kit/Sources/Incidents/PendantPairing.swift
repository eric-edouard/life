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
        connection: ConnectionState, hasCaughtUp: Bool, hasGivenUp: Bool, kind: DeviceKind? = nil,
        firmwareRevision: String? = nil, modelNumber: String? = nil
    ) -> PendantPairing {
        if let failure = Failure.of(
            connection: connection, hasCaughtUp: hasCaughtUp, hasGivenUp: hasGivenUp, kind: kind,
            firmwareRevision: firmwareRevision)
        {
            return .failed(
                failure == .firmwareTooOld ? firmwareTooOld(firmwareRevision, model: modelNumber) : failure.words)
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

        /// Discovery can end at the radio's scan limit or the setup screen's own deadline.
        public var missedScan: Bool { self == .scanTimedOut || self == .nothingAnswered }

        public func setupHelp(for kind: DeviceKind) -> String? {
            guard missedScan, kind == .omi else { return nil }
            return "No Omi found. Steady red or blinking slowly? Charge it beside this phone and scan again. "
                + "Blue? Disconnect it from the other app or phone first."
        }

        public static func of(
            connection: ConnectionState, hasCaughtUp: Bool, hasGivenUp: Bool, kind: DeviceKind? = nil,
            firmwareRevision: String? = nil
        ) -> Failure? {
            if connection == .scanTimedOut { return .scanTimedOut }
            if case .choosing = connection { return nil }
            // The firmware gate lets go of an Omi too old to drain the way it lets go of one another app holds.
            if case .busyElsewhere = connection, isFirmwareTooOld(kind: kind, firmwareRevision: firmwareRevision) {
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
            case .firmwareTooOld: PendantPairing.firmwareTooOld(nil)
            }
        }
    }

    public static let nothingAnswered =
        "It did not answer. Keep it close and charged, close its own app (Omi or Limitless) on every phone, then try again."
    public static let didNotPair =
        "Found one, but it did not pair. Close its own app on every phone and forget it in Settings › Bluetooth if listed. Try again looks for another one nearby."

    /// Why the firmware gate let go: its revision, or that it could not be read. One Life's update takes
    /// (`OmiFirmwareUpdate.isUpdatable`) is to be updated, its card beside; any other can't be used.
    public static func firmwareTooOld(_ revision: String?, model: String? = nil) -> String {
        guard let revision else {
            return "Life couldn’t read this Omi’s firmware version. Its firmware is too old for Life. " + updateFirmware
        }
        guard OmiFirmwareUpdate.isUpdatable(model: model, revision: revision) else {
            return "This Omi runs firmware \(revision). " + cantUpdate
        }
        return "This Omi runs firmware \(revision). Its firmware is too old for Life. " + updateFirmware
    }

    public static let cantUpdate = "Life can’t use or update this Omi’s firmware."

    public static let updateFirmware = "Update it, then try again."

    /// On `.busyElsewhere`, whether the firmware gate (`DrainCoordinator`) let go of it: every Omi drained passed the
    /// gate on this connection, so one with a revision too old or unread was let go of by the gate, not another app.
    public static func isFirmwareTooOld(kind: DeviceKind?, firmwareRevision: String?) -> Bool {
        kind == .omi && OmiFirmware.isTooOld(firmwareRevision)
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
