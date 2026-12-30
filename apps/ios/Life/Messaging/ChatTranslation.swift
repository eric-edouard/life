import LifeUI
import LifeWire
import SwiftUI

/// A message in his language as his computer made it, in its bubble, falling back to on-device translation when his
/// computer gave none (away/offline). While it is coming it keeps about its room (as many lines as the words
/// themselves), so the chat barely moves when it lands.
struct ChatTranslation: View {
    let translation: ChatMessage.Translation?
    /// The message's own words: what the room is measured on (and translated on-device when `translation == nil`).
    let original: String
    let ink: Color

    var body: some View {
        if let translation, translation.text != nil || translation.pending == true {
            TranslationInset(ink: ink) {
                ZStack(alignment: .topLeading) {
                    if let text = translation.text {
                        Text(text).multilineTextAlignment(.leading)
                            .accessibilityLabel("\(PhoneCopy.translation): \(text)").transition(.opacity)
                    } else {
                        Text(original).multilineTextAlignment(.leading).hidden()
                        ShimmerText(text: Text("Translating…")).transition(.opacity)
                    }
                }
            }
            .animation(Motion.standard, value: translation)
        } else if translation == nil {
            MessageTranslation(text: original, ink: ink)
        }
    }
}
