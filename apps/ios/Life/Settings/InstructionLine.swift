import LifeWire
import LifeUI
import SwiftUI

struct InstructionLine: View {
    @Environment(LifeReachability.self) private var reachability
    let line: Instruction
    var open: (() -> Void)?

    var body: some View {
        Group {
            if let open {
                Button(action: open) {
                    words.frame(minHeight: Metrics.tapTarget).contentShape(.rect)
                }
                .buttonStyle(SpringPressStyle(pressedScale: 0.96))
                .accessibilityHint("Edit preference")
            } else {
                words
            }
        }
        .opacity(line.deciding == false ? Metrics.Opacity.dim : 1)
    }

    private var words: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            if let context = line.context {
                Text(context).font(.lineStrong).foregroundStyle(Palette.muted)
            }
            Text(line.text).font(.body15).foregroundStyle(Palette.fg)
                .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
            if let understood = line.understood {
                Text("Life understood: \(understood)").font(.line).foregroundStyle(Palette.muted)
                    .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
            }
            if let standing = line.standing(at: reachability.now()) {
                Text(standing).font(.line).foregroundStyle(Palette.muted)
            }
            if let until = line.until, until > reachability.now() {
                Text("Until \(until.formatted())").font(.line).foregroundStyle(Palette.muted)
            }
            if let over = line.overriddenFor, !over.isEmpty {
                Text("Overridden for \(over.map { $0.name ?? $0.scope }.formatted(.list(type: .and)))")
                    .font(.heading).foregroundStyle(Palette.ai)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
