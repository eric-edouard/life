import AppKit
import LifeAppCore
import LifeWire
import SwiftUI

/// An answer as a card (the design's `.opt`): a radio, optional provider/storage mark, its name, Life's pick in blue,
/// one line of facts, its price. A card whose tap starts something at once is no choice: it has no radio, and its
/// `status` says where it stands or what the tap does.
struct OptionCard: View {
    let title: String
    var small: String?
    var fig: String?
    var figSmall: String?
    /// Whether Life's own pick is marked on it.
    var pick = false
    var provider: AIPick?
    var iconName: String?
    var isChoice = true
    var status: AICardStatus?
    let chosen: Bool
    let act: () -> Void

    var body: some View {
        Button(action: act) {
            HStack(alignment: .top, spacing: Brand.Spacing.content) {
                if isChoice {
                    Circle()
                        .fill(chosen ? Brand.fg : Brand.tint)
                        .frame(width: Brand.Size.optionIndicator, height: Brand.Size.optionIndicator)
                        .overlay {
                            if chosen {
                                Circle().fill(Brand.on).frame(width: Brand.Size.optionDot, height: Brand.Size.optionDot)
                            }
                        }
                        .padding(.top, Brand.Spacing.optical)
                }
                if let provider {
                    ProviderMark(provider: provider)
                } else if let iconName {
                    Integration.icon(iconName, size: Brand.Size.compactIntegrationIcon)
                        .padding(.top, Brand.Spacing.optical)
                }
                VStack(alignment: .leading, spacing: Brand.Spacing.optical) {
                    HStack(spacing: Brand.Spacing.compact) {
                        Text(title).font(Brand.sans(Brand.TextSize.title, Brand.Weight.bold))
                        if pick {
                            Text("Life's pick").font(Brand.sans(Brand.FontSize.caption, Brand.Weight.bold))
                                .foregroundStyle(
                                    Brand.ai)
                        }
                        if let status {
                            Text(status.rawValue).font(Brand.sans(Brand.FontSize.caption, Brand.Weight.bold))
                                .foregroundStyle(
                                    status == .inUse ? Brand.ok : status == .setUp ? Brand.ai : Brand.muted)
                        }
                    }
                    if let small {
                        Text(small)
                            .font(Brand.sans(Brand.TextSize.line))
                            .foregroundStyle(chosen ? Brand.fg.opacity(Brand.Opacity.selectedSecondary) : Brand.muted)
                            .lineSpacing(Brand.Spacing.optical)
                    }
                }
                Spacer(minLength: Brand.Size.none)
                if let fig {
                    VStack(alignment: .trailing, spacing: Brand.Spacing.optical) {
                        Text(fig).font(Brand.sans(Brand.FontSize.body, Brand.Weight.bold))
                        if let figSmall {
                            Text(figSmall)
                                .font(Brand.sans(Brand.TextSize.line))
                                .foregroundStyle(
                                    chosen ? Brand.fg.opacity(Brand.Opacity.selectedSecondary) : Brand.muted)
                        }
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
        .accessibilityAddTraits(isChoice && chosen ? .isSelected : [])
    }
}

/// Shared local provider artwork (`assets/marks`). No network request during sign-in.
internal struct ProviderMark: View {
    internal let provider: AIPick
    internal var isDeepSeek = false
    internal var size: CGFloat = Brand.Size.compactIntegrationIcon

    internal static func from(instanceId: String) -> AIPick? {
        switch instanceId {
        case "claudeAgent", "claude": .claude
        case "codex", "openai": .codexCLI
        case "openrouter", "deepseek": .openrouter
        default: nil
        }
    }

    internal static func image(named name: String) -> NSImage? {
        let directory = name == "openrouter" ? "products" : "providers"
        if let url = Bundle.main.url(
            forResource: name, withExtension: "svg", subdirectory: "life/assets/marks/\(directory)"),
            let image = NSImage(contentsOf: url)
        {
            return image
        }
        let packaged = Helper.resources.appending(path: "assets/marks/\(directory)/\(name).svg")
        if FileManager.default.fileExists(atPath: packaged.path), let image = NSImage(contentsOf: packaged) {
            return image
        }
        #if DEBUG
            let dev = URL(filePath: #filePath)
                .deletingLastPathComponent()
                .appending(path: "../../../../../assets/marks/\(directory)/\(name).svg")
                .standardized
            if FileManager.default.fileExists(atPath: dev.path), let image = NSImage(contentsOf: dev) {
                return image
            }
        #endif
        return nil
    }

    internal var body: some View {
        HStack(spacing: Brand.Spacing.optical) {
            switch provider {
            case .claude: mark("claude", color: Brand.flag)
            case .codexCLI: mark("openai", color: Brand.fg)
            case .openrouter: mark(isDeepSeek ? "deepseek" : "openrouter", color: Brand.ai)
            case .both:
                mark("claude", color: Brand.flag)
                mark("openrouter", color: Brand.ai)
            }
        }
        .padding(.top, Brand.Spacing.optical)
        .accessibilityHidden(true)
    }

    @ViewBuilder private func mark(_ name: String, color: Color) -> some View {
        if let image = Self.image(named: name) {
            Image(nsImage: image).renderingMode(.template).resizable().scaledToFit()
                .frame(width: size, height: size)
                .foregroundStyle(color)
                .accessibilityHidden(true)
        }
    }
}
