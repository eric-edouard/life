import LifeUI
import SwiftUI

extension View {
    /// On a page's content, inside everything fixed at its top: while it is the top layer, toasts stand right under its
    /// header, wherever that ends. Its bottom says where the dictation bar stands (`dictationBarOverFoot`).
    func toastsUnderHeader() -> some View { modifier(ToastsUnderHeader()).dictationBarOverFoot() }

    /// On a page's content, inside everything fixed at its bottom: while it is the top layer, the dictation bar stands
    /// right over it. Of a page's own and one around it, the innermost has the most room.
    func dictationBarOverFoot() -> some View { modifier(DictationBarOverFoot()) }
}

/// Each tells the bar itself, as toasts are told: a preference from a page on a stack was lost when its pane was built
/// again, and the bar stood on that page's composer.
private struct DictationBarOverFoot: ViewModifier {
    @Environment(LifeDictations.self) private var dictations: LifeDictations?
    @Environment(\.isTopLayer) private var isTopLayer
    @State private var id = UUID()
    @State private var room: CGFloat?

    func body(content: Content) -> some View {
        content
            .onGeometryChange(for: CGFloat.self) {
                $0.safeAreaInsets.bottom
            } action: {
                room = $0
            }
            .onChange(of: isTopLayer ? room : nil, initial: true) { _, room in dictations?.keep(room, for: id) }
            .onAppear { dictations?.keep(isTopLayer ? room : nil, for: id) }
            .onDisappear { dictations?.keep(nil, for: id) }
    }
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
