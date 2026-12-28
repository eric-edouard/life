import LifeNavigation
import LifeWire
import SwiftUI

extension View {
    /// On the Mac, Settings pages have no bottom ask composer or microphone: the column's "Search or ask" field
    /// replaces them.
    func settingsPageFoot(
        ask _: SettingsAsk?,
        words _: Binding<String>,
        isFocused _: FocusState<Bool>.Binding,
        isTypingElsewhere _: Bool,
        send _: @escaping (String, MainSessionRequest.Input) -> Void
    ) -> Self {
        self
    }
}

extension SettingsFind {
    /// Excludes phone-only pages (Add a pendant, See my computer, and routes that render `PhoneOnlyPage`) from Mac
    /// Settings search.
    static func isAvailableOnPlatform(_ target: Target) -> Bool {
        switch target {
        case .pairPendant, .computerScreen:
            return false
        case .path(let path):
            switch path {
            case .area(.pendant), .more(.pendant), .phone(.phoneBackup), .phone(.permissions),
                .ownerVoice, .ownerVoiceRecording, .ownerVoicePractice:
                return false
            default:
                return true
            }
        case .setting:
            return true
        }
    }
}
