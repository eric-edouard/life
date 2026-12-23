import LifeWire
import LifeUI
import SwiftUI

struct ChoicePills: View {

    let choices: [String]
    @Binding var selection: String
    @Namespace private var chosen

    var body: some View {
        ViewThatFits(in: .horizontal) {
            if choices.count <= 4 {
                ChoiceSelector(
                    label: nil, choices: choices.map { ($0, $0) }, selection: selection, height: Metrics.chip
                ) {
                    selection = $0
                }
            }
            if choices.count == 4 {
                Grid(horizontalSpacing: Metrics.Spacing.s, verticalSpacing: Metrics.Spacing.s) {
                    GridRow { pills(Array(choices.prefix(2)), fills: true) }
                    GridRow { pills(Array(choices.suffix(2)), fills: true) }
                }
            }
            FlowLayout(spacing: Metrics.Spacing.s) { pills(choices) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .haptic(.selection, trigger: selection)
    }

    private func pills(_ shown: [String], fills: Bool = false) -> some View {
        ForEach(shown, id: \.self) { choice in
            let isChosen = choice == selection
            Button {
                Motion.animate(Motion.rise) { selection = choice }
            } label: {
                Text(choice).font(.lineStrong).accessibleLineLimit()
                    .foregroundStyle(isChosen ? Palette.on : Palette.fg)
                    .padding(.horizontal, Metrics.Spacing.l).frame(minHeight: Metrics.chip)
                    .frame(maxWidth: fills ? .infinity : nil)
                    .background {
                        if isChosen {
                            Capsule().fill(Palette.fg).matchedGeometryEffect(id: "chosen", in: chosen)
                        } else {
                            Capsule().fill(Palette.wash)
                        }
                    }
                    .contentShape(.capsule)
            }
            .buttonStyle(SpringPressStyle(pressedScale: 0.96))
            .frame(minHeight: Metrics.tapTarget)
            .fixedSize(horizontal: !fills, vertical: false)
            .accessibilityAddTraits(isChosen ? .isSelected : [])
        }
    }
}
