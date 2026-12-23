import LifeUI
import SwiftUI

extension View {
    /// On a page's content, inside everything fixed at its top: while it is the top layer, toasts stand right under its
    /// header, wherever that ends.
    func toastsUnderHeader() -> some View { modifier(ToastsUnderHeader()) }
}

private struct ToastsUnderHeader: ViewModifier {
    private struct Place: Equatable {
        let isOnTop: Bool
        let foot: CGFloat?
    }

    @Environment(Toasts.self) private var toasts: Toasts?
    @Environment(\.isTopLayer) private var isTopLayer
    @State private var foot: CGFloat?

    func body(content: Content) -> some View {
        content
            .onGeometryChange(for: CGFloat.self) {
                $0.safeAreaInsets.top
            } action: {
                foot = $0
            }
            // Once it stands still: a page coming in and a title folding away pass through heights they never rest at.
            .task(id: Place(isOnTop: isTopLayer, foot: foot)) {
                guard isTopLayer, let foot, (try? await Task.sleep(for: .milliseconds(100))) != nil else { return }
                toasts?.settle(under: foot)
            }
    }
}
