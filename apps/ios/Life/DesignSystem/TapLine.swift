import LifeUI
import SwiftUI

/// A tap's line under its control, as a row's second line shows it: the spinner and "Saving…", the green result, or
/// the failure under the row's own words (announced to VoiceOver as it shows); nothing once known.
struct TapLine: View {
    let state: RowState
    var detail: String?
    /// A row draws its spinner at the trailing edge; alone, the line draws it.
    var isInRow = false

    var body: some View {
        switch state {
        case .known:
            if let detail { Text(detail).font(.line).foregroundStyle(Palette.muted) }
        case .asking: Text("Asking the server…").font(.line).foregroundStyle(Palette.muted)
        case .saving:
            HStack(spacing: Metrics.Spacing.s) {
                if !isInRow { StateGlyph.busy }
                Text("Saving…").font(.line).foregroundStyle(Palette.muted)
            }
        case .done(let word):
            HStack(spacing: Metrics.Spacing.s) {
                StateGlyph.ok
                Text(word).font(.heading)
            }
            .foregroundStyle(Palette.ok)
        case .refused(let message):
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs / 2) {
                if let detail { Text(detail).font(.line).foregroundStyle(Palette.muted) }
                Text(message).font(.line).foregroundStyle(Palette.flag)
                    .onAppear { AccessibilityNotification.Announcement(message).post() }
            }
        }
    }
}
