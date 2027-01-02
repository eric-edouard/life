import LifeSettingsMeta
import LifeNavigation
import LifeUI
import SwiftUI

/// The computer that holds his memory, and the first few who receive something from it, each by its own mark.
struct SharingPicture: View {
    /// Everyone on Privacy's map, in its order.
    var recipients: [DataRecipient] = []

    private static let box = CGSize(width: 138, height: 92)
    private static let disc: CGFloat = 26
    private static let step: CGFloat = 32
    private static let most = 3

    var body: some View {
        let shown = Array(recipients.prefix(Self.most))
        GeometryReader { space in
            let scale: CGFloat = space.size.width / Self.box.width
            Canvas { context, _ in
                context.scaleBy(x: scale, y: scale)
                for (index, recipient) in shown.enumerated() {
                    let y: CGFloat = Self.height(of: index, among: shown.count)
                    var path = Path()
                    path.move(to: CGPoint(x: 84, y: 44))
                    path.addCurve(
                        to: CGPoint(x: 112, y: y), control1: CGPoint(x: 100, y: 44), control2: CGPoint(x: 100, y: y))
                    // Thinner than on the map, as the design draws it.
                    context.stroke(
                        path, with: .color(ProductTile.color(recipient.product)),
                        lineWidth: max(2, recipient.flow * 0.55))
                }
            }
            LaptopPicture(screen: .memory).frame(width: space.size.width * 0.7)
                .position(x: space.size.width * 0.32, y: space.size.height * 0.5)
            ForEach(Array(shown.enumerated()), id: \.element.id) { index, recipient in
                ProductTile(
                    product: recipient.product, name: recipient.name, size: Self.disc * scale, isRound: true
                )
                .position(x: 125 * scale, y: Self.height(of: index, among: shown.count) * scale)
            }
        }
        .aspectRatio(Self.box, contentMode: .fit)
        .accessibilityHidden(true)
    }

    /// Spread evenly about the middle.
    private static func height(of index: Int, among count: Int) -> CGFloat {
        box.height / 2 + (CGFloat(index) - CGFloat(count - 1) / 2) * step
    }
}
