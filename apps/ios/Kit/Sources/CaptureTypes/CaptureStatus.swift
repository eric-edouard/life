import Foundation
import PendantProtocol

/// A value together with when the device last told us. `nil` in the snapshot means "unknown";
/// a stale `Observed` is "last known".
public struct Observed<Value: Sendable & Equatable>: Sendable, Equatable {
    public var value: Value
    public var at: Date

    public init(_ value: Value, at: Date) {
        self.value = value
        self.at = at
    }
}

extension Observed: Codable where Value: Codable {}

public struct DrainProgress: Sendable, Equatable {
    /// Pages not yet saved when this drain started (`Backlog.pages`), not every page the Pendant holds.
    public var expected: UInt64
    public var received: UInt64
    /// Of those, stored, duplicate or recorded as a gap.
    public var settled: UInt64

    public init(expected: UInt64, received: UInt64, settled: UInt64) {
        self.expected = expected
        self.received = received
        self.settled = settled
    }
}

public enum DrainFailure: Sendable, Equatable {
    /// The device didn't answer the status query.
    case noReply
    /// The source store could not make a page or gap durable. Nothing past it is ACKed.
    case storage(String)
    /// The download ended with pages still missing from the contiguous run; the ACK stalls there.
    case incomplete(missingFrom: UInt64)
}

public enum DrainPhase: Sendable, Equatable {
    case idle
    case requestingStatus
    case downloading(DrainProgress)
    /// Download finished; pages still being made durable.
    case persisting(DrainProgress)
    case acking(throughIndex: UInt64)
    case gapRecorded(index: UInt64, reason: GapReason)
    case caughtUp(at: Date)
    case failed(DrainFailure)
}

/// Problems that need the owner. Each clears only when that specific problem recovers.
public enum CaptureIncident: Sendable, Equatable, Hashable {
    /// Same index came back with different bytes or time (possible index restart). ACK stops below it.
    case integrityConflict(index: UInt64)
    /// A previous host turned on audio encryption. Reboot the Pendant; these pages' bytes are kept on the phone.
    case encryptedAudio(index: UInt64)
    /// A page this app can't decode. Its bytes are kept on the phone until the owner accepts it as a gap.
    case undecodablePage(index: UInt64)
    case storageWriteFailed(String)
    case recordingStoppedUnexpectedly
    case recordingControlFailed(RecordingFailure)

    /// An incident whose pages wait for the owner's choice: on the Pendant for a conflict, on the phone when held.
    /// The source store's open incidents are the authority; these are what drains met since launch.
    public var holdsPages: Bool {
        switch self {
        case .integrityConflict, .encryptedAudio, .undecodablePage: true
        default: false
        }
    }
}

public struct Backlog: Sendable, Equatable {
    public var pages: UInt64
    /// An estimate from audio measured in pages saved so far; `nil` until there is data to calibrate on.
    public var estimatedDuration: Duration?
    /// The last page of the unbroken run of pages the phone saved (as stored, `PageSink.savedIndex`); `nil` before one.
    public var savedPage: UInt64?

    public init(pages: UInt64, estimatedDuration: Duration?, savedPage: UInt64? = nil) {
        self.pages = pages
        self.estimatedDuration = estimatedDuration
        self.savedPage = savedPage
    }
}

public enum ChargingState: Sendable, Equatable {
    case charging
    /// Confirmed not charging (Omi `19B10013 == 0`).
    case notCharging
    /// The sources disagree on every other value; kept raw until seen on hardware.
    case unverified(UInt64)
}

/// Pages this launch saved, for the background-wake log. `pushed`: sent by the Pendant on its own while the stream
/// stayed open after a drain. `pulled`: sent in a drain we asked for. `duplicates`: re-sent pages already on disk.
/// `bytes` counts new pages only.
public struct SavedPages: Sendable, Equatable, Codable {
    public var pushed = 0
    public var pulled = 0
    public var duplicates = 0
    public var bytes = 0

    public init() { /* defaults */  }
}

/// How long a live connection went without a handled Pendant message, the transport event the run loop was parked in
/// (`nil`: idle, the transport delivered nothing) and the writes still waiting on the transport (none: a sink call).
public struct Stall: Sendable, Equatable {
    public var silentSeconds: Int
    public var parkedIn: String?
    public var writesInFlight: Int

    public init(silentSeconds: Int, parkedIn: String?, writesInFlight: Int) {
        self.silentSeconds = silentSeconds
        self.parkedIn = parkedIn
        self.writesInFlight = writesInFlight
    }
}

/// Everything the UI shows about the Pendant, as one Sendable value.
public struct CaptureStatus: Sendable, Equatable {
    public var connection: ConnectionState = .idle
    /// The pendant really heard or linked with (`ConnectionMachine.found`), unlike one only waited for.
    public var foundPendant: UUID?
    public var recording: RecordingState = .unknown
    public var lastKnownRecording: Observed<KnownRecording>?
    public var sync: DrainPhase = .idle
    public var backlog: Observed<Backlog>?
    public var batteryPercent: Observed<Int>?
    public var charging: Observed<ChargingState>?
    public var storage: Observed<StorageState>?
    public var lastContact: Date?
    /// The last time the app stopped handling a live connection's messages (`Stall`); it then drops the link.
    public var lastStall: Observed<Stall>?
    /// When the Pendant last answered over its own protocol, not just the radio link. `nil` until its first answer
    /// since launch: until then nothing about it is known.
    public var lastReply: Date?
    public var lastButton: Observed<ButtonEvent>?
    /// Whether the Pendant is storing sound, and when that last held. `nil` until the Pendant gave evidence.
    public var soundActivity: Observed<SoundActivity>?
    public var lastAcknowledgedIndex: UInt64?
    public var incidents: Set<CaptureIncident> = []
    public var saved = SavedPages()
    /// Messages dropped since launch: a malformed fragment, or a message that didn't decode. Safe for ACK, since an
    /// unacknowledged page comes back on the next drain, but counted so a hole is never silent.
    public var droppedMessages = 0
    /// Per-run, on this phone only. No audio, identifiers or peripheral error strings.
    public var omiTransfer = OmiTransfer()
    /// Which pendant the last connection was. `nil` before the first since launch.
    public var deviceKind: DeviceKind?
    /// The pendant's firmware version last read. An Omi's (`nil` when the firmware gate read none) says whether Life
    /// drains it at all and whether it frees records on delivery (`OmiFirmware`); a Limitless Pendant's comes from its
    /// `DeviceInfo` and only identifies it.
    public var firmwareRevision: String?
    /// The Omi's model number (Device Information), which says whether Life's firmware image fits it
    /// (`OmiFirmwareUpdate`).
    public var modelNumber: String?
    /// Links up since launch, so a reader can tell a link from an earlier one.
    public var linksUp = 0
    /// The link (`linksUp`) on which `firmwareRevision` was read: equal to `linksUp` once read on the link now up.
    public var firmwareReadOnLink: Int?
    /// The link (`linksUp`) on which `batteryPercent` was read. A level from an earlier link stays on screen with its
    /// time, but is never reported as the Pendant's level now.
    public var batteryReadOnLink: Int?
    /// A live subscription alone does not prove that the phone is receiving audio.
    public var isOmiLive = false {
        didSet { if !isOmiLive { lastOmiAudioAt = nil } }
    }
    /// Recent live frames on this link. Legacy Omi frames count only after the phone saves them.
    public var lastOmiAudioAt: Date?

    public init() { /* defaults */  }

    /// The revision read on the link now up, `nil` until it is.
    public var currentLinkRevision: String? { firmwareReadOnLink == linksUp ? firmwareRevision : nil }
    /// The level read on the link now up, `nil` until it is.
    public var currentLinkBattery: Int? {
        guard case .ready = connection, batteryReadOnLink == linksUp else { return nil }
        return batteryPercent?.value
    }
}

extension CaptureStatus {
    public var completedBatchAt: Date? {
        guard case .resting = connection, case .caughtUp(let at) = sync else { return nil }
        return at
    }
}
