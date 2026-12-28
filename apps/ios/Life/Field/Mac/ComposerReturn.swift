import SwiftUI
import UIKit

extension View {
    func composerReturn(isSearch: Bool, send: @escaping () -> Void) -> some View {
        onKeyPress(.return, phases: .down) { press in
            guard !isSearch, press.modifiers.isEmpty else { return .ignored }
            send()
            return .handled
        }
    }
}

extension UIButton.ButtonType {
    // The system button draws a square bezel behind the round attachment key on Catalyst.
    static var attachmentMenu: Self { .custom }
}
