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
            HStack(alignment: .top, spacing: Brand.Spacing.s14) {
                Circle()
                    .fill(chosen ? Brand.fg : Brand.tint)
                    .frame(width: Brand.Size.s20, height: Brand.Size.s20)
                    .overlay {
                        if chosen { Circle().fill(Brand.on).frame(width: Brand.Size.s8, height: Brand.Size.s8) }
                    }
                    .padding(.top, Brand.Spacing.s2)
                VStack(alignment: .leading, spacing: Brand.Spacing.s2) {
                    HStack(spacing: Brand.Spacing.s6) {
                        Text(title).font(Brand.sans(Brand.TextSize.title, Brand.Weight.s650))
                        if pick {
                            Text("Life's pick").font(Brand.sans(Brand.FontSize.s12, Brand.Weight.s650)).foregroundStyle(
                                Brand.ai)
                        }
                    }
                    if let small {
                        Text(small).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.muted).lineSpacing(
                            Brand.Spacing.s2)
                    }
                }
                Spacer(minLength: Brand.Size.s0)
                if let fig {
                    VStack(alignment: .trailing, spacing: Brand.Spacing.s2) {
                        Text(fig).font(Brand.sans(Brand.FontSize.s14, Brand.Weight.s650))
                        if let figSmall { Text(figSmall).font(Brand.sans(Brand.TextSize.line)) }
                    }
                }
            }
            .padding(.vertical, Brand.Spacing.s14)
            .padding(.horizontal, Brand.Spacing.s16)
            .background {
                ZStack {
                    RoundedRectangle(cornerRadius: Brand.block).fill(Brand.tile)
                    if chosen {
                        RoundedRectangle(cornerRadius: Brand.block).fill(Brand.fg.opacity(Brand.Opacity.s0_09))
                    }
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .multilineTextAlignment(.leading)
    }
}
