import LifeUI
import SwiftUI
import UIKit

/// Paste button: `PasteButton` renders invisible on Mac Catalyst, so Mac uses a visible pill reading the pasteboard.
struct PasteKey: View {
    var isLarge = false
    let onPaste: (String) -> Void

    var body: some View {
        Button {
            if let text = UIPasteboard.general.string { onPaste(text) }
        } label: {
            HStack(spacing: Metrics.Spacing.xs) {
                if isLarge { Glyph(.copy, size: 16) }
                Text("Paste")
            }
        }
        .buttonStyle(.pill(.quiet, size: isLarge ? .large : .compact, isCompactWidth: !isLarge))
        .accessibilityLabel("Paste")
    }
}
