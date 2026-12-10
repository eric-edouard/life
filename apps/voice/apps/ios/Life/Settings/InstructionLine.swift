import LifeNavigation
import LifeWire
import LifeUI
import SwiftUI

struct InstructionLine: View {
    let line: Instruction
    var open: (() -> Void)?

    var body: some View {
        Group {
            if let open {
                Button(action: open) {
                    HStack(alignment: .top, spacing: Metrics.Spacing.m) {
                        words
                        RowValue()
                    }
                    .contentShape(.rect)
                }
                .buttonStyle(SpringPressStyle(pressedScale: 0.96))
            } else {
                words
            }
        }
        .opacity(line.replacedBy == nil && line.deciding != false ? 1 : Metrics.Opacity.dim)
    }

    private var words: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            let effect = Text(line.label).foregroundStyle(line.effect == nil ? Palette.ai : Palette.fg)
            (line.name.map { Text("\($0): \(effect)") } ?? effect).font(.rowTitle)
            Text("“\(line.said)”").font(.body15).foregroundStyle(Palette.fg).fixedSize(
                horizontal: false, vertical: true)
            Text(meta).font(.line).foregroundStyle(Palette.muted)
            if let over = line.overriddenFor, !over.isEmpty {
                Text("Overridden for \(over.map { $0.name ?? $0.scope }.formatted(.list(type: .and)))")
                    .font(.heading).foregroundStyle(Palette.ai)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var meta: String {
        [
            "Said \(line.at.formatted(.dateTime.day().month()))",
            line.until.map { "until \($0.formatted(.dateTime.day().month()))" },
        ]
        .compactMap(\.self).joined(separator: ", ")
    }
}
