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

/// The room kept at the bottom of the page in front; nil: none has said yet.
enum BottomRoomKey: PreferenceKey {
    static let defaultValue: CGFloat? = nil
    static func reduce(value: inout CGFloat?, nextValue: () -> CGFloat?) {
        value = [value, nextValue()].compactMap(\.self).max()
    }
}

private struct DictationBarOverFoot: ViewModifier {
    @Environment(\.isTopLayer) private var isTopLayer
    @State private var room: CGFloat?

    func body(content: Content) -> some View {
        content
            .onGeometryChange(for: CGFloat.self) {
                $0.safeAreaInsets.bottom
            } action: {
                room = $0
            }
            .transformPreference(BottomRoomKey.self) { [room, isTopLayer] in
                if isTopLayer, let room { $0 = max($0 ?? 0, room) }
            }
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
