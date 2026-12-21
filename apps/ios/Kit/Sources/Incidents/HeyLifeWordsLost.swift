import CaptureTypes
import Glance

extension CaptureStatus {
    /// What carried his words live stopped between `old` and this status, as a "Hey Life" ask still listening would
    /// end (`HeyLifeAsks.interrupted`): the link going down from ready (not an Omi let go between drains, `resting`),
    /// or an Omi's live audio ending while its link stays up. Nil for anything else.
    public func liveWordsLost(after old: CaptureStatus) -> HeyLifeEnd? {
        guard case .ready = old.connection else { return nil }
        switch connection {
        case .disconnected, .bluetoothOff: return .pendantDropped
        case .ready: return old.isOmiLive && !isOmiLive ? .liveLost : nil
        default: return nil
        }
    }
}
