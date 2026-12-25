import LifeWire
import LifeUI
import SwiftUI

struct MatterStepRow: View {
    let step: MatterStep
    var showsDay = true

    private var isDone: Bool { step.ending != nil }

    private var metaLine: String {
        let parts = [showsDay ? step.day : nil, step.with?.name, step.when].compactMap { value -> String? in
            guard let value, !value.isEmpty else { return nil }
            return value
        }
        return parts.joined(separator: " · ")
    }

    private var quoteLine: String? {
        let q = step.quote.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty, q != step.text.trimmingCharacters(in: .whitespacesAndNewlines) else { return nil }
        return q
    }

    var body: some View {
        HStack(alignment: .top, spacing: Metrics.Spacing.s) {
            if isDone {
                Glyph(.tick, size: 13)
                    .foregroundStyle(Palette.ok)
                    .padding(.top, Metrics.Spacing.xs)
                    .accessibilityLabel(GlanceCopy.done)
            } else {
                Circle()
                    .fill(Palette.fg)
                    .frame(width: Metrics.stepDot, height: Metrics.stepDot)
                    .padding(.top, Metrics.Spacing.s)
                    .accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                Text(step.text)
                    .font(showsDay ? .body15 : .rowTitle)
                    .foregroundStyle(isDone ? Palette.muted : Palette.fg)
                    .fixedSize(horizontal: false, vertical: true)
                if let quoteLine {
                    Text("“\(quoteLine)”")
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if !metaLine.isEmpty {
                    Text(metaLine)
                        .font(.meta)
                        .foregroundStyle(Palette.muted)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
