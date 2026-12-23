import LifeUI
import SwiftUI

/// One field of a card's sign-in form (`SignInForm`): the one place the app takes a password or a one-use code, so
/// AutoFill can fill it (`textContentType`); a phone number too, which iOS offers above the keyboard. No dictation: a secret is never spoken. Drawn as `Field`: a 48 high capsule.
struct SignInField: View {
    let prompt: String
    @Binding var text: String
    let content: UITextContentType
    var isSecret = false

    var body: some View {
        Group {
            if isSecret {
                SecureField(prompt, text: $text, prompt: Text(prompt).foregroundStyle(Palette.muted))
            } else {
                TextField(prompt, text: $text, prompt: Text(prompt).foregroundStyle(Palette.muted))
                    .keyboardType(keyboard)
            }
        }
        .textContentType(content)
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
        .font(.body15).foregroundStyle(Palette.fg).tint(Palette.fg)
        .padding(.horizontal, Metrics.gutter)
        .frame(minHeight: Metrics.askDisc)
        .pillFill(Palette.tint)
    }

    private var keyboard: UIKeyboardType {
        switch content {
        case .oneTimeCode: .asciiCapable
        case .telephoneNumber: .phonePad
        default: .emailAddress
        }
    }
}
