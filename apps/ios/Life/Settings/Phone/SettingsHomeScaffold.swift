import LifeNavigation
import LifeUI
import SwiftUI

/// iPhone Settings home uses the unchanged `SettingsPageScaffold` with no Mac overview branch in its view type.
struct SettingsHomeScaffold<Content: View>: View {
    let title: String
    var titleFont = TypeStep.settingsTitle
    var question: String?
    var bar: String?
    var ask: SettingsAsk?
    @ViewBuilder let content: Content

    var body: some View {
        SettingsPageScaffold(title: title, titleFont: titleFont, question: question, bar: bar, ask: ask) {
            content
        }
    }
}
