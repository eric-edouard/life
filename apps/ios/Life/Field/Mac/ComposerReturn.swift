import SwiftUI

extension View {
    func composerReturn(isSearch: Bool, send: @escaping () -> Void) -> some View {
        onKeyPress(.return, phases: .down) { press in
            guard !isSearch, press.modifiers.isEmpty else { return .ignored }
            send()
            return .handled
        }
    }
}
