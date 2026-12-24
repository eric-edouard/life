import LifeUI
import SwiftUI

/// The pendant on its cord, its light as bright as it is set.
struct PendantPicture: View {
    /// The recording light's level, from 0 (off) to 1.
    var light = 0.75
    /// Hung from the top of the picture, as worn, rather than on its whole cord.
    var isHanging = false
    /// The small square one, its light a bar.
    var isSquare = false
    /// Its light spreads around it, for a page that sets how bright it is.
    var glows = true
    /// What its light shows, in the light's own colour; nil: the recording light at `light`.
    var led: Color?

    private static let box = CGSize(width: 120, height: 238)

    /// The light for a level of 0 to 100: the dimmest still shows.
    static func light(level: Int) -> Double { 0.22 + 0.78 * Double(min(max(level, 0), 100)) / 100 }

    var body: some View {
        // Hanging, it stands lower: the cord comes in from 30 above.
        let drop = isHanging ? 30.0 : 0
        let box = CGSize(width: Self.box.width, height: Self.box.height + drop)
        Canvas { context, size in
            context.scaleBy(x: size.width / box.width, y: size.height / box.height)
            context.translateBy(x: 0, y: drop)
            var cord = Path()
            if isHanging {
                cord.move(to: CGPoint(x: 12, y: -30))
                cord.addCurve(
                    to: CGPoint(x: 60, y: 146), control1: CGPoint(x: 16, y: 70), control2: CGPoint(x: 34, y: 120))
                cord.addCurve(
                    to: CGPoint(x: 108, y: -30), control1: CGPoint(x: 86, y: 120), control2: CGPoint(x: 104, y: 70))
            } else {
                cord.move(to: CGPoint(x: 60, y: 146))
                cord.addCurve(
                    to: CGPoint(x: 22, y: 40), control1: CGPoint(x: 30, y: 116), control2: CGPoint(x: 12, y: 74))
                cord.addCurve(
                    to: CGPoint(x: 98, y: 40), control1: CGPoint(x: 32, y: 8), control2: CGPoint(x: 88, y: 8))
                cord.addCurve(
                    to: CGPoint(x: 60, y: 146), control1: CGPoint(x: 108, y: 74), control2: CGPoint(x: 90, y: 116))
            }
            context.stroke(cord, with: .color(Palette.frame), lineWidth: 5)
            func disc(_ radius: Double, _ color: Color) {
                context.fill(
                    Path(ellipseIn: CGRect(x: 60 - radius, y: 176 - radius, width: radius * 2, height: radius * 2)),
                    with: .color(color))
            }
            if let led {
                disc(58, led.opacity(0.2))
            } else if glows {
                disc(20 + 40 * light, Palette.fg.opacity(light * 0.13))
            }
            guard isSquare else {
                disc(36, Palette.frame)
                disc(31, Palette.line)
                if let led { disc(8, led) } else { disc(7, Palette.fg.opacity(light)) }
                return
            }
            func plate(_ rect: CGRect, _ radius: Double, _ color: Color) {
                context.fill(Path(roundedRect: rect, cornerRadius: radius, style: .continuous), with: .color(color))
            }
            plate(CGRect(x: 28, y: 142, width: 64, height: 68), 17, Palette.frame)
            plate(CGRect(x: 33, y: 147, width: 54, height: 58), 13, Palette.line)
            plate(CGRect(x: 48, y: 192, width: 24, height: 5), 2.5, led ?? Palette.fg.opacity(light))
        }
        .aspectRatio(box, contentMode: .fit)
        // Hanging, its cord comes out of nothing rather than out of a cut.
        .mask {
            LinearGradient(
                stops: [.init(color: isHanging ? .clear : .black, location: 0), .init(color: .black, location: 0.15)],
                startPoint: .top, endPoint: .bottom)
        }
        .accessibilityHidden(true)
    }
}
