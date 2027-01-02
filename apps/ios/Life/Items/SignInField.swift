import LifeUI
import SwiftUI

/// One field of a sign-in form (`SignInForm`) or of `AddCardSheet`: the one place the app takes a password, a one-use
/// code or a payment card, so AutoFill can fill it (`textContentType`); a phone number too, which iOS offers above the keyboard. No dictation: a secret is never spoken. Drawn as `Field`: a 48 high capsule.
struct SignInField: View {
    let prompt: String
    @Binding var text: String
    let content: UITextContentType?
    var isSecret = false
    var font = TypeStep.body15
    var isCentered = false
    @FocusState private var isFocused: Bool

    var body: some View {
        Group {
            if isSecret {
                SecureField(prompt, text: $text, prompt: Text(prompt).foregroundStyle(Palette.muted))
                    .keyboardType(content == .creditCardSecurityCode ? .numberPad : .default)
            } else {
                TextField(prompt, text: $text, prompt: Text(prompt).foregroundStyle(Palette.muted))
                    .keyboardType(keyboard)
            }
        }
        .textContentType(content)
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
        .multilineTextAlignment(isCentered ? .center : .leading)
        .font(font).foregroundStyle(Palette.fg).tint(Palette.fg)
        .padding(.horizontal, Metrics.gutter)
        .frame(minHeight: Metrics.askDisc)
        .pillFill(Palette.tint)
        .focused($isFocused)
        .preference(key: SecretFieldFocused.self, value: isSecret && isFocused)
    }

    private var keyboard: UIKeyboardType {
        switch content {
        case .oneTimeCode: .asciiCapable
        case .creditCardNumber, .creditCardExpiration: .numberPad
        case .telephoneNumber: .phonePad
        case .emailAddress: .emailAddress
        case .URL: .URL
        default: .default
        }
    }
}

/// A password is being typed: the Ask Life field leaves, so it never covers the form's button nor sits under the
/// password, where what he types would go to an agent.
struct SecretFieldFocused: PreferenceKey {
    static let defaultValue = false
    static func reduce(value: inout Bool, nextValue: () -> Bool) { value = value || nextValue() }
}
