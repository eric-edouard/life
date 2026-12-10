import LifeUI
import SwiftUI

/// A row's value in `note` and a chevron: for a row that opens a page or a menu.
struct RowValue: View {
    var text: String?
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.isFadedAsBlock) private var isFadedAsBlock

    var body: some View {
        HStack(spacing: Metrics.Spacing.s) {
            if let text { Text(text).font(.line).foregroundStyle(Palette.muted) }
            Image(systemName: "chevron.forward").font(.heading)
                .foregroundStyle(Palette.muted).accessibilityHidden(true)
        }
        .opacity(isEnabled || isFadedAsBlock ? 1 : Metrics.Opacity.faded)
        .frame(minHeight: Metrics.tapTarget)
    }
}
