import Capture
import CaptureTypes
import Foundation
import HeyLife
import PendantProtocol
import ServerAPI
import Timeline

/// No pendant pages, model downloads or wake candidates on a desktop.
final class HeyLifeDetector {
    nonisolated let voice = HeyLifeVoice { _ in }

    nonisolated func setOnWakeCandidate(_: (@Sendable (Date, Date) -> Void)?) {}
    nonisolated func setOnLevel(_: (@Sendable (Double, Date, Date?, [Double], [Int16]) -> Void)?) {}
    nonisolated func setIsQuiet(
        now _: (@Sendable (Range<CaptureInstant>, Date) -> Bool)?,
        full _: (@Sendable (Range<CaptureInstant>, Date) async -> Bool)?
    ) {}
    func setEnabled(_: Bool, threshold _: Float?, modelSha _: String?, client _: ServerClient?) {}
    func setConnection(_: ConnectionState, kind _: DeviceKind?, isOmiLive _: Bool = false, client _: ServerClient?) {}
    nonisolated func observe(_: StoredAudioPage) {}
    func resetForPairingChange() {}
}
