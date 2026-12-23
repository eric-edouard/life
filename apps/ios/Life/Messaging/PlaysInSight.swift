import SwiftUI

extension EnvironmentValues {
    /// Whether the message this is drawn in is on screen: a sticker or a GIF plays only then.
    @Entry var isInSight = true
}

/// Says to a message whether it is on screen. A chat keeps every message it holds drawn, so nothing else stops one that
/// left the screen.
struct PlaysInSight: ViewModifier {
    @State private var isInSight = false

    func body(content: Content) -> some View {
        content
            .environment(\.isInSight, isInSight)
            .onScrollVisibilityChange(threshold: 0.01) { isInSight = $0 }
    }
}
