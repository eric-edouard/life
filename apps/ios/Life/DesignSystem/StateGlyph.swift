import LifeUI
import SwiftUI

/// The one table of state glyphs, drawn 16 points: a check that worked (sage, or quiet `done` beside a sage control), a
/// dot that is off, a mark that needs him, a spinner. `CheckLines` and `StateMark` both draw from it.
enum StateGlyph: View {
    case ok, done, off, flag, busy, cut

    var color: Color {
        switch self {
        case .ok: Palette.ok
        case .done, .off: Palette.muted
        case .flag: Palette.flag
        case .busy, .cut: Palette.fg
        }
    }

    var body: some View {
        Group {
            switch self {
            case .ok, .done: Image(systemName: "checkmark").font(.heading)
            case .off: Circle().frame(width: Metrics.Spacing.s, height: Metrics.Spacing.s)
            case .flag: Image(systemName: "exclamationmark.circle").font(.lineStrong)
            case .busy: Spinner(size: .small)
            case .cut: Image(systemName: "line.3.horizontal.decrease").font(.heading)
            }
        }
        .foregroundStyle(color)
        .frame(width: Metrics.Spacing.l, height: Metrics.Spacing.l)
        .accessibilityHidden(true)
    }
}
