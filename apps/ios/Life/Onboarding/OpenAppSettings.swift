import UIKit

/// Opens this app's page in iOS Settings; on the Mac, where an app has none, its privacy settings.
@MainActor internal func openAppSettings() {
    let page =
        ProcessInfo.processInfo.isMacCatalystApp
        ? "x-apple.systempreferences:com.apple.preference.security?Privacy" : UIApplication.openSettingsURLString
    if let url = URL(string: page) { UIApplication.shared.open(url) }
}

/// iOS's own page of Life's notifications.
func openNotificationSettings() {
    if let url = URL(string: UIApplication.openNotificationSettingsURLString) {
        UIApplication.shared.open(url)
    } else {
        openAppSettings()
    }
}
