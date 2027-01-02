import LifeOnboarding
import UIKit

/// Opens this app's page in iOS Settings; on the Mac, where System Settings keeps `pane`.
@MainActor internal func openAppSettings(at pane: MacSettingsPane) {
    openAddress(PhoneServices.settingsURL(pane))
}

/// The same, with no one permission in mind.
@MainActor internal func openAppSettings() { openAppSettings(at: .privacy) }

/// The system's own page of Life's notifications.
@MainActor internal func openNotificationSettings() {
    openAddress(PhoneServices.notificationSettingsURL)
}

@MainActor private func openAddress(_ address: String) {
    if let url = URL(string: address) { UIApplication.shared.open(url) }
}
