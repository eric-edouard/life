import SwiftUI

// The Watch app draws it too, and links no LifeUI (it compiles the palette and metrics itself).
#if canImport(LifeUI)
    import LifeUI
#endif

/// Life's one spinner (the design's, never the system's bars): a 2 pt ring in `tint` and a quarter arc with round ends in
/// the colour of what it sits in (`foregroundStyle`: `fg` on a quiet button, `on` on the filled one, `ai` for an agent),
/// a full turn every 0.8 s, linear (18, or 14 in a row or a line). With Reduce Motion the arc stands still and pulses.
struct Spinner: View {
    enum Size: CGFloat { case regular = 18, small = 14, workPill = 22, workPage = 30 }
    var size: Size = .regular
    var track: Color = Palette.tint

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// Set once on appear: the turn (or pulse) repeats in the render server, never a body per frame.
    @State private var isMoving = false

    var body: some View {
        ZStack {
            Circle().stroke(track, lineWidth: 2)
            Circle().trim(from: 0, to: 0.25).stroke(style: StrokeStyle(lineWidth: 2, lineCap: .round))
                // Centred on 12 o'clock at rest (a trim starts at 3), as the frames draw it.
                .rotationEffect(.degrees(-135))
                .rotationEffect(.degrees(isMoving && !reduceMotion ? 360 : 0))
                .opacity(isMoving && reduceMotion ? 0.55 : 1)
                .animation(
                    reduceMotion
                        ? .easeInOut(duration: 0.8).repeatForever(autoreverses: true)
                        : .linear(duration: 0.8).repeatForever(autoreverses: false),
                    value: isMoving)
        }
        .onAppear { isMoving = true }
        // Back at rest, unanimated, when it leaves: a row or tab that comes back starts the repeat again, never frozen.
        .onDisappear {
            var still = Transaction()
            still.disablesAnimations = true
            withTransaction(still) { isMoving = false }
        }
        .padding(Metrics.Spacing.hairlineGap).frame(width: size.rawValue, height: size.rawValue)
        // Its place is its parent's to move: a spinner that appears in a bar still growing would repeat that move forever.
        .geometryGroup()
        .accessibilityElement().accessibilityLabel("In progress")
    }
}
