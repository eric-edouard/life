import SwiftUI

/// Seamless handoff from `UILaunchScreen` (`LaunchL` on `LaunchBg`): holds briefly, then smoothly scales the brand L
/// down while fading out onto the clean adaptive canvas before revealing the app.
struct LaunchSplashOverlay: View {
    let replayToken: Int
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var phase: Phase = .visible

    private enum Phase { case visible, fadingMark, fadingCanvas, done }

    /// Exact height matching `LaunchL.imageset` (52 pt) for a seamless handoff from SpringBoard.
    private static let markSize: CGFloat = 52

    var body: some View {
        ZStack {
            if phase != .done {
                Palette.bg
                    .ignoresSafeArea()
                    .opacity(phase == .fadingCanvas ? 0 : 1)

                Glyph(.life, size: Self.markSize)
                    .foregroundStyle(Palette.fg)
                    .scaleEffect(phase == .visible || reduceMotion ? 1.0 : 0.82)
                    .opacity(phase == .visible ? 1 : 0)
            }
        }
        .allowsHitTesting(phase != .done && phase != .fadingCanvas)
        .accessibilityHidden(true)
        .task(id: replayToken) {
            phase = .visible
            do {
                try await Task.sleep(for: .milliseconds(160))
                withAnimation(Motion.splashDismiss) {
                    phase = .fadingMark
                }
                try await Task.sleep(for: .milliseconds(260))
                withAnimation(Motion.standard) {
                    phase = .fadingCanvas
                }
                try await Task.sleep(for: .milliseconds(300))
                phase = .done
            } catch {
                // Task cancelled (view disappeared or superseded by a newer replayToken).
            }
        }
    }
}
