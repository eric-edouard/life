import UIKit

/// Opens this app's page in iOS Settings.
@MainActor internal func openAppSettings() {
    if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
}

/// iOS's own page of Life's notifications.
func openNotificationSettings() {
    if let url = URL(string: UIApplication.openNotificationSettingsURLString) {
        UIApplication.shared.open(url)
    } else {
        openAppSettings()
    }
}
