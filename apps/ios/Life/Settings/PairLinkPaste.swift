import AVFoundation
import LifeUI
import MacLink
import SwiftUI

/// Paste: only a pairing link goes on, to `RootView`, which asks before it applies (the pairing turn); the token it
/// carries is never drawn. Anything else says so in `refusal`.
struct PairLinkPaste: View {
    @Binding var refusal: String?
    var isLarge: Bool = false
    var isMain: Bool = false
    var onAccepted: () -> Void = {}
    @Environment(\.openURL) private var openURL

    var body: some View {
        PasteKey(isLarge: isLarge, isMain: isMain) { raw in
            let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty else { return }
            if let url = URL(string: text), PairOffer(link: url) != nil {
                refusal = nil
                onAccepted()
                openURL(url)
            } else {
                refusal = PairOffer.pairingRefusal ?? "That isn’t a pairing link."
            }
        }
    }
}
