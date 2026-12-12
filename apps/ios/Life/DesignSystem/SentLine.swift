import LifeUI
import SwiftUI

/// A send's line and its Undo: WhatsApp's "Sent to Lena", then what the other side will see before he confirms.
struct SentLine: View {
    enum Phase: Hashable { case sent(canUndo: Bool, until: String? = nil), confirming(String), undoing, undone }
    /// Who it went to; nil when the thread does not say.
    var to: String?
    let phase: Phase
    var undo: () -> Void = {}
    var keep: () -> Void = {}
    /// The Undo's id for the end-to-end tests (`AID.askUndo`).
    var undoID: String?

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            switch phase {
            case .sent(let canUndo, let until):
                HStack(spacing: Metrics.Spacing.xs) {
                    Glyph(.tick, size: 13).foregroundStyle(Palette.ok)
                    Text(to.map { "Sent to \($0)" } ?? GlanceCopy.sent).font(.line).foregroundStyle(Palette.muted)
                    if canUndo {
                        Button(until.map { "Undo until \($0)" } ?? GlanceCopy.undo, action: undo).font(.lineStrong)
                            .foregroundStyle(Palette.fg).identified(undoID)
                    }
                }
            case .confirming(let warning):
                Text(warning).font(.line).foregroundStyle(Palette.muted)
                HStack(spacing: Metrics.Spacing.s) {
                    Button(UICopy.keep, action: keep).buttonStyle(.pill(.quiet, size: .compact))
                    Button(UICopy.unsendForEveryone, action: undo).buttonStyle(.pill(.filled, size: .compact))
                        .identified(
                            undoID)
                }
            case .undoing:
                HStack(spacing: Metrics.Spacing.s) {
                    Spinner(size: .small).foregroundStyle(Palette.muted)
                    Text(UICopy.undoing).font(.line).foregroundStyle(Palette.muted)
                }
            case .undone:
                HStack(spacing: Metrics.Spacing.xs) {
                    Glyph(.tick, size: 13).foregroundStyle(Palette.ok)
                    Text(UICopy.deleted).font(.line).foregroundStyle(Palette.muted)
                }
            }
        }
        .faces(phase)
    }
}
