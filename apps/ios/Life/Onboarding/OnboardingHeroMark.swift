import LifeWire
import LifeUI
import SwiftUI

struct OnboardingHeroMark: View {
    let kind: OnboardingVisualKind
    var pendantShapeIndex: Int = 0
    var size: CGFloat = 34

    var body: some View {
        glyph
            .foregroundStyle(Palette.fg)
            .frame(height: size + 12)
            .accessibilityHidden(true)
    }

    @ViewBuilder private var glyph: some View {
        switch kind {
        case .pair:
            Glyph(.mac, size: size + 2)
        case .access(.notifications):
            Glyph(.bell, size: size + 2)
        case .access(.pendant):
            // Clean silhouette echo: circle for Omi (0), rounded square for Limitless (1).
            ZStack {
                if pendantShapeIndex == 1 {
                    RoundedRectangle(cornerRadius: Metrics.Radius.control)
                        .stroke(Palette.fg, lineWidth: 1.8)
                        .frame(width: size, height: size)
                } else {
                    Circle()
                        .stroke(Palette.fg, lineWidth: 1.8)
                        .frame(width: size + 2, height: size + 2)
                }
                Circle()
                    .fill(Palette.fg)
                    .frame(width: Metrics.flagDot, height: Metrics.flagDot)
            }
            .motion(Motion.standard, value: pendantShapeIndex)
        case .access(.location):
            Glyph(.pin, size: size + 2)
        case .access(.microphone):
            // Exact microphone glyph used in the input bar (`DictationField`).
            Glyph(.mic, size: size + 2)
        case .access(.health):
            Glyph(.heart, size: size + 2)
        case .allSet:
            EmptyView()
        }
    }
}
