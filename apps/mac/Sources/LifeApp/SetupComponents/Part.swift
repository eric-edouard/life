import SwiftUI

/// One part of a screen: it rises in a little after the part before it (the design's `.body>*`, 0.05 s apart), and not at
/// all under Reduce Motion.
struct Part<Content: View>: View {
    /// Its place in the screen, which sets how long after the first it rises.
    let at: Int
    @ViewBuilder let content: Content
    @Environment(\.accessibilityReduceMotion) private var still
    @State private var shown = false

    var body: some View {
        content
            .opacity(shown ? Brand.Opacity.opaque : Brand.Opacity.hidden)
            .offset(y: shown ? Brand.Size.none : Brand.Size.revealOffset)
            .onAppear {
                guard !shown else { return }
                guard !still else {
                    shown = true
                    return
                }
                Brand.Motion.animate(Brand.Motion.reveal.delay(Double(at) * Brand.Motion.stagger)) { shown = true }
            }
    }
}
