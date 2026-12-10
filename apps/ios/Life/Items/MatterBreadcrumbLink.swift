import LifeWire
import LifeUI
import SwiftUI

struct MatterBreadcrumbLink: View {
    @Environment(\.dynamicTypeSize) private var typeSize: DynamicTypeSize

    let title: String
    let open: () -> Void

    var body: some View {
        Button {
            open()
        } label: {
            HStack(spacing: Metrics.Spacing.xs) {
                Text(title)
                    .font(.lineStrong)
                    .foregroundStyle(Palette.muted)
                    .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
                Glyph(.fold, size: 12)
                    .rotationEffect(.degrees(90))
                    .foregroundStyle(Palette.muted)
            }
            .padding(.horizontal, Metrics.Spacing.m)
            .padding(.vertical, Metrics.Spacing.xs)
            .pillFill(Palette.tint)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Open matter \(title)")
    }
}
