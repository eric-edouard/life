import AVFoundation
import LifeUI
import MacLink
import SwiftUI

/// Paste: only a pairing link goes on, to `RootView`, which asks before it applies (the pairing turn); the token it
/// carries is never drawn. Anything else says so in `refusal`.
struct PairLinkPaste: View {
    @Binding var refusal: String?
    var isLarge: Bool = false
    var onAccepted: () -> Void = {}
    @Environment(\.openURL) private var openURL

    var body: some View {
        let button = PasteButton(payloadType: String.self) { pasted in
            guard let text = pasted.first?.trimmingCharacters(in: .whitespacesAndNewlines) else { return }
            if let url = URL(string: text), PairOffer(link: url) != nil {
                refusal = nil
                onAccepted()
                openURL(url)
            } else {
                refusal = PairOffer.pairingRefusal ?? "That isn’t a pairing link."
            }
        }
        .buttonBorderShape(.capsule)

        if isLarge {
            button.labelStyle(.titleAndIcon).controlSize(.large)
        } else {
            button.labelStyle(.titleOnly)
        }
    }
}
