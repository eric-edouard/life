import CaptureTypes
import Foundation
import PendantProtocol

/// How pairing a pendant is going, for the pairing sheet and the onboarding alike: looking for it, pairing, paired, or
/// why it failed, in the words he reads.
public enum PendantPairing: Hashable, Sendable {
    case looking, pairing, paired, failed(String)
    /// Several heard while pairing a new one: he picks his, closest first. Never given up: it waits for him.
    case choosing([DiscoveredPendant])

    /// Its phase now: given up before it paired, or another app holding it, is a failure; a first sync is paired.
    /// Paired but not caught up yet is never given up: a first sync can take long.
    /// `found`: the pendant really heard or linked with (`CaptureStatus.foundPendant`).
    public static func of(
        connection: ConnectionState, found: UUID?, hasCaughtUp: Bool, hasGivenUp: Bool, kind: DeviceKind? = nil,
        firmwareRevision: String? = nil, modelNumber: String? = nil, isBluetoothRestricted: Bool = false
    ) -> PendantPairing {
        if let failure = Failure.of(
            connection: connection, found: found, hasCaughtUp: hasCaughtUp, hasGivenUp: hasGivenUp, kind: kind,
            firmwareRevision: firmwareRevision, isBluetoothRestricted: isBluetoothRestricted)
        {
            return .failed(
                failure == .firmwareTooOld ? firmwareTooOld(firmwareRevision, model: modelNumber) : failure.words)
        }
        switch connection {
        case .choosing(let heard):
            return .choosing(heard)
        case .ready, .resting:
            return hasCaughtUp ? .paired : .pairing
        case .connecting(let id), .disconnected(let id, _):
            // Waiting for a remembered one is still looking: nothing was found.
            return id == found ? .pairing : .looking
        case .discovering, .pairingPending:
            return .pairing
        default: return .looking
        }
    }

    public static func waitsForBluetooth(_ connection: ConnectionState) -> Bool {
        switch connection {
        case .idle, .bluetoothOff, .unauthorized, .unsupported: true
        default: false
        }
    }

    /// Why it failed, by class: its raw value is developer reporting's `reason` (`pendant_pairing_failed`).
    public enum Failure: String, Sendable {
        case bluetoothOff = "bluetooth_off"
        case bluetoothUnauthorized = "bluetooth_unauthorized"
        /// Screen Time or a profile blocks it: Life's page in Settings can't allow it.
        case bluetoothRestricted = "bluetooth_restricted"
        case bluetoothUnsupported = "bluetooth_unsupported"
        case scanTimedOut = "scan_timed_out"
        case nothingAnswered = "nothing_answered"
        case didNotPair = "did_not_pair"
        case busyElsewhere = "busy_elsewhere"
        case firmwareTooOld = "firmware_too_old"

        /// Discovery can end at the radio's scan limit or the setup screen's own deadline.
        public var missedScan: Bool { self == .scanTimedOut || self == .nothingAnswered }

        /// A phone-side Bluetooth blocker: no scan ran and Settings may be needed.
        public var needsBluetoothSettings: Bool {
            self == .bluetoothOff || self == .bluetoothUnauthorized || self == .bluetoothRestricted
        }

        public func setupHelp(for kind: DeviceKind) -> String? {
            guard missedScan, kind == .omi else { return nil }
            return "No Omi found. Steady red or blinking slowly? Charge it beside this phone and scan again. "
                + "No light? Press its button or set it on its dock. "
                + "Short red flash each second? Hold its button 3 seconds to restart. "
                + "Blue? Disconnect it from the other app or phone first."
        }

        public static func of(
            connection: ConnectionState, found: UUID?, hasCaughtUp: Bool, hasGivenUp: Bool, kind: DeviceKind? = nil,
            firmwareRevision: String? = nil, isBluetoothRestricted: Bool = false
        ) -> Failure? {
            switch connection {
            case .bluetoothOff: return .bluetoothOff
            case .unauthorized: return isBluetoothRestricted ? .bluetoothRestricted : .bluetoothUnauthorized
            case .unsupported: return .bluetoothUnsupported
            case .scanTimedOut: return .scanTimedOut
            case .choosing: return nil
            default: break
            }
            // The firmware gate lets go of an Omi too old to drain the way it lets go of one another app holds.
            if case .busyElsewhere = connection, isFirmwareTooOld(kind: kind, firmwareRevision: firmwareRevision) {
                return .firmwareTooOld
            }
            if hasGivenUp {
                switch foundCount(connection: connection, found: found, hasCaughtUp: hasCaughtUp) {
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
            case .bluetoothOff:
                "On this iPhone, open Settings › Bluetooth and turn it on. Come back to Life to pair here."
            case .bluetoothUnauthorized:
                "Allow Bluetooth for Life. Tap Open Settings, turn on Bluetooth for Life, then come back."
            case .bluetoothRestricted:
                "This iPhone restricts Bluetooth for apps. Check Settings › Screen Time › "
                    + "Content & Privacy Restrictions, or ask whoever manages this iPhone."
            case .bluetoothUnsupported: "This iPhone can’t connect to a pendant."
            case .scanTimedOut: "No pendant found"
            case .nothingAnswered: PendantPairing.nothingAnswered
            case .didNotPair: PendantPairing.didNotPair
            case .busyElsewhere: "It did not answer. Another app may hold it. Close that connection and try again."
            case .firmwareTooOld: PendantPairing.firmwareTooOld(nil)
            }
        }
    }

    public static let nothingAnswered =
        "It did not answer. Keep it close and charged. Close its app on other phones, then try again."
    public static let didNotPair =
        "This iPhone saw the pendant but couldn’t pair. Try again and tap Pair if asked. Another phone may still hold it."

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

    /// A remembered pairing survives a disconnect. Only a ready link to that same pendant proves connection.
    public static func setupStatus(_ status: CaptureStatus, paired: UUID?, kind: DeviceKind) -> String? {
        guard let paired else { return nil }
        let name = kind == .omi ? "Omi" : "Limitless"
        if status.deviceKind == kind {
            switch status.connection {
            case .ready(paired): return "\(name) is paired and connected to this iPhone."
            case .resting(paired): return "\(name) is paired with this iPhone and resting between syncs."
            default: break
            }
        }
        return "\(name) is paired with this iPhone. No current connection confirmed."
    }

    /// How many of the checks passed: found, paired with this phone, first sync.
    public static func foundCount(connection: ConnectionState, found: UUID?, hasCaughtUp: Bool) -> Int {
        switch connection {
        case .ready, .resting: hasCaughtUp ? 3 : 2
        case .connecting(let id), .disconnected(let id, _): id == found ? 1 : 0
        case .discovering, .pairingPending, .busyElsewhere: 1
        default: 0
        }
    }

    /// What a pendant setup surface renders beside its picker: pairing status, the Omi firmware update card, and the
    /// primary pairing button. Pure so both onboarding views share one rule and tests cover known-device plus
    /// active-update combinations directly.
    public struct SetupDisplay: Equatable, Sendable {
        public var showsPairingBox: Bool
        public var showsUpdateSection: Bool
        public var showsPrimaryAction: Bool

        public init(
            hasStarted: Bool, isAllowed: Bool, hasFailure: Bool, holdsPairing: Bool, hasActiveUpdate: Bool
        ) {
            // An active Omi update (e.g. 3.0.24 held at setup after CoreBluetooth `.ready` set `hasKnownPendant`)
            // stays visible even once `isAllowed` is true; hiding it would deadlock while `holdsPairing` hides the
            // primary button.
            showsUpdateSection = hasActiveUpdate || (!isAllowed && (hasStarted || hasFailure))
            showsPairingBox = !holdsPairing && !isAllowed && (hasStarted || hasFailure)
            showsPrimaryAction = !holdsPairing
        }
    }
}
