import SwiftUI

/// Seamless handoff from `UILaunchScreen` (`LaunchL` on `LaunchBg`): holds briefly, then smoothly scales the brand L
/// down while fading out onto the clean adaptive canvas before revealing the app.
struct LaunchSplashOverlay: View {
    let replayToken: Int
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var phase: Phase = .visible

    private enum Phase { case visible, fadingMark, fadingCanvas, done }

    /// The launch screen follows the phone's own light or dark, not Life's Appearance pick, so the handoff draws the
    /// launch screen's own assets in the phone's scheme, centred on the whole screen as SpringBoard draws them.
    private static var systemScheme: ColorScheme {
        let scene = UIApplication.shared.connectedScenes.first as? UIWindowScene
        return scene?.screen.traitCollection.userInterfaceStyle == .dark ? .dark : .light
    }

    var body: some View {
        ZStack {
            if phase != .done {
                Color("LaunchBg")
                    .opacity(phase == .fadingCanvas ? 0 : 1)

                Image("LaunchL")
                    .scaleEffect(phase == .visible || reduceMotion ? 1.0 : 0.82)
                    .opacity(phase == .visible ? 1 : 0)
            }
        }
        .ignoresSafeArea()
        .environment(\.colorScheme, Self.systemScheme)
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
