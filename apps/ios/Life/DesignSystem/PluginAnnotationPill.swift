import LifeUI
import LifeWire
import SwiftUI
import UIKit

/// One quiet capsule pill for a plugin annotation; tapping opens its detail sheet.
struct PluginAnnotationPill: View {
    let annotation: PluginAnnotation
    let onTap: (PluginAnnotation) -> Void

    var body: some View {
        let colors = Self.colors(for: annotation.tone)
        Button {
            onTap(annotation)
        } label: {
            HStack(spacing: Metrics.Spacing.xs) {
                if let symbol = annotation.symbol, UIImage(systemName: symbol) != nil {
                    Image(systemName: symbol).font(.meta)
                }
                Text(annotation.label).font(.meta).lineLimit(1)
            }
            .foregroundStyle(colors.fg)
            .padding(.horizontal, Metrics.Spacing.s)
            .padding(.vertical, Metrics.Spacing.xs)
            .background(colors.bg, in: .capsule)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(annotation.label)
    }

    private static func colors(for tone: PluginAnnotation.Tone) -> (fg: Color, bg: Color) {
        switch tone {
        case .info: (Palette.ai, Palette.ai.opacity(Metrics.Opacity.wash))
        case .caution: (Palette.warn, Palette.warn.opacity(Metrics.Opacity.wash))
        case .warning: (Palette.flag, Palette.flag.opacity(Metrics.Opacity.wash))
        case .neutral, .unknown: (Palette.muted, Palette.wash)
        }
    }
}

/// Horizontal scrolling row of plugin annotation pills shared across messages, chats, drafts, people, and matters.
struct PluginAnnotationPills: View {
    let annotations: [PluginAnnotation]
    var alignment: Alignment = .leading
    let onTap: (PluginAnnotation) -> Void

    var body: some View {
        if !annotations.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: Metrics.Spacing.xs) {
                    ForEach(Array(annotations.enumerated()), id: \.offset) { _, annotation in
                        PluginAnnotationPill(annotation: annotation, onTap: onTap)
                    }
                }
                .frame(maxWidth: .infinity, alignment: alignment)
            }
        }
    }
}
