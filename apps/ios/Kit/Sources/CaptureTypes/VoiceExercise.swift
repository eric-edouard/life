import Foundation
import PendantProtocol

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
        case .batches: return status.connection == .resting(peripheral)
        case .push:
            guard case .recording = status.recording else { return false }
            return status.connection == .ready(peripheral)
        }
    }
}
