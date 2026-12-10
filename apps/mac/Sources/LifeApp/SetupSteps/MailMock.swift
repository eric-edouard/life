import SwiftUI

/// The TestFlight invite as it lands in his mail (the design's `.mail`): a light card on Life's dark page, in the light theme's tokens.
struct MailMock: View {
    var body: some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.s8) {
            Text("From TestFlight · now").font(Brand.sans(Brand.TextSize.meta)).foregroundStyle(Brand.Light.muted)
            Text("You're invited to test Life").font(Brand.sans(Brand.TextSize.heading, Brand.Weight.s650))
                .foregroundStyle(
                    Brand.Light.fg)
            HStack(spacing: Brand.Spacing.s10) {
                Image(nsImage: Brand.lifeL)
                    .renderingMode(.template)
                    .resizable()
                    .scaledToFit()
                    .frame(width: Brand.Size.s18, height: Brand.Size.s18)
                    .foregroundStyle(Brand.Light.on)
                    .frame(width: Brand.Size.s34, height: Brand.Size.s34)
                    .background(Brand.Light.ai, in: RoundedRectangle(cornerRadius: Brand.Radius.s8))
                VStack(alignment: .leading, spacing: Brand.Spacing.s1) {
                    Text("Life").font(Brand.sans(Brand.TextSize.heading, Brand.Weight.s650))
                    Text("for iPhone").font(Brand.sans(Brand.TextSize.meta))
                }
                .foregroundStyle(Brand.Light.fg)
            }
            Text("View in TestFlight")
                .font(Brand.sans(Brand.FontSize.s12_5, Brand.Weight.s650))
                .foregroundStyle(Brand.Light.on)
                .padding(.horizontal, Brand.Spacing.s14)
                .frame(height: Brand.Size.s28)
                .background(Brand.Light.ai, in: Brand.pill)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(Brand.Spacing.s14)
        .background(Brand.Light.bg, in: RoundedRectangle(cornerRadius: Brand.block))
    }
}
