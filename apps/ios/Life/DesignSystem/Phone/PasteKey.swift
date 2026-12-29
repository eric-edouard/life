import LifeUI
import SwiftUI

/// Paste button: native `PasteButton` on iPhone so iOS grants pasteboard access without a system prompt.
struct PasteKey: View {
    var isLarge = false
    var isMain = false
    let onPaste: (String) -> Void

    var body: some View {
        let button = PasteButton(payloadType: String.self) { pasted in
            if let text = pasted.first { onPaste(text) }
        }
        .buttonBorderShape(.capsule)

        if isLarge {
            button.labelStyle(.titleAndIcon).controlSize(.large).tint(isMain ? Palette.fg : nil)
        } else {
            button.labelStyle(.titleOnly)
        }
    }
}
