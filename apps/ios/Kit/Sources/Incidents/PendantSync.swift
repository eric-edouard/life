import CaptureTypes
import Foundation

/// A full pendant's sync as its sheet shows it: from the moment he asked until it has room again. It only reads what the
/// pendant and this iPhone report, and never starts or stops anything.
public struct PendantSync: Equatable, Sendable {
    public enum Stage: Equatable, Sendable {
        case looking, running
        /// It ran and the pendant went away, or its download ended early.
        case stopped
        /// This iPhone couldn't keep what came in.
        case phoneRefused
        case notFound, bluetoothOff, notAllowed, restricted, noAnswer, done
    }

    /// What is reported now.
    public struct Facts: Equatable, Sendable {
        public var connection: ConnectionState
        public var sync: DrainPhase
        /// The pendant says so now.
        public var isFull: Bool
        /// It has said how much room it has.
        public var isRoomKnown: Bool
        /// Screen Time or a profile blocks Bluetooth.
        public var isBluetoothRestricted: Bool

        public init(
            connection: ConnectionState, sync: DrainPhase, isFull: Bool, isRoomKnown: Bool,
            isBluetoothRestricted: Bool = false
        ) {
            (self.connection, self.sync) = (connection, sync)
            (self.isFull, self.isRoomKnown) = (isFull, isRoomKnown)
            self.isBluetoothRestricted = isBluetoothRestricted
        }
    }

    public private(set) var stage = Stage.looking
    /// When he last asked.
    public private(set) var since: Date
    private var hasRun = false

    public init(since: Date) { self.since = since }

    /// He asked again.
    public mutating func startOver(at now: Date) { self = Self(since: now) }

    public mutating func see(_ facts: Facts, now: Date) {
        // Once there is room the sheet's work is over: the next minute's sync says nothing new.
        guard stage != .done else { return }
        // Bluetooth is back: the look starts now, not when he asked.
        if stage == .bluetoothOff, facts.connection != .bluetoothOff { startOver(at: now) }
        stage = next(facts, now: now)
        if stage == .running { hasRun = true }
    }

    private func next(_ facts: Facts, now: Date) -> Stage {
        let isLate = now.timeIntervalSince(since) >= CaptureCondition.noPendantAfter
        switch facts.connection {
        case .bluetoothOff: return .bluetoothOff
        case .unauthorized where facts.isBluetoothRestricted: return .restricted
        case .unauthorized, .unsupported: return .notAllowed
        case .busyElsewhere: return .noAnswer
        case .ready, .resting: break
        case .idle, .scanning, .scanTimedOut, .choosing, .connecting, .discovering, .pairingPending, .disconnected:
            return hasRun ? .stopped : isLate ? .notFound : .looking
        }
        let isOver = isCaughtUp(facts.sync) || hasRun && facts.sync == .idle
        if isOver, facts.isRoomKnown, !facts.isFull { return .done }
        switch facts.sync {
        case .failed(let failure):
            if case .storage = failure { return .phoneRefused }
            return .stopped
        case .requestingStatus, .downloading, .persisting, .acking, .gapRecorded: return .running
        // Everything came in, and its own word on its room is still to come.
        case .caughtUp, .idle: return hasRun ? .running : isLate ? .noAnswer : .looking
        }
    }

    private func isCaughtUp(_ sync: DrainPhase) -> Bool {
        if case .caughtUp(let at) = sync { at >= since } else { false }
    }
}

/// The sheet's words for a stage.
public struct PendantSyncWords: Equatable, Sendable {
    public let title: String
    public let lead: String
    /// Nil: nothing here can mend it.
    public let button: String?
    public var isBusy = false

    /// - Parameters:
    ///   - left: the audio still on it; nil until it is known.
    ///   - toGo: about how long that takes at this pace; nil without a pace.
    ///   - isPaused: he paused it, so it records again only when he says.
    public init(_ stage: PendantSync.Stage, left: Duration? = nil, toGo: Duration? = nil, isPaused: Bool = false) {
        switch stage {
        case .looking:
            (title, lead, button, isBusy) =
                ("Looking for your pendant", "Keep it near this iPhone.", "Looking", true)
        case .running:
            let pace = left == nil ? "" : toGo.map { " About \(Self.time($0)) to go." } ?? ""
            (title, lead, button, isBusy) = (
                left.map { "\(Self.time($0)) left on it" } ?? "Syncing your pendant",
                "Keep it near this iPhone.\(pace)", "Syncing", true
            )
        case .stopped:
            (title, lead, button) = (
                "Syncing stopped", "What came in is safe. Bring the pendant closer, then go on.", "Go on"
            )
        case .phoneRefused:
            (title, lead, button) = (
                "Syncing stopped", "This iPhone couldn’t save more. Make room on it, then go on.", "Go on"
            )
        case .notFound:
            (title, lead, button) = (
                "No pendant found", "Is it charged and close to this iPhone?", "Look again"
            )
        case .bluetoothOff:
            (title, lead, button, isBusy) = (
                "Bluetooth is off", "Turn it on in Control Center. Life then looks by itself.",
                "Waiting for Bluetooth", true
            )
        case .notAllowed:
            (title, lead, button) = (
                "Life can’t use Bluetooth", "Allow Bluetooth for Life in your iPhone’s settings.",
                "Open phone settings"
            )
        case .restricted:
            (title, lead, button) = (
                "Life can’t use Bluetooth", PendantPairing.Failure.bluetoothRestricted.words, nil
            )
        case .noAnswer:
            (title, lead, button) = (
                "It didn’t answer", "Another app may hold it. Close that connection and try again.", "Try again"
            )
        case .done:
            (title, lead, button) = (
                "Your pendant has room again",
                isPaused ? "It is still paused, as you left it." : "It records by itself.", "Done"
            )
        }
    }

    /// Whole minutes, then whole hours: an estimate is never finer.
    static func time(_ time: Duration) -> String {
        let minutes = max(1, Int((time / .seconds(60)).rounded()))
        if minutes < 60 { return minutes == 1 ? "1 minute" : "\(minutes) minutes" }
        let hours = Int((Double(minutes) / 60).rounded())
        return hours == 1 ? "1 hour" : "\(hours) hours"
    }
}
