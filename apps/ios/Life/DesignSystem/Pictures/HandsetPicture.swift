import LifeUI
import SwiftUI

/// The phone, with one notification lit and one dimmed.
struct HandsetPicture: View {
    private static let box = CGSize(width: 76, height: 150)

    var body: some View {
        Canvas { context, size in
            context.scaleBy(x: size.width / Self.box.width, y: size.height / Self.box.height)
            func bar(_ rect: CGRect, _ radius: Double, _ color: Color) {
                context.fill(
                    Path(roundedRect: rect, cornerRadius: radius, style: .continuous), with: .color(color))
            }
            bar(CGRect(x: 0, y: 0, width: 76, height: 150), 17, Palette.frame)
            bar(CGRect(x: 4, y: 4, width: 68, height: 142), 13, Palette.paper)
            bar(CGRect(x: 28, y: 9, width: 20, height: 5), 2.5, Palette.frame)
            bar(CGRect(x: 10, y: 44, width: 56, height: 17), 6, Palette.fg)
            bar(CGRect(x: 10, y: 66, width: 56, height: 17), 6, Palette.fg.opacity(Metrics.Opacity.wash * 1.8))
        }
        .aspectRatio(Self.box, contentMode: .fit)
        .accessibilityHidden(true)
    }
}
