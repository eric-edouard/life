import SwiftUI

/// A ring with a quarter open, turning: the design's spinner, which `ProgressView` is not.
struct Spinner: View {
    @State private var turning = false

    var body: some View {
        Circle()
            .trim(from: 0, to: Brand.Motion.spinnerArc)
            .stroke(style: StrokeStyle(lineWidth: Brand.Motion.spinnerWidth, lineCap: .round))
            .frame(width: Brand.Size.spinner, height: Brand.Size.spinner)
            .rotationEffect(.degrees(turning ? Brand.Motion.fullTurn : Brand.Motion.zeroTurn))
            .animation(Brand.Motion.spin, value: turning)
            .onAppear { turning = true }
    }
}
