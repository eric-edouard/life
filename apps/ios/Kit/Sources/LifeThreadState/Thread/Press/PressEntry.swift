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

extension ThreadEntry {
    public static let pressLabel = "On it"
    public var questionWords: String { pressId != nil && words.isEmpty ? Self.pressLabel : words }
}
