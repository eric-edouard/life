import LifeUI
import SwiftUI

/// What is left on one AI account, as a tank. `level` nil: Life doesn't know, so it stays empty.
struct TankPicture: View {
    let level: Double?
    let color: Color

    var body: some View {
        GeometryReader { space in
            RoundedRectangle(cornerRadius: Metrics.Radius.block, style: .continuous).fill(Palette.line)
                .overlay(alignment: .bottom) {
                    if let level {
                        Wave().fill(color).frame(height: space.size.height * level)
                    }
                }
                .clipShape(.rect(cornerRadius: Metrics.Radius.block))
        }
        .accessibilityHidden(true)
    }

    private struct Wave: Shape {
        nonisolated func path(in rect: CGRect) -> Path {
            let crest = min(3, rect.height / 2)
            var path = Path()
            path.move(to: CGPoint(x: 0, y: rect.maxY))
            for x in stride(from: 0, through: rect.width, by: 1) {
                path.addLine(to: CGPoint(x: x, y: crest - crest * sin(x / 9)))
            }
            path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
            return path
        }
    }
}
