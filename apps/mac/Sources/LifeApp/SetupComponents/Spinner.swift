import SwiftUI

/// A ring with a quarter open, turning: the design's spinner, which `ProgressView` is not.
/// Holds still under Reduce Motion and stays hidden from VoiceOver (the adjacent label carries the spoken state).
struct Spinner: View {
    @Environment(\.accessibilityReduceMotion) private var still
    @State private var turning = false

    var body: some View {
        // Its whole line stays in the frame: a scroll view cuts what hangs out.
        Circle()
            .inset(by: Brand.Motion.spinnerWidth / 2)
            .trim(from: 0, to: Brand.Motion.spinnerArc)
            .stroke(style: StrokeStyle(lineWidth: Brand.Motion.spinnerWidth, lineCap: .round))
            .frame(width: Brand.Size.spinner, height: Brand.Size.spinner)
            .rotationEffect(.degrees(turning && !still ? Brand.Motion.fullTurn : Brand.Motion.zeroTurn))
            .animation(still ? nil : Brand.Motion.spin, value: turning)
            .onAppear {
                guard !still else { return }
                turning = true
            }
            .accessibilityHidden(true)
    }
}
