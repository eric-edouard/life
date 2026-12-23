import Foundation
import LifeWire

nonisolated extension HomeGlance {
    /// Life's Home Screen widget.
    static let widgetKind = "HomeGlance"

    /// The app's last copy, or nil before the first, before the phone's first unlock since a restart, once iOS cleared the
    /// caches, or from a build that wrote it in another shape.
    static func load() -> HomeGlance? { read(AppGroup.homeGlance) }

    /// The copy the widget last drew from: a reload is worth spending only on what it doesn't show already.
    static func loadDrawn() -> HomeGlance? { read(AppGroup.homeGlanceDrawn) }

    func save() { write(AppGroup.homeGlance) }

    func saveDrawn() { write(AppGroup.homeGlanceDrawn) }

    static func clear() {
        try? FileManager.default.removeItem(at: AppGroup.homeGlance)
        try? FileManager.default.removeItem(at: AppGroup.homeGlanceDrawn)
    }

    /// Where a person's picture is kept (`PictureCache`), whether or not it is there.
    static func picture(_ id: String) -> URL { AppGroup.pictures.appending(path: id + ".jpg") }

    private static func read(_ file: URL) -> HomeGlance? {
        (try? Data(contentsOf: file)).flatMap { try? JSONDecoder().decode(HomeGlance.self, from: $0) }
    }

    private func write(_ file: URL) {
        try? FileManager.default.createDirectory(
            at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? JSONEncoder().encode(self).write(
            to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
}
