import Foundation
import LifeWire

extension ThreadWireEntry {
    /// Whether this answer asks for a live conversation, freshly enough that he still means it: under a minute old.
    public func asksForLiveVoice(at now: Date) -> Bool {
        guard startsLiveVoice == true else { return false }
        let age = now.timeIntervalSince(answeredAt ?? at)
        return age >= -5 && age < 60
    }
}
