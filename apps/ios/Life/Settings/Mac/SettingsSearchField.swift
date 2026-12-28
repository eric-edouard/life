import LifeUI
import SwiftUI
import UIKit

/// Mac-only UIKit search field for the Settings column.
/// Keeps first responder on Return (`textFieldShouldReturn` returns `false`) so highlighting "Ask Life" keeps focus
/// for arrows, Escape, and a second Return, and forwards real `pressesBegan` / `pressesEnded` / `pressesCancelled`
/// events so held Return keys never select and then send.
struct SettingsSearchField: UIViewRepresentable {
    let placeholder: String
    @Binding var text: String
    let onReturnDown: () -> Void
    let onReturnUp: () -> Void
    let onArrow: (Int) -> Void
    let onEscape: () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(
            text: $text, onReturnDown: onReturnDown, onReturnUp: onReturnUp, onArrow: onArrow, onEscape: onEscape)
    }

    func makeUIView(context: Context) -> KeyTrackingTextField {
        let field = KeyTrackingTextField()
        field.placeholder = placeholder
        field.font = UIFont.preferredFont(forTextStyle: .footnote)
        field.adjustsFontForContentSizeCategory = true
        field.textColor = UIColor(Palette.fg)
        field.tintColor = UIColor(Palette.fg)
        field.borderStyle = .none
        field.backgroundColor = .clear
        field.returnKeyType = .go
        field.autocorrectionType = .no
        field.autocapitalizationType = .none
        field.delegate = context.coordinator
        field.addTarget(context.coordinator, action: #selector(Coordinator.textDidChange(_:)), for: .editingChanged)
        field.onReturnDown = { context.coordinator.onReturnDown() }
        field.onReturnUp = { context.coordinator.onReturnUp() }
        field.onArrow = { context.coordinator.onArrow($0) }
        field.onEscape = { context.coordinator.onEscape() }
        field.accessibilityIdentifier = "settings.column.search"
        return field
    }

    func updateUIView(_ field: KeyTrackingTextField, context: Context) {
        context.coordinator.text = $text
        context.coordinator.onReturnDown = onReturnDown
        context.coordinator.onReturnUp = onReturnUp
        context.coordinator.onArrow = onArrow
        context.coordinator.onEscape = onEscape
        if field.text != text {
            field.text = text
        }
    }

    @MainActor
    final class Coordinator: NSObject, UITextFieldDelegate {
        var text: Binding<String>
        var onReturnDown: () -> Void
        var onReturnUp: () -> Void
        var onArrow: (Int) -> Void
        var onEscape: () -> Void

        init(
            text: Binding<String>,
            onReturnDown: @escaping () -> Void,
            onReturnUp: @escaping () -> Void,
            onArrow: @escaping (Int) -> Void,
            onEscape: @escaping () -> Void
        ) {
            self.text = text
            self.onReturnDown = onReturnDown
            self.onReturnUp = onReturnUp
            self.onArrow = onArrow
            self.onEscape = onEscape
        }

        @objc func textDidChange(_ sender: UITextField) {
            let next = sender.text ?? ""
            if text.wrappedValue != next {
                text.wrappedValue = next
            }
        }

        /// Keeps focus in the field when Return is pressed so arrows, Escape, and a second Return keep working.
        func textFieldShouldReturn(_ textField: UITextField) -> Bool {
            false
        }
    }

    final class KeyTrackingTextField: UITextField {
        var onReturnDown: (() -> Void)?
        var onReturnUp: (() -> Void)?
        var onArrow: ((Int) -> Void)?
        var onEscape: (() -> Void)?

        private func isReturnKey(_ keyCode: UIKeyboardHIDUsage?) -> Bool {
            keyCode == .keyboardReturnOrEnter || keyCode == .keypadEnter || keyCode == .keyboardReturn
        }

        override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
            var remaining = Set<UIPress>()
            for press in presses {
                if isReturnKey(press.key?.keyCode) {
                    onReturnDown?()
                } else if press.key?.keyCode == .keyboardUpArrow {
                    onArrow?(-1)
                } else if press.key?.keyCode == .keyboardDownArrow {
                    onArrow?(1)
                } else if press.key?.keyCode == .keyboardEscape {
                    onEscape?()
                } else {
                    remaining.insert(press)
                }
            }
            if !remaining.isEmpty {
                super.pressesBegan(remaining, with: event)
            }
        }

        override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
            var remaining = Set<UIPress>()
            for press in presses {
                if isReturnKey(press.key?.keyCode) {
                    onReturnUp?()
                } else {
                    remaining.insert(press)
                }
            }
            if !remaining.isEmpty {
                super.pressesEnded(remaining, with: event)
            }
        }

        override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
            for press in presses where isReturnKey(press.key?.keyCode) {
                onReturnUp?()
            }
            super.pressesCancelled(presses, with: event)
        }
    }
}
