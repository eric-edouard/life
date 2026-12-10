import SwiftUI

/// A language as a pill (the design's `.val`): pressed when it is one of his.
struct LanguagePill: View {
    let language: String
    let on: Bool
    let act: () -> Void

    var body: some View {
        Button(action: act) {
            Text(language)
                .font(Brand.sans(Brand.FontSize.inviteLink, Brand.Weight.semibold))
                .foregroundStyle(on ? Brand.on : Brand.fg)
                .padding(.horizontal, Brand.Spacing.l)
                .frame(height: Brand.Size.languagePill)
                .background(on ? Brand.fg : Brand.tint, in: Brand.pill)
        }
        .buttonStyle(.plain)
    }
}
