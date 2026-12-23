import LifeUI
import SwiftUI

/// Words he told Life to remember, whole, opened from the reply that saved them. Read only.
struct SavedWordsSheet: View {
    let words: String
    let close: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            Text("In your words").font(.line).foregroundStyle(Palette.muted)
            Text(verbatim: words).font(.titleLight).foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .sheetScroll {
            SheetHeader(title: "Saved to memory", close: close)
        }
        .fittedSheet()
    }
}
