import AppKit
import CoreGraphics

/// The front app's front window, as the window server lists it.
struct FrontWindow {
    let bundle: String?
    let appName: String?
    let id: CGWindowID
    let bounds: CGRect
    /// Empty without Screen Recording, or when the app gives none.
    let title: String

    @MainActor static func read() -> Self? {
        guard let app = NSWorkspace.shared.frontmostApplication,
            let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
                as? [[String: Any]],
            let window = windows.first(where: {
                $0[kCGWindowOwnerPID as String] as? pid_t == app.processIdentifier
                    && $0[kCGWindowLayer as String] as? Int == 0
            }),
            let id = window[kCGWindowNumber as String] as? CGWindowID,
            let bounds = (window[kCGWindowBounds as String] as? NSDictionary).flatMap({
                CGRect(dictionaryRepresentation: $0)
            })
        else { return nil }
        return Self(
            bundle: app.bundleIdentifier, appName: app.localizedName, id: id, bounds: bounds,
            title: window[kCGWindowName as String] as? String ?? "")
    }
}
