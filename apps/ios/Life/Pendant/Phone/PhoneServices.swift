import LifeOnboarding
import MacLink
import UIKit

/// Only the iPhone owns the pendant, its sensors and background delivery.
nonisolated enum PhoneServices {
    static let pairingDestination = PairLink.Destination.phone
    static let usesWatch = true
    static let usesBackgroundTasks = true
    static let permissions: [PhonePermission] = PhonePermission.allCases
    @MainActor static func registerForPush(_ application: UIApplication) { application.registerForRemoteNotifications() }
    static let systemName = "iOS"
}
