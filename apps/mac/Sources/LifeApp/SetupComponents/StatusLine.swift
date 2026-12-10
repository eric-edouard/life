import LifeAppCore
import SwiftUI

/// One line of where the name stands: a sage tick when it's good, coral when it can't be, muted otherwise.
struct StatusLine: View {
    enum Tone { case ok, bad, quiet }
    let tone: Tone
    let words: String
    init(_ tone: Tone, _ words: String) {
        self.tone = tone
        self.words = words
    }

    var body: some View {
        HStack(spacing: Brand.Spacing.s) {
            if tone == .ok {
                Image(systemName: "checkmark")
                    .font(Brand.system(size: Brand.FontSize.statusGlyph, weight: .bold))
                    .foregroundStyle(Brand.on)
                    .frame(width: Brand.Size.statusSymbol, height: Brand.Size.statusSymbol)
                    .background(Brand.ok, in: Circle())
            }
            Text(words)
                .font(Brand.sans(Brand.TextSize.line, tone == .ok ? Brand.Weight.semibold : Brand.Weight.regular))
                .foregroundStyle(tone == .ok ? Brand.fg : tone == .bad ? Brand.flag : Brand.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
        .transition(.opacity)
    }
}
