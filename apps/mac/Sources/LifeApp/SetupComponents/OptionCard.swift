import LifeAppCore
import SwiftUI

/// An answer as a card (the design's `.opt`): a radio, its name, Life's pick in blue, one line of facts, its price.
struct OptionCard: View {
    let title: String
    var small: String?
    var fig: String?
    var figSmall: String?
    /// Whether Life's own pick is marked on it.
    var pick = false
    var provider: AIPick?
    let chosen: Bool
    let act: () -> Void

    var body: some View {
        Button(action: act) {
            HStack(alignment: .top, spacing: Brand.Spacing.content) {
                Circle()
                    .fill(chosen ? Brand.fg : Brand.tint)
                    .frame(width: Brand.Size.optionIndicator, height: Brand.Size.optionIndicator)
                    .overlay {
                        if chosen {
                            Circle().fill(Brand.on).frame(width: Brand.Size.optionDot, height: Brand.Size.optionDot)
                        }
                    }
                    .padding(.top, Brand.Spacing.optical)
                if let provider {
                    ProviderMark(provider: provider)
                }
                VStack(alignment: .leading, spacing: Brand.Spacing.optical) {
                    HStack(spacing: Brand.Spacing.compact) {
                        Text(title).font(Brand.sans(Brand.TextSize.title, Brand.Weight.bold))
                        if pick {
                            Text("Life's pick").font(Brand.sans(Brand.FontSize.caption, Brand.Weight.bold))
                                .foregroundStyle(
                                    Brand.ai)
                        }
                    }
                    if let small {
                        Text(small).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.muted).lineSpacing(
                            Brand.Spacing.optical)
                    }
                }
                Spacer(minLength: Brand.Size.none)
                if let fig {
                    VStack(alignment: .trailing, spacing: Brand.Spacing.optical) {
                        Text(fig).font(Brand.sans(Brand.FontSize.body, Brand.Weight.bold))
                        if let figSmall { Text(figSmall).font(Brand.sans(Brand.TextSize.line)) }
                    }
                }
            }
            .padding(.vertical, Brand.Spacing.content)
            .padding(.horizontal, Brand.Spacing.l)
            .background {
                ZStack {
                    RoundedRectangle(cornerRadius: Brand.block).fill(Brand.tile)
                    if chosen {
                        RoundedRectangle(cornerRadius: Brand.block).fill(Brand.fg.opacity(Brand.Opacity.selectedOption))
                    }
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .multilineTextAlignment(.leading)
    }
}

/// The helper packages these marks with the fonts. No network request during sign-in.
private struct ProviderMark: View {
    let provider: AIPick

    var body: some View {
        HStack(spacing: Brand.Spacing.optical) {
            switch provider {
            case .claude: mark("claude", color: Brand.flag)
            case .codexCLI: mark("openai", color: Brand.fg)
            case .openrouter: mark("deepseek", color: Brand.ai)
            case .both:
                mark("claude", color: Brand.flag)
                mark("deepseek", color: Brand.ai)
            }
        }
        .accessibilityHidden(true)
    }

    @ViewBuilder private func mark(_ name: String, color: Color) -> some View {
        if let url = Bundle.main.url(
            forResource: name, withExtension: "svg", subdirectory: "life/assets/marks/providers"),
            let image = NSImage(contentsOf: url)
        {
            Image(nsImage: image).renderingMode(.template).resizable().scaledToFit()
                .frame(width: Brand.Size.smallIcon, height: Brand.Size.smallIcon)
                .foregroundStyle(color)
                .accessibilityHidden(true)
        }
    }
}
