import LifeUI
import SwiftUI

/// The one choice of a page or a row: a Liquid Glass track with the chosen one in full ink. In one row the
/// ink is the system's own lens, which slides, morphs and follows the finger (`GlassSegments`); four long names make two
/// rows of two, and the accessibility sizes, or more than four choices, stack.
struct ChoiceSelector<Value: Hashable>: View {
    /// What VoiceOver calls the whole; nil when a title over it already says.
    let label: String?
    let choices: [(value: Value, title: String)]
    /// Nil: Life couldn't read it, so nothing is lit.
    let selection: Value?
    var height = Metrics.Settings.choice
    let choose: (Value) -> Void

    @Environment(\.dynamicTypeSize) private var size
    @Environment(\.isEnabled) private var isEnabled
    @Namespace private var lens
    /// Each label's drawn width: the lens fills its part.
    @State private var widths: [Value: CGFloat] = [:]
    /// About one letter of a label, as his text size draws it.
    @ScaledMetric(relativeTo: .footnote) private var letter = Metrics.Settings.choiceLetter

    var body: some View {
        Group {
            switch columns {
            case choices.count: row
            case let columns: cells(columns)
            }
        }
        .padding(Metrics.Spacing.xs)
        .glassEffect(.control, in: .rect(cornerRadius: height / 2 + Metrics.Spacing.xs))
        .motion(Motion.morph, value: selection)
        .haptic(.selection, trigger: selection)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(label ?? "")
    }

    /// How many go side by side while each word of a name fits its part of the narrowest phone, on two lines at most.
    private var columns: Int {
        let words = choices.flatMap { $0.title.split(separator: " ") }.map(\.count).max() ?? 0
        let lines = (choices.map(\.title.count).max() ?? 0) / 2
        let widest = CGFloat(max(words, lines)) * letter + Metrics.Spacing.s
        func fits(_ columns: Int) -> Bool { widest <= Metrics.Settings.choiceRoom / CGFloat(columns) }
        if size.isAccessibilitySize || choices.isEmpty { return 1 }
        if choices.count <= 4, fits(choices.count) { return choices.count }
        return choices.count == 4 && fits(2) ? 2 : 1
    }

    private var row: some View {
        SegmentRow {
            ForEach(choices, id: \.value) { choice in
                title(choice)
                    .onGeometryChange(for: CGFloat.self) {
                        $0.size.width
                    } action: {
                        widths[choice.value] = $0
                    }
                    .allowsHitTesting(false)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(choice.title)
                    .accessibilityAddTraits(choice.value == selection ? [.isSelected, .isButton] : .isButton)
                    .accessibilityAction { choose(choice.value) }
            }
        }
        .background {
            GlassSegments(
                count: choices.count, selection: choices.firstIndex { $0.value == selection },
                widths: choices.map { widths[$0.value] ?? 0 }, tint: Palette.fg,
                choose: { choose(choices[$0].value) })
        }
    }

    /// Side by side in `columns`, or stacked, one ink lens sliding to the chosen one.
    private func cells(_ columns: Int) -> some View {
        LazyVGrid(
            columns: Array(repeating: GridItem(.flexible(), spacing: Metrics.Spacing.zero), count: columns),
            spacing: Metrics.Spacing.zero
        ) {
            ForEach(choices, id: \.value) { choice in
                Button {
                    choose(choice.value)
                } label: {
                    title(choice)
                }
                .buttonStyle(.plain)
                .matchedGeometryEffect(id: choice.value, in: lens)
                .accessibilityAddTraits(choice.value == selection ? .isSelected : [])
            }
        }
        .background {
            if let selection, choices.contains(where: { $0.value == selection }) {
                // Solid: the track under it is the glass, and glass never sits on glass.
                RoundedRectangle(cornerRadius: height / 2, style: .continuous).fill(Palette.fg)
                    .matchedGeometryEffect(id: selection, in: lens, isSource: false)
            }
        }
    }

    private func title(_ choice: (value: Value, title: String)) -> some View {
        ZStack {
            // Each word at its full width: the part is never narrower, so none breaks.
            ForEach(choice.title.split(separator: " "), id: \.self) { Text($0).fixedSize().hidden() }
            Text(choice.title).multilineTextAlignment(.center)
        }
        .font(.lineStrong)
        .foregroundStyle(choice.value == selection ? Palette.on : Palette.fg)
        .padding(.horizontal, Metrics.Spacing.tight).padding(.vertical, Metrics.Spacing.s)
        .frame(maxWidth: .infinity, minHeight: height, maxHeight: .infinity)
        // Dimmed inside the glass: a faded glass loses its material.
        .opacity(isEnabled ? 1 : Metrics.Opacity.dim)
        .contentShape(.rect)
    }
}
