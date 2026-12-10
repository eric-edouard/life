import LifeWire
import LifeUI
import SwiftUI
import UIKit

struct EarlierDraftRow: View {
    let words: String
    var why = String(localized: "Earlier draft")
    var face: ItemFace?
    var icon = Glyph.Mark.bubble

    var body: some View {
        HStack(spacing: Metrics.Spacing.m) {
            ItemDisc(face: face, icon: icon)
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs / 2) {
                Text(words).font(.bodyStrong)
                Text(why).font(.line).foregroundStyle(Palette.muted)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading).opacity(Metrics.Opacity.earlier)
        .accessibilityElement(children: .combine)
    }
}
