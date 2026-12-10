import LifeAppCore
import SwiftUI

/// A chip with no fill: the quiet way back to the random name.
struct QuietChip: View {
    let words: String
    let act: () -> Void

    var body: some View {
        Button(action: act) {
            Text(words).font(Brand.sans(Brand.TextSize.line, Brand.Weight.s600)).foregroundStyle(Brand.muted).padding(
                .horizontal, Brand.Spacing.s6
            )
            .frame(
                height: Brand.Size.s34)
        }
        .buttonStyle(.plain)
    }
}
