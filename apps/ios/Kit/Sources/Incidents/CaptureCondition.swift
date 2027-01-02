import CaptureTypes
import Foundation
import PendantProtocol

extension CaptureStatus {
    /// Allow three five-second updates before withdrawing the live indicator, even if the battery still answers.
    public var omiAudioExpiresAt: Date? { lastOmiAudioAt?.addingTimeInterval(15) }

    func isSyncingOmi(at now: Date) -> Bool {
        guard deviceKind == .omi, isOmiLive, case .ready = connection,
            let lastOmiAudioAt, lastOmiAudioAt <= now, let omiAudioExpiresAt, now < omiAudioExpiresAt
        else { return false }
        if case .failed = sync { return false }
        return true
    }
}

/// What the app knows about capture beside the Pendant's own status.
public struct CaptureContext: Sendable, Equatable {
    public enum BluetoothPermission: Sendable, Equatable {
        case notDetermined
        case denied
        /// Blocked by Screen Time or a profile; the owner can't grant it from the app's settings alone.
        case restricted
        case allowed
    }

    /// Why the archive would not open, if it didn't.
    public var archiveError: String?
    /// False before the first unlock after a restart: the archive's files can't be opened yet.
    public var protectedDataAvailable: Bool
    /// A Pendant was paired or connected before.
    public var hasKnownPendant: Bool
    public var bluetoothPermission: BluetoothPermission
    /// When `CaptureStatus.connection` last changed.
    public var connectionSince: Date
    public var phoneFreeBytes: Int64?
    /// Last contact with the Pendant before this launch (`CaptureStatus` only knows this one).
    public var lastContact: Date?

    public init(
        archiveError: String? = nil, protectedDataAvailable: Bool = true, hasKnownPendant: Bool = true,
        bluetoothPermission: BluetoothPermission = .allowed, connectionSince: Date, phoneFreeBytes: Int64? = nil,
        lastContact: Date? = nil
    ) {
        self.archiveError = archiveError
        self.protectedDataAvailable = protectedDataAvailable
        self.hasKnownPendant = hasKnownPendant
        self.bluetoothPermission = bluetoothPermission
        self.connectionSince = connectionSince
        self.phoneFreeBytes = phoneFreeBytes
        self.lastContact = lastContact
    }
}

/// One condition the owner should know about, with the way out. Short disconnections and routine retries are not
/// conditions: they recover quietly.
public enum CaptureCondition: Sendable, Equatable {
    case protectedDataUnavailable
    case archiveUnavailable(String)
    case bluetoothPermissionNotDetermined
    case bluetoothDenied
    case bluetoothRestricted
    case bluetoothUnsupported
    case bluetoothOff
    case neverConfigured
    case noPendantFound(since: Date)
    case pairingPending
    case busyElsewhere
    /// An Omi whose firmware Life must not drain (`OmiFirmware.isTooOld`): older than Life speaks, or its version
    /// unreadable (`nil`). Life let go of it until the owner updates it and tries again; `isUpdatable`: Life's update
    /// takes it (`OmiFirmwareUpdate.isUpdatable`), else it can't be used.
    case omiFirmwareTooOld(revision: String?, isUpdatable: Bool)
    /// The Pendant hasn't answered since launch: nothing about it is confirmed yet, so nothing is reported as fine.
    case checking(since: Date)
    case notReady(since: Date)
    /// Out of reach long enough to matter. The Pendant keeps recording; its pages wait on it.
    case outOfReach(lastContact: Date?)
    /// Connected, but no telemetry within one cycle: what's shown is last known.
    case staleTelemetry(lastContact: Date?)
    case transferIncomplete(missingFrom: UInt64)
    case noReply
    case storageWriteFailed(String)
    case phoneStorageLow(freeBytes: Int64)
    case pendantStorageLow(freeFraction: Double)
    /// Storage at its end: the Pendant has stopped recording and its audio is leaving it.
    case pendantStorageFull
    case recordingStopped
    case recordingControlFailed(RecordingFailure)

    /// What a low pendant means for `kind`: Limitless stops when full; Omi replaces the oldest.
    public static func pendantLowLine(freeFraction: Double, for kind: DeviceKind) -> String {
        let free = freeFraction.formatted(.percent.precision(.fractionLength(0)))
        return switch kind {
        case .limitless: "\(free) free. It stops recording when full."
        case .omi: "\(free) free. When full, new audio replaces the oldest."
        }
    }

    /// What a full pendant means for `kind`: Limitless stops recording; Omi replaces the oldest.
    public static func pendantFullLine(for kind: DeviceKind) -> String {
        switch kind {
        case .limitless: "It stopped recording. It records again once its audio is in Life."
        case .omi: "New audio replaces the oldest until it syncs. Keep it near your phone."
        }
    }

    /// Scanning this long without finding a known Pendant is "not found".
    public static let noPendantAfter: TimeInterval = 60
    /// Services this slow to come up are worth saying.
    public static let notReadyAfter: TimeInterval = 30
    /// Reconnects shorter than this stay quiet.
    public static let outOfReachAfter: TimeInterval = 120
    /// A known Pendant in range answers a launch's pending connect within this; past it, it's out of reach.
    public static let checkingFor: TimeInterval = 10

    /// Settings only needs this transition, not every incoming audio page.
    public static func isConnectedAndFull(_ status: CaptureStatus) -> Bool {
        guard case .ready = status.connection, let free = status.storage?.value.freeFraction else { return false }
        return free < IncidentReducer.pendantFullBelow
    }

    /// Every condition that holds now, most fundamental first. Connection conditions are exclusive; storage,
    /// sync and recording problems are independent of them.
    public static func evaluate(_ status: CaptureStatus, context: CaptureContext, now: Date) -> [CaptureCondition] {
        if let error = context.archiveError {
            return [context.protectedDataAvailable ? .archiveUnavailable(error) : .protectedDataUnavailable]
        }
        var conditions: [CaptureCondition] = []
        if let connection = connectionCondition(status, context: context, now: now) {
            conditions.append(connection)
        }
        if case .failed(let failure) = status.sync {
            switch failure {
            case .incomplete(let index): conditions.append(.transferIncomplete(missingFrom: index))
            case .noReply: conditions.append(.noReply)
            case .storage(let detail):
                let reported = status.incidents.contains { if case .storageWriteFailed = $0 { true } else { false } }
                if !reported { conditions.append(.storageWriteFailed(detail)) }
            }
        }
        for incident in status.incidents.sorted(by: { "\($0)" < "\($1)" }) {
            switch incident {
            case .storageWriteFailed(let detail): conditions.append(.storageWriteFailed(detail))
            case .recordingStoppedUnexpectedly: conditions.append(.recordingStopped)
            case .recordingControlFailed(let failure): conditions.append(.recordingControlFailed(failure))
            // The source store's open incidents carry these, with the owner's choices.
            case .integrityConflict, .encryptedAudio, .undecodablePage: break
            }
        }
        if let free = context.phoneFreeBytes, free < IncidentReducer.phoneLowBelow {
            conditions.append(.phoneStorageLow(freeBytes: free))
        }
        if let fraction = status.storage?.value.freeFraction {
            if fraction < IncidentReducer.pendantFullBelow {
                conditions.append(.pendantStorageFull)
            } else if fraction < IncidentReducer.pendantLowBelow {
                conditions.append(.pendantStorageLow(freeFraction: fraction))
            }
        }
        return conditions
    }

    /// Conditions that keep the app from the Pendant altogether: no recording state can be read through them.
    public var blocksLink: Bool {
        switch self {
        case .protectedDataUnavailable, .archiveUnavailable, .bluetoothPermissionNotDetermined, .bluetoothDenied,
            .bluetoothRestricted, .bluetoothUnsupported, .bluetoothOff, .neverConfigured, .noPendantFound,
            .pairingPending, .busyElsewhere, .omiFirmwareTooOld, .notReady:
            true
        case .checking, .outOfReach, .staleTelemetry, .transferIncomplete, .noReply, .storageWriteFailed,
            .phoneStorageLow, .pendantStorageLow, .pendantStorageFull, .recordingStopped, .recordingControlFailed:
            false
        }
    }

    /// Something the owner has to act on, as the Pendant item counts it: not a link state (checking, out of reach, a
    /// pause or resume that did not take) and not one that keeps the app from the Pendant (those colour the Pendant item).
    public var needsOwner: Bool {
        switch self {
        case .checking, .outOfReach, .recordingControlFailed: false
        default: !blocksLink
        }
    }

    /// What a button can do about it.
    public enum Recovery: Sendable, Equatable {
        /// iOS hasn't asked yet: his tap asks.
        case allowBluetooth
        /// Life's own page in iOS Settings. Only a refusal is mended there.
        case openSettings
        case reconnect
        case syncNow
    }

    /// Nil: no button of Life's mends it, so the screen says what to do instead.
    public var recovery: Recovery? {
        switch self {
        case .bluetoothPermissionNotDetermined: .allowBluetooth
        case .bluetoothDenied: .openSettings
        case .busyElsewhere, .omiFirmwareTooOld, .notReady, .pairingPending: .reconnect
        case .staleTelemetry, .transferIncomplete, .noReply, .storageWriteFailed, .pendantStorageLow,
            .recordingControlFailed:
            .syncNow
        case .bluetoothOff, .bluetoothRestricted, .phoneStorageLow, .neverConfigured, .noPendantFound, .outOfReach,
            .protectedDataUnavailable, .archiveUnavailable, .bluetoothUnsupported, .checking, .recordingStopped,
            .pendantStorageFull:
            nil
        }
    }

    /// For Siri, Shortcuts and the Watch: the iPhone's own known reason for not reaching a pendant, and what to do.
    /// Nil: only that it isn't reached is known.
    public var phoneSideReason: String? {
        switch self {
        case .bluetoothOff: "Bluetooth is off on this iPhone. Turn it on in Settings."
        case .bluetoothDenied: "Life isn’t allowed to use Bluetooth. Allow it for Life in iPhone Settings."
        case .bluetoothRestricted: PendantPairing.Failure.bluetoothRestricted.words
        case .bluetoothPermissionNotDetermined: "Life needs Bluetooth. Open Pendant in Life to allow it."
        case .neverConfigured: "No pendant is paired with this iPhone."
        default: nil
        }
    }

    private static func connectionCondition(_ status: CaptureStatus, context: CaptureContext, now: Date)
        -> CaptureCondition?
    {
        let elapsed = now.timeIntervalSince(context.connectionSince)
        // Before the Pendant's first answer since launch there is no evidence that anything is fine.
        let unconfirmed = status.lastReply == nil
        switch status.connection {
        case .idle:
            // Launch never scans, so with no Pendant set up the app waits for the owner, not for a report. Pairing
            // asks for Bluetooth itself.
            if !context.hasKnownPendant { return .neverConfigured }
            return context.bluetoothPermission == .notDetermined ? .bluetoothPermissionNotDetermined : nil
        case .unauthorized:
            return context.bluetoothPermission == .restricted ? .bluetoothRestricted : .bluetoothDenied
        case .unsupported:
            return .bluetoothUnsupported
        case .bluetoothOff:
            return .bluetoothOff
        case .scanTimedOut:
            return .noPendantFound(since: context.connectionSince)
        case .choosing:
            // Several heard, none taken: the app waits for his pick, which onboarding or the pair sheet asks.
            return .neverConfigured
        case .scanning:
            if !context.hasKnownPendant && status.lastContact == nil { return .neverConfigured }
            return elapsed >= noPendantAfter ? .noPendantFound(since: context.connectionSince) : nil
        case .connecting, .disconnected:
            let lastContact = status.lastContact ?? context.lastContact
            // At launch a known Pendant in range answers quickly; a short disconnection after evidence stays quiet.
            if unconfirmed && elapsed < checkingFor { return .checking(since: context.connectionSince) }
            return unconfirmed || elapsed >= outOfReachAfter ? .outOfReach(lastContact: lastContact) : nil
        case .discovering:
            if elapsed >= notReadyAfter { return .notReady(since: context.connectionSince) }
            return unconfirmed ? .checking(since: context.connectionSince) : nil
        case .pairingPending:
            return .pairingPending
        case .busyElsewhere:
            if PendantPairing.isFirmwareTooOld(kind: status.deviceKind, firmwareRevision: status.firmwareRevision) {
                return .omiFirmwareTooOld(
                    revision: status.firmwareRevision,
                    isUpdatable: OmiFirmwareUpdate.isUpdatable(
                        model: status.modelNumber, revision: status.firmwareRevision))
            }
            return .busyElsewhere
        case .resting:
            // An Omi between drains, by design.
            return nil
        case .ready:
            if status.isSyncingOmi(at: now) { return nil }
            guard let reply = status.lastReply else { return .checking(since: context.connectionSince) }
            return EvidenceFreshness(observedAt: reply, now: now) == .fresh
                ? nil : .staleTelemetry(lastContact: status.lastContact)
        }
    }
}

/// The sync line, steady through the small transfers every cycle makes and with real progress for a catch-up.
public enum SyncSummary: Sendable, Equatable {
    /// Nothing synced since launch and nothing running.
    case notYet
    /// A first sync is running, too small to show progress.
    case syncing
    case upToDate(Date)
    case catchingUp(DrainProgress)
    case failed(DrainFailure)

    /// Below this many pages a transfer is routine and keeps the last "up to date" line.
    /// ponytail: one fixed threshold; calibrate on hardware.
    public static let catchUpPages: UInt64 = 300

    public init(_ phase: DrainPhase, lastCaughtUp: Date?) {
        switch phase {
        case .downloading(let progress) where progress.expected >= Self.catchUpPages,
            .persisting(let progress) where progress.expected >= Self.catchUpPages:
            self = .catchingUp(progress)
        case .caughtUp(let at):
            self = .upToDate(at)
        case .failed(let failure):
            self = .failed(failure)
        case .idle:
            self = lastCaughtUp.map(Self.upToDate) ?? .notYet
        case .requestingStatus, .downloading, .persisting, .acking, .gapRecorded:
            self = lastCaughtUp.map(Self.upToDate) ?? .syncing
        }
    }
}
