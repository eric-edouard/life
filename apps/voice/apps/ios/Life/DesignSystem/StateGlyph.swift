import LifeConnector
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
            case .ok, .done: Image(systemName: "checkmark").font(.system(size: 13, weight: .bold))
            case .off: Circle().frame(width: 6, height: 6)
            case .flag: Image(systemName: "exclamationmark.circle").font(.system(size: 14, weight: .semibold))
            case .busy: Spinner(size: .small)
            case .cut: Image(systemName: "line.3.horizontal.decrease").font(.system(size: 13, weight: .semibold))
            }
        }
        .foregroundStyle(color)
        .frame(width: 16, height: 16)
        .accessibilityHidden(true)
    }
}
