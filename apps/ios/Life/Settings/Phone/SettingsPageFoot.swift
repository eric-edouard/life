import LifeNavigation
import LifeUI
import LifeWire
import SwiftUI

extension View {
    func settingsPageFoot(
        ask: SettingsAsk?,
        words: Binding<String>,
        isFocused: FocusState<Bool>.Binding,
        isTypingElsewhere: Bool,
        send: @escaping (String, MainSessionRequest.Input) -> Void
    ) -> some View {
        safeAreaBar(edge: .bottom, spacing: Metrics.Spacing.zero) {
            if let ask, !isTypingElsewhere {
                SettingsAskComposer(ask: ask, words: words, isFocused: isFocused, send: send)
            }
        }
    }
}

extension SettingsFind {
    static func isAvailableOnPlatform(_ target: Target) -> Bool { true }
}
