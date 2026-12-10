import AVFoundation
import LifeUI
import MacLink
import ServerAPI
import SwiftUI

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
                refusal = "That isn’t a pairing link."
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
