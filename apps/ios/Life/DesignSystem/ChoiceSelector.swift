import LifeUI
import SwiftUI

/// A page's one choice: a glass capsule with a sliding choice in it. What it does is drawn under it (`ExampleFigure`).
/// At the accessibility sizes, or past four choices, the choices stack.
struct ChoiceSelector<Value: Hashable>: View {
    /// What VoiceOver calls the whole.
    let label: String
    let choices: [(value: Value, title: String)]
    /// Nil: Life couldn't read it, so nothing is lit.
    let selection: Value?
    let choose: (Value) -> Void

    @Namespace private var slide
    @Environment(\.dynamicTypeSize) private var size
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        let stacks = size.isAccessibilitySize || choices.count > 4
        let layout =
            stacks
            ? AnyLayout(VStackLayout(spacing: Metrics.Spacing.zero))
            : AnyLayout(HStackLayout(spacing: Metrics.Spacing.zero))
        layout {
            ForEach(choices, id: \.value) { choice in
                let isChosen = choice.value == selection
                Button {
                    choose(choice.value)
                } label: {
                    Text(choice.title).font(.lineStrong).multilineTextAlignment(.center)
                        .foregroundStyle(isChosen ? Palette.on : Palette.fg)
                        .padding(.horizontal, Metrics.Spacing.xs)
                        .frame(maxWidth: .infinity, minHeight: Metrics.Settings.choice)
                        .frame(maxHeight: stacks ? nil : .infinity)
                        .background {
                            if isChosen {
                                RoundedRectangle(cornerRadius: Metrics.Settings.choice / 2, style: .continuous)
                                    .fill(Palette.fg).matchedGeometryEffect(id: "choice", in: slide)
                            }
                        }
                        // Dimmed inside the glass: a faded glass loses its material.
                        .opacity(isEnabled ? 1 : Metrics.Opacity.dim)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(isChosen ? .isSelected : [])
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(Metrics.Spacing.xs)
        .glassEffect(.control, in: track)
        .motion(Motion.morph, value: selection)
        .haptic(.selection, trigger: selection)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(label)
    }

    private var track: RoundedRectangle {
        RoundedRectangle(cornerRadius: Metrics.Settings.selector / 2, style: .continuous)
    }
}
