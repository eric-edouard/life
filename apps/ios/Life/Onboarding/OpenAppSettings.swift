import UIKit

/// Opens this app's page in iOS Settings.
@MainActor internal func openAppSettings() {
    if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
}
