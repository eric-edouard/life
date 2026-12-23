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
                // What to look for, where it will be.
                LaptopPicture(screen: .blank)
                    .overlay {
                        GeometryReader { space in
                            let scale = space.size.width / LaptopPicture.box.width
                            CodePicture()
                                .frame(width: LaptopPicture.glass.height * scale * 0.72)
                                .aspectRatio(1, contentMode: .fit)
                                .position(x: LaptopPicture.glass.midX * scale, y: LaptopPicture.glass.midY * scale)
                        }
                    }
                    .padding(Metrics.Spacing.xxl)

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

/// A code as Life's window shows it, drawn: it holds nothing.
private struct CodePicture: View {
    var body: some View {
        Canvas { context, size in
            context.scaleBy(x: size.width / 13, y: size.height / 13)
            func fill(_ x: Int, _ y: Int, _ side: Int, _ color: Color) {
                context.fill(Path(CGRect(x: x, y: y, width: side, height: side)), with: .color(color))
            }
            for (x, y) in [(0, 0), (8, 0), (0, 8)] {
                fill(x, y, 5, Palette.fg)
                fill(x + 1, y + 1, 3, Palette.paper)
                fill(x + 2, y + 2, 1, Palette.fg)
            }
            for x in 0..<13 {
                for y in 0..<13 where (x * 7 + y * 5 + x * y) % 3 == 0 {
                    let isFinder = x < 6 && y < 6 || x > 6 && y < 6 || x < 6 && y > 6
                    if !isFinder { fill(x, y, 1, Palette.fg) }
                }
            }
        }
        .accessibilityHidden(true)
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
