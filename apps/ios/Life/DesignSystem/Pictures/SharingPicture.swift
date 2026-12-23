import LifeUI
import SwiftUI

/// The computer that holds his memory, and the few things that leave it.
struct SharingPicture: View {
    private static let box = CGSize(width: 138, height: 92)

    var body: some View {
        Canvas { context, size in
            context.scaleBy(x: size.width / Self.box.width, y: size.height / Self.box.height)
            for (index, flow) in [(Palette.fg, 6.6, 11.0), (Palette.ai, 3.9, 11), (Palette.ai, 2, 7)].enumerated() {
                let y = 14 + Double(index) * 32
                var path = Path()
                path.move(to: CGPoint(x: 84, y: 44))
                path.addCurve(
                    to: CGPoint(x: 126 - flow.2, y: y), control1: CGPoint(x: 100, y: 44),
                    control2: CGPoint(x: 100, y: y))
                context.stroke(path, with: .color(flow.0), lineWidth: flow.1)
                context.fill(
                    Path(ellipseIn: CGRect(x: 126 - flow.2, y: y - flow.2, width: flow.2 * 2, height: flow.2 * 2)),
                    with: .color(flow.0))
            }
        }
        .aspectRatio(Self.box, contentMode: .fit)
        .overlay(alignment: .leading) {
            GeometryReader { space in
                LaptopPicture(screen: .memory).frame(width: space.size.width * 0.7)
                    .position(x: space.size.width * 0.32, y: space.size.height * 0.5)
            }
        }
        .accessibilityHidden(true)
    }
}
