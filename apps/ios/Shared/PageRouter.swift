import SwiftUI

/// A page stack with its existing path owner; the system still owns push, pop and swipe-back behavior.
internal struct PageRouter<Element: Hashable, Content: View>: View {
    @Binding internal var path: [Element]
    @ViewBuilder internal var content: () -> Content

    internal var body: some View {
        NavigationStack(path: $path) {
            content().environment(\.isInNavigationStack, true)
        }
        .scrollEdgeEffectStyle(.soft, for: .vertical)
    }
}
