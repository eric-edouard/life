import SwiftUI

/// Speedometer-style thinking effort indicator on a 24-unit grid: 240° track, proportional filled arc (`(i + 1) / n`),
/// center hub, and needle. With `fraction == nil`, shows only the track. Always drawn in foreground ink, never a warning color.
public struct EffortGauge: View {
    public let fraction: Double?
    public let size: CGFloat

    public init(fraction: Double?, size: CGFloat = 18) {
        self.fraction = fraction.map { min(max($0, 0), 1) }
        self.size = size
    }

    public var body: some View {
        EffortGaugeCanvas(fraction: fraction ?? -1, size: size)
            .frame(width: size, height: size)
            .accessibilityHidden(true)
    }
}

private struct EffortGaugeCanvas: View, Animatable {
    var fraction: Double
    let size: CGFloat

    var animatableData: Double {
        get { fraction }
        set { fraction = newValue }
    }

    var body: some View {
        ZStack {
            trackCanvas.opacity(0.24)
            if fraction >= 0 {
                activeCanvas
            }
        }
    }

    private var trackCanvas: some View {
        Canvas { context, canvasSize in
            let scale = min(canvasSize.width, canvasSize.height) / 24
            let center = CGPoint(x: 12 * scale, y: 14 * scale)
            let radius = 9 * scale
            let lineWidth = (size <= 16 ? 2.3 : 2.0) * scale
            var track = Path()
            track.addArc(
                center: center, radius: radius,
                startAngle: .degrees(150), endAngle: .degrees(390), clockwise: false
            )
            context.stroke(
                track, with: .foreground,
                style: StrokeStyle(lineWidth: lineWidth, lineCap: .round, lineJoin: .round)
            )
        }
    }

    private var activeCanvas: some View {
        Canvas { context, canvasSize in
            let scale = min(canvasSize.width, canvasSize.height) / 24
            let center = CGPoint(x: 12 * scale, y: 14 * scale)
            let radius = 9 * scale
            let lineWidth = (size <= 16 ? 2.3 : 2.0) * scale
            let style = StrokeStyle(lineWidth: lineWidth, lineCap: .round, lineJoin: .round)
            let clamped = min(max(fraction, 0), 1)
            let activeEnd = Angle.degrees(150 + 240 * clamped)

            var fill = Path()
            fill.addArc(
                center: center, radius: radius,
                startAngle: .degrees(150), endAngle: activeEnd, clockwise: false
            )
            context.stroke(fill, with: .foreground, style: style)

            let rad = activeEnd.radians
            let needleLength = 5.4 * scale
            var needle = Path()
            needle.move(to: center)
            needle.addLine(to: CGPoint(x: center.x + cos(rad) * needleLength, y: center.y + sin(rad) * needleLength))
            context.stroke(needle, with: .foreground, style: style)

            let hubRadius = 1.7 * scale
            context.fill(
                Path(
                    ellipseIn: CGRect(
                        x: center.x - hubRadius, y: center.y - hubRadius,
                        width: hubRadius * 2, height: hubRadius * 2
                    )),
                with: .foreground
            )
        }
    }
}
