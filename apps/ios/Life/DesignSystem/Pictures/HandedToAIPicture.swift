import LifeUI
import SwiftUI

/// What goes to an AI in a few made-up lines, dashes, then the AI: never moving, so it never reads as something being sent now.
struct HandedToAIPicture: View {
    let words: [String]
    let name: String
    var color = Palette.ai
    let facts: [(name: String, value: String)]
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xxl) {
            let flow =
                size.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.m))
                : AnyLayout(HStackLayout(spacing: Metrics.Spacing.m))
            flow {
                VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                    ForEach(words, id: \.self) { line in
                        Text(line).font(.rowTitle).foregroundStyle(Palette.fg)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .frame(
                    maxWidth: size.isAccessibilitySize ? .infinity : Metrics.Settings.flowWords, alignment: .leading)
                if !size.isAccessibilitySize {
                    Dashes().stroke(
                        color,
                        style: StrokeStyle(
                            lineWidth: Metrics.Spacing.xs, lineCap: .round,
                            dash: [Metrics.Spacing.s, Metrics.Spacing.m])
                    )
                    .frame(minWidth: Metrics.Spacing.xxl, maxWidth: .infinity).frame(height: Metrics.Spacing.xs)
                }
                VStack(spacing: Metrics.Spacing.s) {
                    Text(name.prefix(1)).font(.settingsFigure).foregroundStyle(Palette.on)
                        .frame(width: Metrics.Settings.flowMark, height: Metrics.Settings.flowMark)
                        .background(color, in: .circle)
                    Text(name).font(.rowTitle).foregroundStyle(Palette.fg).multilineTextAlignment(.center)
                        // A line a word at most, so a long one shrinks a little rather than break in two.
                        .lineLimit(name.split(separator: " ").count).minimumScaleFactor(0.6)
                }
                .frame(minWidth: Metrics.Settings.flowMark)
                // The name takes the width it needs before the lines beside it do.
                .layoutPriority(1)
            }
            FactPair(facts: facts)
        }
    }
}

nonisolated private struct Dashes: Shape {
    func path(in rect: CGRect) -> Path {
        Path { path in
            path.move(to: CGPoint(x: rect.minX, y: rect.midY))
            path.addLine(to: CGPoint(x: rect.maxX, y: rect.midY))
        }
    }
}

/// Short facts side by side, each its name over its value; one under the other at the accessibility sizes.
struct FactPair: View {
    let facts: [(name: String, value: String)]
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        let layout =
            size.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.m))
            : AnyLayout(HStackLayout(alignment: .top, spacing: Metrics.Spacing.l))
        layout {
            ForEach(facts, id: \.name) { fact in
                VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                    Text(fact.name).font(.line).foregroundStyle(Palette.muted)
                    Text(fact.value).font(.header).foregroundStyle(Palette.fg)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .combine)
            }
        }
    }
}
