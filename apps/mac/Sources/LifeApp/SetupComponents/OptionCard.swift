import SwiftUI

/// An answer as a card (the design's `.opt`): a radio, its name, Life's pick in blue, one line of facts, its price.
struct OptionCard: View {
    let title: String
    var small: String?
    var fig: String?
    var figSmall: String?
    /// Whether Life's own pick is marked on it.
    var pick = false
    let chosen: Bool
    let act: () -> Void

    var body: some View {
        Button(action: act) {
            HStack(alignment: .top, spacing: Brand.Spacing.iconText) {
                Circle()
                    .fill(chosen ? Brand.fg : Brand.tint)
                    .frame(width: Brand.Size.sourceCheckbox, height: Brand.Size.sourceCheckbox)
                    .overlay {
                        if chosen {
                            Circle().fill(Brand.on).frame(width: Brand.Size.statusDot, height: Brand.Size.statusDot)
                        }
                    }
                    .padding(.top, Brand.Spacing.optical)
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
                        Text(fig).font(Brand.sans(Brand.FontSize.signInBody, Brand.Weight.bold))
                        if let figSmall { Text(figSmall).font(Brand.sans(Brand.TextSize.line)) }
                    }
                }
            }
            .padding(.vertical, Brand.Spacing.iconText)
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
