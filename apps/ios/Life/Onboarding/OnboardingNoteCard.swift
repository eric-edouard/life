import LifeWire
import LifeUI
import SwiftUI

struct OnboardingNoteCard<Footer: View>: View {
    let icon: Glyph.Mark
    let title: String
    let message: String
    var isWarning: Bool = false
    @ViewBuilder var footer: Footer

    init(
        icon: Glyph.Mark,
        title: String,
        message: String,
        isWarning: Bool = false,
        @ViewBuilder footer: () -> Footer = { EmptyView() }
    ) {
        self.icon = icon
        self.title = title
        self.message = message
        self.isWarning = isWarning
        self.footer = footer()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            HStack(alignment: .top, spacing: Metrics.Spacing.m) {
                Glyph(icon, size: 18)
                    .foregroundStyle(isWarning ? Palette.flag : Palette.muted)
                    .padding(.top, Metrics.Spacing.optical)
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    Text(title)
                        .font(.bodyStrong)
                        .foregroundStyle(Palette.fg)
                    Text(message)
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                        .lineSpacing(2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
            }
            footer
        }
        .padding(Metrics.Spacing.l)
        .card(Palette.card)
    }
}
