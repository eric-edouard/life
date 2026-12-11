import LifeUI
import SwiftUI

/// A page's labelled part: its caps label over its content.
internal struct SettingPart<Content: View>: View {
    internal let label: String
    @ViewBuilder internal var content: Content

    internal init(_ label: String, @ViewBuilder _ content: () -> Content) {
        self.label = label
        self.content = content()
    }

    internal var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            Caps(label)
            content
        }
    }
}
