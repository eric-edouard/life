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
                    .frame(width: Brand.Size.stepSymbol, height: Brand.Size.stepSymbol)
                    .foregroundStyle(Brand.mailInk)
                    .frame(width: Brand.Size.controlHeight, height: Brand.Size.controlHeight)
                    .background(Brand.Light.ai, in: RoundedRectangle(cornerRadius: Brand.Radius.field))
                VStack(alignment: .leading, spacing: Brand.Spacing.rule) {
                    Text("Life").font(Brand.sans(Brand.TextSize.heading, Brand.Weight.bold))
                    Text("for iPhone").font(Brand.sans(Brand.TextSize.meta))
                }
                .foregroundStyle(Brand.Light.fg)
            }
            Text("View in TestFlight")
                .font(Brand.sans(Brand.FontSize.smallChip, Brand.Weight.bold))
                .foregroundStyle(Brand.mailInk)
                .padding(.horizontal, Brand.Spacing.iconText)
                .frame(height: Brand.Size.smallIcon)
                .background(Brand.Light.ai, in: Brand.pill)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(Brand.Spacing.iconText)
        .background(Brand.Light.bg, in: RoundedRectangle(cornerRadius: Brand.block))
    }
}
