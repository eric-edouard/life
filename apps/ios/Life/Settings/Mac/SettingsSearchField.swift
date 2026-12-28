import LifeUI
import SwiftUI
import UIKit

/// Mac-only UIKit search field for the Settings column.
/// Keeps first responder on Return (`textFieldShouldReturn` returns `false`) so highlighting "Ask Life" keeps focus
/// for arrows, Escape, and a second Return, forwards real `pressesBegan` / `pressesEnded` / `pressesCancelled`
/// events so held Return keys never select and then send, passes composing IME presses (`markedTextRange != nil`)
/// straight to UIKit, and reports intrinsic single-line height via `sizeThatFits` so it never stretches vertically
/// or widens the column on long queries.
struct SettingsSearchField: UIViewRepresentable {
    let placeholder: String
    @Binding var text: String
    let onReturnDown: () -> Void
    let onReturnUp: () -> Void
    let onArrow: (Int) -> Void
    let onEscape: () -> Void

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    func makeCoordinator() -> Coordinator {
        Coordinator(
            text: $text, onReturnDown: onReturnDown, onReturnUp: onReturnUp, onArrow: onArrow, onEscape: onEscape)
    }

    func makeUIView(context: Context) -> KeyTrackingTextField {
        let field = KeyTrackingTextField()
        field.borderStyle = .none
        field.backgroundColor = .clear
        field.returnKeyType = .go
        field.autocorrectionType = .no
        field.autocapitalizationType = .none
        field.setContentHuggingPriority(.required, for: .vertical)
        field.setContentCompressionResistancePriority(.required, for: .vertical)
        field.setContentHuggingPriority(.defaultLow, for: .horizontal)
        field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        field.delegate = context.coordinator
        field.addTarget(context.coordinator, action: #selector(Coordinator.textDidChange(_:)), for: .editingChanged)
        field.onReturnDown = { context.coordinator.onReturnDown() }
        field.onReturnUp = { context.coordinator.onReturnUp() }
        field.onArrow = { context.coordinator.onArrow($0) }
        field.onEscape = { context.coordinator.onEscape() }
        field.accessibilityIdentifier = "settings.column.search"
        applyAppearance(to: field)
        return field
    }

    func updateUIView(_ field: KeyTrackingTextField, context: Context) {
        context.coordinator.text = $text
        context.coordinator.onReturnDown = onReturnDown
        context.coordinator.onReturnUp = onReturnUp
        context.coordinator.onArrow = onArrow
        context.coordinator.onEscape = onEscape
        applyAppearance(to: field)
        if field.text != text {
            field.text = text
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: KeyTrackingTextField, context _: Context) -> CGSize? {
        let height = ceil(max(uiView.intrinsicContentSize.height, uiView.font?.lineHeight ?? 0))
        let width: CGFloat =
            if let proposed = proposal.width, proposed.isFinite {
                proposed
            } else {
                uiView.intrinsicContentSize.width
            }
        return CGSize(width: width, height: height)
    }

    private func applyAppearance(to field: KeyTrackingTextField) {
        let font = TypeStep.line.uiFont(at: dynamicTypeSize)
        field.font = font
        field.textColor = UIColor(Palette.fg)
        field.tintColor = UIColor(Palette.fg)
        field.attributedPlaceholder = NSAttributedString(
            string: placeholder,
            attributes: [.foregroundColor: UIColor(Palette.muted), .font: font]
        )
        field.accessibilityLabel = placeholder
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

        private var interceptedKeyCodes: Set<UIKeyboardHIDUsage> = []

        private func isReturnKey(_ keyCode: UIKeyboardHIDUsage?) -> Bool {
            keyCode == .keyboardReturnOrEnter || keyCode == .keypadEnter || keyCode == .keyboardReturn
        }

        override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
            if markedTextRange != nil {
                super.pressesBegan(presses, with: event)
                return
            }
            var remaining = Set<UIPress>()
            for press in presses {
                guard let keyCode = press.key?.keyCode else {
                    remaining.insert(press)
                    continue
                }
                if isReturnKey(keyCode) {
                    interceptedKeyCodes.insert(keyCode)
                    onReturnDown?()
                } else if keyCode == .keyboardUpArrow {
                    interceptedKeyCodes.insert(keyCode)
                    onArrow?(-1)
                } else if keyCode == .keyboardDownArrow {
                    interceptedKeyCodes.insert(keyCode)
                    onArrow?(1)
                } else if keyCode == .keyboardEscape {
                    interceptedKeyCodes.insert(keyCode)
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
            if markedTextRange != nil {
                super.pressesEnded(presses, with: event)
                return
            }
            var remaining = Set<UIPress>()
            for press in presses {
                if let keyCode = press.key?.keyCode, interceptedKeyCodes.remove(keyCode) != nil {
                    if isReturnKey(keyCode) {
                        onReturnUp?()
                    }
                } else {
                    remaining.insert(press)
                }
            }
            if !remaining.isEmpty {
                super.pressesEnded(remaining, with: event)
            }
        }

        override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
            for press in presses {
                if let keyCode = press.key?.keyCode, interceptedKeyCodes.remove(keyCode) != nil, isReturnKey(keyCode) {
                    onReturnUp?()
                }
            }
            super.pressesCancelled(presses, with: event)
        }
    }
}
