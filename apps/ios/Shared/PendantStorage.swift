import Wire
import Foundation
import Incidents
import LifeWire

nonisolated extension PendantState {
    /// The owner's pendant state as the app last saved it, defaulting to `.undecided` before the first write.
    static func load() -> PendantState {
        AppGroup.defaults.string(forKey: AppGroup.Key.pendantState).flatMap(PendantState.init(rawValue:)) ?? .undecided
    }

    func save() {
        AppGroup.defaults.set(rawValue, forKey: AppGroup.Key.pendantState)
    }
}

nonisolated extension PendantSnapshot {
    /// The Pendant widget.
    static let widgetKind = "RecordingStatus"

    /// The last snapshot the app wrote, or `nil` before the first.
    static func load() -> PendantSnapshot? {
        AppGroup.defaults.data(forKey: AppGroup.Key.pendantSnapshot).flatMap { data in
            try? JSONDecoder.json().decode(PendantSnapshot.self, from: data)
        }
    }

    func save() {
        AppGroup.defaults.set(try? JSONEncoder().encode(self), forKey: AppGroup.Key.pendantSnapshot)
    }
}
