import LifeNavigation
import LifeUI
import SwiftUI

/// The pages Settings holds on the phone itself, not settings of Life's: how it reaches the Mac and the server, what it
/// allows. `settings/<page>` opens one.
extension PhonePage {
    var title: String {
        switch self {
        case .permissions: "Permissions"
        case .connection: GlanceCopy.connection
        case .diagnostics: "Diagnostics"
        case .phoneBackup: "Backup"
        case .pair: GlanceCopy.pairWithYourComputer
        }
    }

    var symbol: String {
        switch self {
        case .permissions: "hand.raised"
        case .connection: "antenna.radiowaves.left.and.right"
        case .diagnostics: "stethoscope"
        case .phoneBackup: "externaldrive"
        case .pair: "qrcode"
        }
    }

    @ViewBuilder var view: some View {
        switch self {
        case .connection: ComputerConnectionPage()
        case .diagnostics: DiagnosticsPage()
        case .permissions: PhonePermissionsPage()
        case .phoneBackup:
            SettingsPageScaffold(
                title: "Copy of your recordings", question: "Everything on this iPhone, in one file", ask: .phone
            ) { BackupView() }
        case .pair: PairingPage()
        }
    }
}
