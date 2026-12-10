import Wire
import Foundation
import Incidents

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
