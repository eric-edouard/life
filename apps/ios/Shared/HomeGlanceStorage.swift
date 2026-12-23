import Foundation
import LifeWire

nonisolated extension HomeGlance {
    /// Life's Home Screen widget.
    static let widgetKind = "HomeGlance"

    /// The app's last copy, or nil before the first, before the phone's first unlock since a restart, or from a build
    /// that wrote it in another shape.
    static func load() -> HomeGlance? { read(AppGroup.Key.homeGlance) }

    /// The copy the widget last drew from: a reload is worth spending only on what it doesn't show already.
    static func loadDrawn() -> HomeGlance? { read(AppGroup.Key.homeGlanceDrawn) }

    func save() { write(AppGroup.Key.homeGlance) }

    func saveDrawn() { write(AppGroup.Key.homeGlanceDrawn) }

    static func clear() {
        AppGroup.defaults.removeObject(forKey: AppGroup.Key.homeGlance)
        AppGroup.defaults.removeObject(forKey: AppGroup.Key.homeGlanceDrawn)
    }

    /// Where a person's picture is kept (`PictureCache`), whether or not it is there.
    static func picture(_ id: String) -> URL { AppGroup.pictures.appending(path: id + ".jpg") }

    private static func read(_ key: String) -> HomeGlance? {
        AppGroup.defaults.data(forKey: key).flatMap { try? JSONDecoder().decode(HomeGlance.self, from: $0) }
    }

    private func write(_ key: String) { AppGroup.defaults.set(try? JSONEncoder().encode(self), forKey: key) }
}
