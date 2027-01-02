import LifeWire
import SwiftUI
import UIKit

public struct OpenInAppLink: View {
    public let title: String
    public let url: URL
    @Environment(\.dynamicTypeSize) private var typeSize

    public init(_ title: String, url: URL) { (self.title, self.url) = (title, url) }

    public var body: some View {
        Link(destination: url) {
            HStack(spacing: Metrics.Spacing.xs / 2) {
                Text(title).font(.lineStrong)
                Glyph(.open, size: Metrics.Chat.badge)
            }
            .foregroundStyle(Palette.ai)
            .frame(minHeight: Metrics.tapTarget)
            .contentShape(.rect)
        }
        .accessibilityLabel(title)
        .accessibilityHint("Opens another app")
        .accessibilityAddTraits(.isLink)
        .padding(.vertical, -reach)
    }

    /// How far the tap frame runs past the words, above and below.
    private var reach: CGFloat {
        max(0, (Metrics.tapTarget - TypeStep.lineStrong.uiFont(at: typeSize).lineHeight) / 2)
    }
}
