import LifeWire
import LifeUI
import SwiftUI

struct OnboardingPairStage<LivePreview: View>: View {
    let scannerState: InlineScannerState
    @ViewBuilder var livePreview: LivePreview

    private let viewfinderSize: CGFloat = Metrics.Onboarding.viewfinder

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: Metrics.Radius.sheet)
        return ZStack {
            switch scannerState {
            case .live:
                livePreview
                    .clipShape(shape)
                ReticleCorners(armLength: Metrics.Onboarding.reticleArm, cornerRadius: Metrics.Onboarding.reticleCorner)
                    .stroke(
                        Color.white.opacity(1 - Metrics.Opacity.wash),
                        style: StrokeStyle(lineWidth: Metrics.Stroke.reticleLive, lineCap: .round)
                    )
                    .padding(Metrics.Spacing.l)
                    .allowsHitTesting(false)

            case .notAsked:
                shape.fill(Palette.card)
                ReticleCorners(armLength: Metrics.Onboarding.reticleArm, cornerRadius: Metrics.Onboarding.reticleCorner)
                    .stroke(
                        Palette.muted.opacity(Metrics.Opacity.pending / 2),
                        style: StrokeStyle(lineWidth: Metrics.Stroke.reticleIdle, lineCap: .round)
                    )
                    .padding(Metrics.Spacing.l)
                Glyph(.camera, size: 34)
                    .foregroundStyle(Palette.muted)

            case .denied:
                shape.fill(Palette.card)
                VStack(spacing: Metrics.Spacing.s) {
                    Glyph(.camera, size: 28)
                        .foregroundStyle(Palette.flag)
                    Text("Camera is off")
                        .font(.lineStrong)
                        .foregroundStyle(Palette.fg)
                }
                .padding(Metrics.Spacing.l)
            }
        }
        .frame(width: viewfinderSize, height: viewfinderSize)
        .motion(Motion.onboardingStep, value: scannerState)
    }
}

nonisolated private struct ReticleCorners: Shape {
    var armLength: CGFloat = Metrics.Onboarding.reticleArm
    var cornerRadius: CGFloat = Metrics.Onboarding.reticleShapeCorner

    func path(in rect: CGRect) -> Path {
        var path = Path()
        let r = min(cornerRadius, armLength)
        let a = armLength

        path.move(to: CGPoint(x: rect.minX, y: rect.minY + a))
        path.addLine(to: CGPoint(x: rect.minX, y: rect.minY + r))
        path.addQuadCurve(to: CGPoint(x: rect.minX + r, y: rect.minY), control: CGPoint(x: rect.minX, y: rect.minY))
        path.addLine(to: CGPoint(x: rect.minX + a, y: rect.minY))

        path.move(to: CGPoint(x: rect.maxX - a, y: rect.minY))
        path.addLine(to: CGPoint(x: rect.maxX - r, y: rect.minY))
        path.addQuadCurve(to: CGPoint(x: rect.maxX, y: rect.minY + r), control: CGPoint(x: rect.maxX, y: rect.minY))
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.minY + a))

        path.move(to: CGPoint(x: rect.maxX, y: rect.maxY - a))
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY - r))
        path.addQuadCurve(to: CGPoint(x: rect.maxX - r, y: rect.maxY), control: CGPoint(x: rect.maxX, y: rect.maxY))
        path.addLine(to: CGPoint(x: rect.maxX - a, y: rect.maxY))

        path.move(to: CGPoint(x: rect.minX + a, y: rect.maxY))
        path.addLine(to: CGPoint(x: rect.minX + r, y: rect.maxY))
        path.addQuadCurve(to: CGPoint(x: rect.minX, y: rect.maxY - r), control: CGPoint(x: rect.minX, y: rect.maxY))
        path.addLine(to: CGPoint(x: rect.minX, y: rect.maxY - a))

        return path
    }
}
