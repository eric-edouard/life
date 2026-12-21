import Foundation
import PendantProtocol

/// A first pendant is a new reason to offer recognition, even after skipping the phone microphone.
public struct VoiceInvitation: Hashable, Sendable {
    public let server: String
    public let hasPendant: Bool

    public init(server: String, hasPendant: Bool) {
        self.server = server
        self.hasPendant = hasPendant
    }

    public var dismissalID: String { hasPendant ? "pendant:" + server : server }
}

/// A guided sample must come from the same pairing, after a fresh drain and without a reconnect while speaking.
public struct VoiceExercise: Sendable {
    public let peripheral: UUID
    public let kind: DeviceKind
    private let links: Int

    public init?(status: CaptureStatus, paired: UUID?, kind: DeviceKind, syncedSince: Date) {
        guard let paired, status.deviceKind == kind,
            case .caughtUp(let at) = status.sync, at >= syncedSince
        else { return nil }
        peripheral = paired
        self.kind = kind
        links = status.linksUp
        guard canSpeak(status, paired: paired) else { return nil }
    }

    public func canSpeak(_ status: CaptureStatus, paired: UUID?) -> Bool {
        guard paired == peripheral, status.linksUp == links, status.deviceKind == kind else { return false }
        switch kind.traits.listening {
        case .batches:
            return status.isOmiLive
                ? status.connection == .ready(peripheral) : status.connection == .resting(peripheral)
        case .push:
            guard case .recording = status.recording else { return false }
            return status.connection == .ready(peripheral)
        }
    }
}

/// Shared by every invitation on one pairing. A confirmed save supersedes all outstanding reads.
public struct VoiceProfileChecks: Sendable {
    private var issued = 0
    private var applied = 0
    public private(set) var hasProfile: Bool?
    public private(set) var isThin = false

    public init() {
        // All check counters start at zero with no profile result yet.
    }

    public mutating func begin() -> Int {
        issued += 1
        return issued
    }

    public mutating func resolve(_ ticket: Int, hasProfile: Bool, isThin: Bool = false) {
        guard ticket > applied else { return }
        applied = ticket
        self.hasProfile = hasProfile
        self.isThin = hasProfile && isThin
    }

    public mutating func reset() {
        applied = begin()
        hasProfile = nil
        isThin = false
    }
}

/// One continuous clip. A delayed frame resumes at the current cue, without extending the recording.
public enum WakeCue: Equatable, Sendable {
    case speak(Int), pause(Int), finished

    public static let duration: TimeInterval = 11

    public init(start: Date, now: Date) {
        switch now.timeIntervalSince(start) {
        case ..<3: self = .speak(1)
        case ..<4: self = .pause(1)
        case ..<7: self = .speak(2)
        case ..<8: self = .pause(2)
        case ..<Self.duration: self = .speak(3)
        default: self = .finished
        }
    }
}

/// A normal sync started while reading the instructions. Never opens a recording.
public struct VoicePreflight: Sendable {
    public let requested: Date
    private let peripheral: UUID
    private let kind: DeviceKind
    private let links: Int

    public init?(status: CaptureStatus, paired: UUID?, kind: DeviceKind, now: Date) {
        guard let paired, status.deviceKind == kind else { return nil }
        if status.connection == .ready(paired) {
            requested = now
        } else if kind == .omi, status.connection == .resting(paired), case .caughtUp(let at) = status.sync,
            (0...15).contains(now.timeIntervalSince(at))
        {
            // A just-finished batch already gave us a fresh boundary. Leave the Omi recording off-link.
            requested = at
        } else {
            return nil
        }
        peripheral = paired
        self.kind = kind
        links = status.linksUp
    }

    public func matches(_ status: CaptureStatus, paired: UUID?, kind: DeviceKind, now: Date) -> Bool {
        guard (0...15).contains(now.timeIntervalSince(requested)), paired == peripheral,
            kind == self.kind, status.deviceKind == kind, status.linksUp == links
        else { return false }
        if case .failed = status.sync { return false }
        return status.connection == .ready(peripheral) || status.connection == .resting(peripheral)
    }
}

/// Live pendant readiness shown before and while starting a guided voice sample.
/// Never starts a recording; guides the owner between waiting for the pendant and using the iPhone mic.
public enum PendantVoiceReadiness: Equatable, Sendable {
    case ready
    case syncing(received: UInt64, expected: UInt64)
    case checking
    case paused
    case idle
    case waiting

    public init(
        status: CaptureStatus, paired: UUID?, kind: DeviceKind,
        preflight: VoicePreflight?, now: Date
    ) {
        guard let paired, status.deviceKind == kind else {
            self = .waiting
            return
        }
        if kind.traits.listening == .push, case .paused = status.recording {
            self = .paused
            return
        }
        if let preflight, preflight.matches(status, paired: paired, kind: kind, now: now),
            VoiceExercise(status: status, paired: paired, kind: kind, syncedSince: preflight.requested) != nil
        {
            self = .ready
            return
        }
        switch status.sync {
        case .downloading(let progress):
            self = .syncing(received: progress.received, expected: progress.expected)
        case .persisting(let progress):
            self = .syncing(received: progress.settled, expected: progress.expected)
        case .requestingStatus, .acking:
            self = .checking
        case .caughtUp, .idle, .gapRecorded:
            if let preflight, preflight.matches(status, paired: paired, kind: kind, now: now) {
                self = .checking
            } else if status.connection == .ready(paired) || status.connection == .resting(paired) {
                self = .idle
            } else {
                self = .waiting
            }
        case .failed:
            self = .waiting
        }
    }

    public var promptLine: String {
        switch self {
        case .ready:
            "Your pendant is ready."
        case .syncing(let received, let expected) where expected > 0:
            "Syncing earlier audio (\(min(received, expected)) of \(expected)). You can wait a moment or record on iPhone now."
        case .syncing:
            "Syncing earlier audio. You can wait a moment or record on iPhone now."
        case .checking:
            "Getting your pendant ready in the background."
        case .paused:
            "Your pendant is paused. Resume recording on it first, or record on iPhone now."
        case .idle:
            "Tap Start when you’re ready, or record on iPhone now."
        case .waiting:
            "Waiting for your pendant to connect. You can also record on iPhone now."
        }
    }

    public var startingLine: String {
        switch self {
        case .ready:
            "Starting with your pendant…"
        case .syncing(let received, let expected) where expected > 0:
            "Syncing earlier audio (\(min(received, expected)) of \(expected))…"
        case .syncing:
            "Syncing earlier audio…"
        case .checking, .idle:
            "Checking your pendant…"
        case .paused:
            "Your pendant is paused."
        case .waiting:
            "Waiting for your pendant to connect…"
        }
    }

    public var startingProgress: Double? {
        guard case .syncing(let received, let expected) = self, expected > 0 else { return nil }
        return min(1, Double(received) / Double(expected))
    }
}

/// Notification readiness for instant "Hey Life" feedback ("Life is listening…" banner).
public enum VoiceNotificationPrompt: Equatable, Sendable {
    case authorized
    case notDetermined
    case denied

    public var headline: String? {
        switch self {
        case .authorized: nil
        case .notDetermined: "Turn on notifications for “Life is listening…”"
        case .denied: "Notifications are off"
        }
    }

    public var detail: String? {
        switch self {
        case .authorized: nil
        case .notDetermined:
            "Allow notifications so your iPhone can show “Life is listening…” right when it hears “Hey Life”."
        case .denied:
            "Allow notifications for Life in iPhone Settings so “Life is listening…” can appear when your pendant hears “Hey Life”."
        }
    }

    public var actionLabel: String? {
        switch self {
        case .authorized: nil
        case .notDetermined: "Turn on notifications"
        case .denied: "Open Settings"
        }
    }
}

/// Non-blocking live check on the post-setup screen: turns confirmed once a wake fires after entering `.ready`.
public struct LiveWakeConfirmation: Equatable, Sendable {
    public let enteredReadyAt: Date

    public init(enteredReadyAt: Date) {
        self.enteredReadyAt = enteredReadyAt
    }

    public func hasHeardWake(lastWakeAt: Date?) -> Bool {
        guard let lastWakeAt else { return false }
        return lastWakeAt >= enteredReadyAt
    }
}
