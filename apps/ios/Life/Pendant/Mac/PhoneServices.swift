import LifeOnboarding
import MacLink
import UIKit

/// Only the iPhone owns the pendant, its sensors and background delivery.
nonisolated enum PhoneServices {
    static let pairingDestination = PairLink.Destination.mac
    static let usesWatch = false
    static let usesBackgroundTasks = false
    static let permissions: [PhonePermission] = [.notifications, .microphone]
    @MainActor static func registerForPush(_ application: UIApplication) {}
    static let systemName = "macOS"
}
