import LifeUI
import SwiftUI

struct PairMenuBarInstruction: View {
    var body: some View {
        VStack(spacing: Metrics.Spacing.xs / 2) {
            HStack(spacing: Metrics.Spacing.xs + Metrics.Spacing.hairlineGap) {
                Text("Click")
                ZStack {
                    RoundedRectangle(cornerRadius: Metrics.Onboarding.menuBarChipRadius)
                        .fill(Palette.tint)
                        .frame(width: Metrics.Spacing.xl, height: Metrics.Radius.sheet)
                    Glyph(.life, size: Metrics.Onboarding.menuBarGlyph)
                        .foregroundStyle(Palette.fg)
                }
                .accessibilityLabel(GlanceCopy.life)
                Text("in your computer’s menu bar,")
            }
            Text("then Pair an app.")
        }
        .font(.onboardingLead)
        .foregroundStyle(Palette.muted)
        .multilineTextAlignment(.center)
        .fixedSize(horizontal: false, vertical: true)
    }
}
