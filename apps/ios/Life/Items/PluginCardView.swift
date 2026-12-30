import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

extension RequestForOwner.PluginCard.FactIcon {
    /// Life glyph for each plugin card fact icon; unknown icons fall back to a neutral info glyph.
    var glyphMark: Glyph.Mark {
        switch self {
        case .microphone: .mic
        case .chat: .chat
        case .memory: .doc
        case .money: .card
        case .network: .wifi
        case .computer: .computer
        case .tool: .apps
        case .unknown: .info
        }
    }
}

/// Full-screen body for a plugin approval card: large product tile, headline question, plain description,
/// and the manifest-derived facts as plain rows with accent-tinted glyphs. Never draws raw `context`.
struct PluginCardContent: View {
    private static let heroTileSize: CGFloat = 76
    private static let factGlyphSize: CGFloat = 22
    private static let factIconColumn: CGFloat = 24

    let plugin: RequestForOwner.PluginCard
    let headline: String
    let state: ItemState
    let stateLine: String?

    private var accent: Color {
        ProductTile.accentColor(plugin.appearance?.accent) ?? Palette.ai
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                ProductTile(
                    product: nil,
                    name: plugin.name,
                    size: Self.heroTileSize,
                    isOn: true,
                    appearance: plugin.appearance
                )
                .padding(.bottom, Metrics.Spacing.content)

                Text(headline)
                    .font(.profileName)
                    .foregroundStyle(Palette.fg)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)

                if let description = plugin.description?.trimmingCharacters(in: .whitespacesAndNewlines),
                    !description.isEmpty
                {
                    Text(description)
                        .font(.titleLight)
                        .foregroundStyle(Palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }

                if let stateLine, !stateLine.isEmpty {
                    HStack(spacing: Metrics.Spacing.xs) {
                        if state == .settled {
                            Glyph(.tick, size: 13)
                                .foregroundStyle(Palette.ok)
                                .accessibilityLabel(UICopy.settled)
                        } else if state == .queued {
                            Glyph(.clock, size: 13)
                                .foregroundStyle(Palette.muted)
                        }
                        Text(stateLine)
                            .font(.line)
                            .foregroundStyle(Palette.muted)
                    }
                    .padding(.top, Metrics.Spacing.xs)
                }
            }
            .arrivesAfterLoading(1)

            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                ForEach(Array(plugin.facts.enumerated()), id: \.offset) { _, fact in
                    factRow(fact)
                }
            }
            .arrivesAfterLoading(2)
        }
    }

    private func factRow(_ fact: RequestForOwner.PluginCard.Fact) -> some View {
        HStack(alignment: .top, spacing: Metrics.Spacing.content) {
            Glyph(fact.icon.glyphMark, size: Self.factGlyphSize)
                .foregroundStyle(accent)
                .frame(width: Self.factIconColumn, height: Self.factIconColumn)
                .padding(.top, Metrics.Spacing.optical)
                .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                Text(fact.title)
                    .font(.rowTitle)
                    .foregroundStyle(Palette.fg)
                    .fixedSize(horizontal: false, vertical: true)

                if let detail = fact.detail?.trimmingCharacters(in: .whitespacesAndNewlines), !detail.isEmpty {
                    Text(detail)
                        .font(.body15)
                        .foregroundStyle(Palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityElement(children: .combine)
    }
}
