import LifeOnboarding
import MacLink
import ServerAPI
import UIKit

/// Only the iPhone owns the pendant, its sensors and background delivery.
nonisolated enum PhoneServices {
    static let needsPhoneSetup = false
    static let ownerReason = "Confirm it’s you with Touch ID or your Mac password"
    static let setPasscode = "Set a password for your Mac user in System Settings → Users & Groups, then try again."
    static let pairingDestination = PairLink.Destination.mac
    static let pendantViewer = ReportedPendant.Viewer.mac
    static let pollsPendantWhileInactive = true
    static let takesSpokenLiveVoice = false
    static let usesWatch = false
    static let usesBackgroundTasks = false
    static let canUnlockComputer = false
    static let canKeepBackupKey = false
    static let keepsPaymentCards = false
    /// His own browser, where he is signed in and his cards are.
    static let opensCheckoutOverCard = false
    static let usesLocalChatNotifications = true
    static let localChatNotificationsAside: String? = "On this Mac, Life notifies you while it’s open."
    static let permissions: [PhonePermission] = [.notifications, .microphone]
    @MainActor static func registerForPush(_ application: UIApplication) {}
    static let systemName = "macOS"
    static func settingsURL(_ pane: MacSettingsPane) -> String { pane.url(app: Bundle.main.bundleIdentifier) }
    static let notificationSettingsURL = settingsURL(.notifications)
    /// A step of the phone's setup lands on this page too.
    static let permissionsAside: String? = "Open Life on your phone to change what your phone allows."
}
