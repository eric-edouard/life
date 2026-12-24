import SwiftUI

/// A sheet or preview whose navigation path belongs to the system.
internal struct SheetRouter<Content: View>: View {
    @ViewBuilder internal var content: () -> Content

    internal var body: some View {
        NavigationStack(root: content)
            .scrollEdgeEffectStyle(.soft, for: .vertical)
    }
}

extension View {
    /// A sheet in its own stack, for what it pushes and its Close (`CloseItem`) in the bar the system draws.
    internal func sheetStack() -> some View { SheetRouter { self } }
}
