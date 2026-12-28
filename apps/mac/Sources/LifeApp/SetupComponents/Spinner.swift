import SwiftUI

/// Life's spinner (matching `apps/ios/Life/DesignSystem/Spinner.swift`): a 2 pt ring in `Brand.tint` and a quarter arc
/// with round ends in `foregroundStyle`, turning linearly every 0.8 s. Under Reduce Motion the arc stands still and
/// pulses gently; stays hidden from VoiceOver (the adjacent label carries the spoken state).
struct Spinner: View {
    var track: Color = Brand.tint

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isMoving = false

    var body: some View {
        ZStack {
            Circle().stroke(track, lineWidth: 2)
            Circle().trim(from: 0, to: 0.25).stroke(style: StrokeStyle(lineWidth: 2, lineCap: .round))
                .rotationEffect(.degrees(-135))
                .animation(
                    reduceMotion
                        ? .easeInOut(duration: 0.8).repeatForever(autoreverses: true)
                        : .linear(duration: 0.8).repeatForever(autoreverses: false)
                ) {
                    $0.rotationEffect(.degrees(isMoving && !reduceMotion ? 360 : 0))
                        .opacity(isMoving && reduceMotion ? 0.55 : 1)
                }
        }
        .onAppear { isMoving = true }
        .onDisappear {
            var still = Transaction()
            still.disablesAnimations = true
            withTransaction(still) { isMoving = false }
        }
        .padding(1)
        .frame(width: Brand.Size.spinner, height: Brand.Size.spinner)
        .geometryGroup()
        .accessibilityHidden(true)
    }
}
