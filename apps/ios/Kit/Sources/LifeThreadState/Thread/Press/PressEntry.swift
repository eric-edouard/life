import Foundation
import Glance
import LifeWire

extension ThreadWireEntry {
    /// Unknown or unfinished entries cannot release a button held under this wake.
    public var releasesPress: Bool? {
        if words?.isEmpty == false { return false }
        if let markedWakeEnd { return markedWakeEnd == "noRequest" }
        if answer != nil || error != nil { return false }
        return nil
    }
}

extension [ThreadWireEntry] {
    /// What Life's own record says of a button held under the wake at `start`: only the end "noRequest" sends it, since
    /// the recording may still find a wake the live check missed. After a day nobody waits for it.
    public func releasesPress(heldUnder start: Date, now: Date) -> Bool? {
        lazy.filter { $0.wakeStart.map { SpokenAskState.Wake.isSame($0, start) } == true }
            .compactMap(\.releasesPress).first ?? (now.timeIntervalSince(start) > 86_400 ? false : nil)
    }
}

extension ThreadEntry {
    public static let pressLabel = "On it"
    public var questionWords: String { pressId != nil && words.isEmpty ? Self.pressLabel : words }
}
