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

    public init() {}

    public mutating func begin() -> Int {
        issued += 1
        return issued
    }

    public mutating func resolve(_ ticket: Int, hasProfile: Bool) {
        guard ticket > applied else { return }
        applied = ticket
        self.hasProfile = hasProfile
    }

    public mutating func reset() {
        applied = begin()
        hasProfile = nil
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
