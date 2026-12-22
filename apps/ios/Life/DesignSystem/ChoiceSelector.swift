import LifeUI
import SwiftUI

/// The one choice of a page or a row: a Liquid Glass track with the chosen one under the system's glass lens, which
/// slides, morphs and follows the finger (`GlassSegments`). At the accessibility sizes, or past four choices, the
/// choices stack.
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
    /// Each label's drawn width, so the lens is as wide as the words under it.
    @State private var widths: [Value: CGFloat] = [:]

    var body: some View {
        let stacks = size.isAccessibilitySize || choices.count > 4
        Group {
            if stacks {
                VStack(spacing: Metrics.Spacing.zero) {
                    ForEach(choices, id: \.value) { choice in
                        Button {
                            choose(choice.value)
                        } label: {
                            title(choice)
                        }
                        .buttonStyle(.plain)
                        .background(choice.value == selection ? Palette.tint : .clear, in: .capsule)
                        .accessibilityAddTraits(choice.value == selection ? .isSelected : [])
                    }
                }
            } else {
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
                        widths: choices.map { widths[$0.value] ?? 0 },
                        choose: { choose(choices[$0].value) })
                }
            }
        }
        .padding(Metrics.Spacing.xs)
        .glassEffect(.control.interactive(isEnabled), in: .rect(cornerRadius: height / 2 + Metrics.Spacing.xs))
        .motion(Motion.morph, value: selection)
        .haptic(.selection, trigger: selection)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(label ?? "")
    }

    private func title(_ choice: (value: Value, title: String)) -> some View {
        Text(choice.title).font(.lineStrong).multilineTextAlignment(.center)
            .foregroundStyle(choice.value == selection ? Palette.fg : Palette.muted)
            .padding(.horizontal, Metrics.Spacing.s)
            .frame(maxWidth: .infinity, minHeight: height, maxHeight: .infinity)
            // Dimmed inside the glass: a faded glass loses its material.
            .opacity(isEnabled ? 1 : Metrics.Opacity.dim)
            .contentShape(.rect)
    }
}
