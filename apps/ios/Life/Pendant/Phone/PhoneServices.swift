import LifeActions
import LifeOnboarding
import MacLink
import ServerAPI
import UIKit

/// Only the iPhone owns the pendant, its sensors and background delivery.
nonisolated enum PhoneServices {
    static let needsPhoneSetup = true
    static let ownerReason = "Confirm it’s you"
    static var setPasscode: String { "Set a passcode in \(PhoneBiometry.current.passcodePage), then try again." }
    static let pairingDestination = PairLink.Destination.phone
    static let pendantViewer = ReportedPendant.Viewer.iphone
    static let pollsPendantWhileInactive = false
    static let takesSpokenLiveVoice = true
    static let usesWatch = true
    static let usesBackgroundTasks = true
    static let canUnlockComputer = true
    static let canKeepBackupKey = true
    /// Payment cards stay on his phone: never on a computer.
    static let keepsPaymentCards = true
    /// A checkout opens over its card, not in another app.
    static let opensCheckoutOverCard = true
    static let usesLocalChatNotifications = false
    static let localChatNotificationsAside: String? = nil
    static let permissions: [PhonePermission] = PhonePermission.allCases
    @MainActor static func registerForPush(_ application: UIApplication) {
        application.registerForRemoteNotifications()
    }
    static let systemName = "iOS"
    /// Life's one page in iOS Settings holds every permission.
    static func settingsURL(_: MacSettingsPane) -> String { UIApplication.openSettingsURLString }
    static let notificationSettingsURL = UIApplication.openNotificationSettingsURLString
    static let permissionsAside: String? = nil
}
