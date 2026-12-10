import LifeConnector
import LifeUI
import SwiftUI

/// The label of an in-app navigation link (decision 85).
enum TextLink {
    static func label(_ title: String) -> some View {
        HStack(spacing: Metrics.Spacing.xs) {
            Text(title)
            Image(systemName: "chevron.right")
        }
        .font(.heading).foregroundStyle(Palette.fg).frame(minHeight: Metrics.tapTarget)
    }
}
