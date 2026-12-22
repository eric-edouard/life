import SwiftUI

/// A language as a pill (the design's `.val`): selected state uses a quiet warm-tinted surface + checkmark so only the
/// footer's primary action carries the solid cream fill.
struct LanguagePill: View {
    let language: String
    let on: Bool
    let act: () -> Void

    var body: some View {
        Button(action: act) {
            HStack(spacing: Brand.Spacing.xs) {
                Image(systemName: "checkmark")
                    .font(Brand.system(size: Brand.FontSize.caption, weight: .bold))
                    .foregroundStyle(Brand.ok)
                    .opacity(on ? Brand.Opacity.opaque : Brand.Opacity.hidden)
                    .frame(width: Brand.Size.actionSymbol)
                Text(language)
                    .font(Brand.sans(Brand.FontSize.largeBody, Brand.Weight.semibold))
                    .foregroundStyle(Brand.fg)
            }
            .padding(.horizontal, Brand.Spacing.l)
            .frame(height: Brand.Size.languagePill)
            .background(on ? Brand.fg.opacity(Brand.Opacity.selectedPill) : Brand.tint, in: Brand.pill)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}
