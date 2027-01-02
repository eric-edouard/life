import LifeNavigation
import LifeSettingsMeta
import LifeUI
import SwiftUI

/// One styled screen for every phone-only Settings route or sheet when opened on Mac.
struct PhoneOnlyPage: View {
    var title = "On your phone"
    var message = "Open Life on your phone to change this setting."
    var close: (() -> Void)?

    var body: some View {
        if let close {
            PageRouter(path: .constant([Int]())) {
                scaffold.toolbar { CloseItem(close: close) }
            }
        } else {
            scaffold
        }
    }

    private var scaffold: some View {
        SettingsPageScaffold(title: title) {
            Text(message)
                .font(.line)
                .foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

extension SettingsPageView {
    @ViewBuilder func destinationContent<Content: View>(@ViewBuilder shared: () -> Content) -> some View {
        if MacSettingsAvailability.phoneOnlyPaths.contains(page) {
            switch page {
            case .more(.pendant), .ownerVoice, .ownerVoiceRecording, .ownerVoicePractice,
                .recordingPrivacy, .newVoices:
                PhoneOnlyPage(title: "Pendant", message: "Open Life on your phone to change pendant settings.")
            case .vaultPart(.cards):
                PhoneOnlyPage(
                    title: "Payment cards",
                    message: "Payment cards are kept on your phone. This Mac keeps logins only.")
            case .vaultPart(.computerPassword):
                PhoneOnlyPage(
                    title: "Computer password",
                    message: "The computer password is kept on your phone.")
            default:
                PhoneOnlyPage()
            }
        } else {
            shared()
        }
    }
}
