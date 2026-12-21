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
                if on {
                    Image(systemName: "checkmark")
                        .font(.system(size: 11, weight: .bold))
                        .foregroundStyle(Brand.ok)
                }
                Text(language)
                    .font(Brand.sans(Brand.FontSize.largeBody, Brand.Weight.semibold))
                    .foregroundStyle(Brand.fg)
            }
            .padding(.horizontal, Brand.Spacing.l)
            .frame(height: Brand.Size.languagePill)
            .background(on ? Brand.fg.opacity(0.18) : Brand.tint, in: Brand.pill)
        }
        .buttonStyle(.plain)
    }
}
