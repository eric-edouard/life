import SwiftUI
import UIKit

extension View {
    func composerReturn(isSearch: Bool, send: @escaping () -> Void) -> Self { self }
}

extension UIButton.ButtonType {
    static var attachmentMenu: Self { .system }
}
