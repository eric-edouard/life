import Foundation
import LifeWire

nonisolated extension HomeGlance {
    /// Life's Home Screen widget.
    static let widgetKind = "HomeGlance"

    /// Where the app keeps its copy, and the widget the one it drew.
    static var store: HomeGlanceStore { HomeGlanceStore(in: AppGroup.caches) }

    /// Where a person's picture is kept (`PictureCache`), whether or not it is there.
    static func picture(_ id: String) -> URL { AppGroup.pictures.appending(path: id + ".jpg") }
}
