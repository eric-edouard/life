import LifeUI
import SwiftUI
import UIKit

/// Paste button: `PasteButton` renders invisible on Mac Catalyst, so Mac uses a visible pill reading the pasteboard.
struct PasteKey: View {
    var isLarge = false
    /// The page's main action: filled, and it says what to paste.
    var isMain = false
    let onPaste: (String) -> Void

    private var words: String { isMain ? "Paste link" : "Paste" }

    var body: some View {
        Button {
            if let text = UIPasteboard.general.string { onPaste(text) }
        } label: {
            HStack(spacing: Metrics.Spacing.xs) {
                if isLarge { Glyph(.copy, size: 16) }
                Text(words)
            }
        }
        .buttonStyle(.pill(isMain ? .filled : .quiet, size: isLarge ? .large : .compact, isCompactWidth: !isLarge))
        .accessibilityLabel(words)
    }
}
