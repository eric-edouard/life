import LifeUI
import SwiftUI

/// The computer: Life's mark or a lock on its screen, the memory it holds as dots, or a dark screen.
struct LaptopPicture: View {
    enum Screen { case life, memory, dark, locked, blank }

    var screen = Screen.life

    static let box = CGSize(width: 200, height: 132)
    /// Its screen in `box`, where a real one is drawn (`ComputerStill`).
    static let glass = CGRect(x: 25, y: 7, width: 150, height: 98)
    static let glassRadius = 5.0
    private static let dots = [0.35, 0.9, 0.6, 1, 0.5]

    var body: some View {
        Canvas { context, size in
            context.scaleBy(x: size.width / Self.box.width, y: size.height / Self.box.height)
            func fill(_ rect: CGRect, _ radius: Double, _ color: Color) {
                context.fill(
                    Path(roundedRect: rect, cornerRadius: radius, style: .continuous), with: .color(color))
            }
            fill(CGRect(x: 18, y: 0, width: 164, height: 112), 11, Palette.frame)
            fill(Self.glass, Self.glassRadius, screen == .dark ? .black : Palette.paper)
            if screen == .memory {
                for index in 0..<84 {
                    let center = CGPoint(
                        x: 36 + Double(index % 14) * 9.85, y: 20 + Double(index / 14) * 14.5)
                    context.fill(
                        Path(ellipseIn: CGRect(x: center.x - 2.7, y: center.y - 2.7, width: 5.4, height: 5.4)),
                        with: .color(Palette.fg.opacity(Self.dots[index * 7 % 5])))
                }
            }
            let base = UnevenRoundedRectangle(
                topLeadingRadius: 4, bottomLeadingRadius: 14, bottomTrailingRadius: 14, topTrailingRadius: 4)
            context.fill(
                base.path(in: CGRect(x: 0, y: 114, width: 200, height: 16)), with: .color(Palette.line))
        }
        .aspectRatio(Self.box, contentMode: .fit)
        .overlay {
            if screen == .life {
                GeometryReader { space in
                    Glyph(.life, size: space.size.width * 0.24).foregroundStyle(Palette.fg)
                        .position(x: space.size.width / 2, y: space.size.height * 0.425)
                }
            } else if screen == .locked {
                GeometryReader { space in
                    Glyph(.lock, size: space.size.height * 0.36).foregroundStyle(Palette.fg)
                        .position(x: space.size.width / 2, y: space.size.height * 0.425)
                }
            }
        }
        .accessibilityHidden(true)
    }
}
