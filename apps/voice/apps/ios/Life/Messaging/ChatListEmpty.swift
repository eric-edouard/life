import LifeReadState
import LifeWire
import LifeUI
import SwiftUI
import UIKit

struct ChatListEmpty: View {
    let title: String
    let message: String
    var mark: Glyph.Mark = .bubble

    var body: some View {
        VStack(spacing: Metrics.Spacing.s) {
            Glyph(mark, size: Metrics.Chat.rowFace / 2).foregroundStyle(Palette.muted)
                .frame(width: Metrics.Chat.rowFace, height: Metrics.Chat.rowFace)
                .background(Palette.tint, in: .circle)
                .padding(.bottom, Metrics.Spacing.xs)
            Text(title).font(.header).foregroundStyle(Palette.fg)
            Text(message).font(.body15).foregroundStyle(Palette.muted)
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
        .padding(.horizontal, Metrics.Spacing.xl).padding(.top, Metrics.Spacing.xl).padding(.bottom, Metrics.Spacing.l)
        .accessibilityElement(children: .combine)
    }
}
