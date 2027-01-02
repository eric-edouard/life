import SwiftUI

extension EnvironmentValues {
    /// True inside a `PageRouter` or `SheetRouter` `NavigationStack` so sheet/cover chrome never double-nests one.
    @Entry internal var isInNavigationStack = false
}

/// A sheet or preview whose navigation path belongs to the system.
internal struct SheetRouter<Content: View>: View {
    @ViewBuilder internal var content: () -> Content

    internal var body: some View {
        NavigationStack {
            content().environment(\.isInNavigationStack, true)
        }
        .scrollEdgeEffectStyle(.soft, for: .vertical)
    }
}

extension View {
    /// A sheet in its own stack, for what it pushes and its Close (`CloseItem`) in the bar the system draws.
    internal func sheetStack() -> some View { SheetRouter { self } }

    /// Wraps this view in a `SheetRouter` only when it is not already inside a `NavigationStack`.
    internal func ensuringNavigationStack() -> some View { modifier(EnsureNavigationStack()) }
}

private struct EnsureNavigationStack: ViewModifier {
    @Environment(\.isInNavigationStack) private var isInNavigationStack

    func body(content: Content) -> some View {
        if isInNavigationStack {
            content
        } else {
            SheetRouter { content }
        }
    }
}
