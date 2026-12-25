import SwiftUI
#if !WIDGET_EXTENSION
    import UIKit
#endif

extension EnvironmentValues {
    /// Every app counts as on the phone: the gallery's, to draw what each link shows on a simulator with none.
    @Entry internal var isEveryAppInstalled: Bool = false
}

#if !WIDGET_EXTENSION
    /// Whether an app answering a URL scheme is on the phone. `canOpenURL` is deprecated in iOS 27 ("prefer attempting
    /// to open"), but nothing else says what is installed, which a place's maps chips and `ChatOpenLink` need; asked
    /// through this protocol so the deprecation, an error under warnings-as-errors, stays at this one call. Drop it
    /// when iOS offers a replacement.
    @MainActor internal protocol InstalledAppProbe { func canOpenURL(_ url: URL) -> Bool }
    extension UIApplication: InstalledAppProbe {}

    /// Whether an app taking `url` is on the phone (or `isEveryAppInstalled`).
    @MainActor internal func isAppInstalled(_ url: URL, isEveryAppInstalled: Bool) -> Bool {
        isEveryAppInstalled || (UIApplication.shared as any InstalledAppProbe).canOpenURL(url)
    }
#endif
