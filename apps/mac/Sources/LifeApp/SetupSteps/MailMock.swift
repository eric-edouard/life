import SwiftUI

/// The TestFlight invite as it lands in his mail (the design's `.mail`): a light card on Life's dark page, in the light theme's tokens.
struct MailMock: View {
    var body: some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.s) {
            Text("From TestFlight · now").font(Brand.sans(Brand.TextSize.meta)).foregroundStyle(Brand.Light.muted)
            Text("You're invited to test Life").font(Brand.sans(Brand.TextSize.heading, Brand.Weight.bold))
                .foregroundStyle(
                    Brand.Light.fg)
            HStack(spacing: Brand.Spacing.row) {
                Image(nsImage: Brand.lifeL)
                    .renderingMode(.template)
                    .resizable()
                    .scaledToFit()
                    .frame(width: Brand.Size.mailMark, height: Brand.Size.mailMark)
                    .foregroundStyle(Brand.mailInk)
                    .frame(width: Brand.Size.mailBadge, height: Brand.Size.mailBadge)
                    .background(Brand.Light.ai, in: RoundedRectangle(cornerRadius: Brand.Radius.field))
                VStack(alignment: .leading, spacing: Brand.Spacing.hairlineGap) {
                    Text("Life").font(Brand.sans(Brand.TextSize.heading, Brand.Weight.bold))
                    Text("for iPhone").font(Brand.sans(Brand.TextSize.meta))
                }
                .foregroundStyle(Brand.Light.fg)
            }
            Text("View in TestFlight")
                .font(Brand.sans(Brand.FontSize.small, Brand.Weight.bold))
                .foregroundStyle(Brand.mailInk)
                .padding(.horizontal, Brand.Spacing.content)
                .frame(height: Brand.Size.compactControlHeight)
                .background(Brand.Light.ai, in: Brand.pill)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(Brand.Spacing.content)
        .background(Brand.Light.bg, in: RoundedRectangle(cornerRadius: Brand.block))
    }
}
