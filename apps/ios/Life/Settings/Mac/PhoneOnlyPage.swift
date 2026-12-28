import LifeNavigation
import LifeUI
import SwiftUI

/// One styled screen for every phone-only Settings route or sheet when opened on Mac.
struct PhoneOnlyPage: View {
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
        SettingsPageScaffold(title: "On your phone") {
            Text(message)
                .font(.line)
                .foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

extension SettingsPageView {
    @ViewBuilder func destinationContent<Content: View>(@ViewBuilder shared: () -> Content) -> some View {
        switch page {
        case .more(.pendant), .area(.pendant), .phone(.phoneBackup), .phone(.permissions),
            .ownerVoice, .ownerVoiceRecording, .ownerVoicePractice:
            PhoneOnlyPage()
        default: shared()
        }
    }
}
