import SwiftUI

/// Exact brand "L" silhouette from `assets/brand/life-l.svg` (492×625 aspect ratio).
nonisolated struct LifeLMark: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 492.0
        let sy = rect.height / 625.0
        func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
            // SVG uses transform="translate(0 625) scale(1 -1)" in top-down space, so invert y for SwiftUI.
            CGPoint(x: rect.minX + x * sx, y: rect.minY + (625.0 - y) * sy)
        }
        var p = Path()
        p.move(to: pt(14, 0))
        p.addQuadCurve(to: pt(12.0, 6.0), control: pt(12, 0))
        p.addQuadCurve(to: pt(14.478260869565217, 12), control: pt(12, 12))
        p.addQuadCurve(to: pt(54.95652173913044, 17.0), control: pt(40.91304347826087, 12))
        p.addQuadCurve(to: pt(76.23809523809524, 37.0), control: pt(69, 22))
        p.addQuadCurve(to: pt(88, 81), control: pt(83.47619047619048, 52))
        p.addLine(to: pt(170, 544))
        p.addQuadCurve(to: pt(168.0, 600.0), control: pt(178, 587))
        p.addQuadCurve(to: pt(119.6, 613), control: pt(158, 613))
        p.addQuadCurve(to: pt(118.0, 619.0), control: pt(118, 613))
        p.addQuadCurve(to: pt(120.24242424242425, 625), control: pt(118, 625))
        p.addQuadCurve(to: pt(170.13636363636363, 623.5), control: pt(142.66666666666666, 625))
        p.addQuadCurve(to: pt(229, 622), control: pt(197.6060606060606, 622))
        p.addQuadCurve(to: pt(290.5914634146342, 623.5), control: pt(261.1829268292683, 622))
        p.addQuadCurve(to: pt(342, 625), control: pt(320, 625))
        p.addQuadCurve(to: pt(344.0, 619.0), control: pt(344, 625))
        p.addQuadCurve(to: pt(342, 613), control: pt(344, 613))
        p.addQuadCurve(to: pt(301.0, 607.5), control: pt(315, 613))
        p.addQuadCurve(to: pt(280.2142857142857, 587.0), control: pt(287, 602))
        p.addQuadCurve(to: pt(268, 543), control: pt(273.42857142857144, 572))
        p.addLine(to: pt(187, 85))
        p.addQuadCurve(to: pt(187.5, 32.940298507462686), control: pt(180, 44.88059701492537))
        p.addQuadCurve(to: pt(223, 21), control: pt(195, 21))
        p.addLine(to: pt(249, 21))
        p.addQuadCurve(to: pt(379.0, 57.5), control: pt(323, 21))
        p.addQuadCurve(to: pt(480, 171), control: pt(435, 94))
        p.addQuadCurve(to: pt(487.0, 172.0), control: pt(482, 173))
        p.addQuadCurve(to: pt(491, 168), control: pt(492, 171))
        p.addQuadCurve(to: pt(472.4347826086956, 94.1826923076923), control: pt(483, 137))
        p.addQuadCurve(to: pt(456, 15), control: pt(461.8695652173913, 51.36538461538461))
        p.addQuadCurve(to: pt(439.553488372093, 0), control: pt(452.9162790697674, 0))
        p.closeSubpath()
        return p
    }
}

/// Seamless handoff from `UILaunchScreen` (`LaunchL` on `LaunchBg`): holds briefly, then smoothly scales the brand L
/// down while fading out onto the clean adaptive canvas before revealing the app.
struct LaunchSplashOverlay: View {
    let replayToken: Int
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var phase: Phase = .visible

    private enum Phase { case visible, fadingMark, fadingCanvas, done }

    /// Exact dimensions matching `LaunchL.imageset` (41 × 52 pt) for a 0 px handoff from SpringBoard.
    private static let markWidth: CGFloat = 41
    private static let markHeight: CGFloat = 52

    var body: some View {
        if phase != .done {
            ZStack {
                Palette.bg
                    .ignoresSafeArea()
                    .opacity(phase == .fadingCanvas ? 0 : 1)

                LifeLMark()
                    .fill(Palette.fg)
                    .frame(width: Self.markWidth, height: Self.markHeight)
                    .scaleEffect(phase == .visible || reduceMotion ? 1.0 : 0.82)
                    .opacity(phase == .visible ? 1 : 0)
            }
            .allowsHitTesting(phase != .fadingCanvas)
            .accessibilityHidden(true)
            .task(id: replayToken) {
                phase = .visible
                try? await Task.sleep(for: .milliseconds(160))
                withAnimation(Motion.splashDismiss) {
                    phase = .fadingMark
                }
                try? await Task.sleep(for: .milliseconds(260))
                withAnimation(Motion.standard) {
                    phase = .fadingCanvas
                }
                try? await Task.sleep(for: .milliseconds(300))
                phase = .done
            }
        }
    }
}
