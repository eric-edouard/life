import LifeWire
import LifeUI
import SwiftUI

struct AllSetCelebrationMark: View {
    let isPresented: Bool

    @State private var drawProgress: CGFloat = 0
    @State private var hapticCount = 0

    var body: some View {
        DrawnCheckmarkShape()
            .trim(from: 0, to: drawProgress)
            .stroke(
                Palette.ok,
                style: StrokeStyle(lineWidth: 3.5, lineCap: .round, lineJoin: .round)
            )
            .frame(width: Metrics.Chat.rowFace, height: Metrics.Chat.rowFace)
            .opacity(drawProgress > 0 ? 1 : 0)
            .sensoryFeedback(.success, trigger: hapticCount)
            .onAppear {
                animateIfReady()
            }
            .onChange(of: isPresented) { _, presented in
                if presented {
                    animateIfReady()
                } else {
                    drawProgress = 0
                }
            }
            .accessibilityHidden(true)
    }

    private func animateIfReady() {
        guard isPresented, drawProgress == 0 else { return }
        Motion.animate(Motion.allSetBloom) { drawProgress = 1 }
        hapticCount += 1
    }
}

private nonisolated struct DrawnCheckmarkShape: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        path.move(to: CGPoint(x: rect.minX + rect.width * 0.14, y: rect.minY + rect.height * 0.54))
        path.addLine(to: CGPoint(x: rect.minX + rect.width * 0.40, y: rect.minY + rect.height * 0.79))
        path.addLine(to: CGPoint(x: rect.minX + rect.width * 0.86, y: rect.minY + rect.height * 0.24))
        return path
    }
}
