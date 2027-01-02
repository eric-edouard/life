import LifeNavigation
import LifeSettingsMeta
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
    /// Excludes phone-only pages and settings (`MacSettingsAvailability`) from Mac Settings search.
    static func isAvailableOnPlatform(_ target: Target) -> Bool {
        switch target {
        case .pairPendant, .computerScreen, .newPhone:
            return false
        case .path(let path):
            return MacSettingsAvailability.isPathAvailable(path)
        case .setting(let key):
            return MacSettingsAvailability.isSettingAvailable(key)
        }
    }
}
