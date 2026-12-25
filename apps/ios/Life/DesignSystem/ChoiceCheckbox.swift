import LifeUI
import SwiftUI

/// Multi-select square checkbox shared by Level 1 thread questions and Level 2 requests.
struct ChoiceCheckbox: View {
    static let pickHint = "Pick one or more"

    let isOn: Bool
    @ScaledMetric private var side = Metrics.Question.mark

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: side * Metrics.Question.squareCorner, style: .continuous)
        ZStack {
            if isOn {
                shape.fill(Palette.fg)
                Glyph(.tick, size: side * Metrics.Question.tick).foregroundStyle(Palette.on)
            } else {
                shape.strokeBorder(Palette.faint, lineWidth: Metrics.Question.ring)
            }
        }
        .frame(width: side, height: side)
        .accessibilityHidden(true)
    }

    static func confirmLabel(count: Int) -> String {
        count > 1 ? "Confirm (\(count))" : "Confirm"
    }
}
