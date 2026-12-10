import LifeWire
import LifeUI
import SwiftUI

struct ChoicePills: View {
    @Environment(\.dynamicTypeSize) private var typeSize: DynamicTypeSize

    let choices: [String]
    @Binding var selection: String
    @Namespace private var chosen

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: Metrics.Spacing.zero) { pills(choices, wraps: false) }
                .padding(Metrics.Spacing.xs)
                .pillFill(Palette.wash)
                .fixedSize()
            if choices.count == 4 {
                Grid(horizontalSpacing: Metrics.Spacing.s, verticalSpacing: Metrics.Spacing.s) {
                    GridRow { pills(Array(choices.prefix(2)), wraps: true, fills: true) }
                    GridRow { pills(Array(choices.suffix(2)), wraps: true, fills: true) }
                }
            }
            FlowLayout(spacing: Metrics.Spacing.s) { pills(choices, wraps: true) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .sensoryFeedback(.selection, trigger: selection)
    }

    private func pills(_ shown: [String], wraps: Bool, fills: Bool = false) -> some View {
        ForEach(shown, id: \.self) { choice in
            let isChosen = choice == selection
            Button {
                Motion.animate(Motion.rise) { selection = choice }
            } label: {
                Text(choice).font(.lineStrong).lineLimit(typeSize.isAccessibilitySize ? nil : 1)
                    .foregroundStyle(isChosen ? Palette.on : Palette.fg)
                    .padding(.horizontal, Metrics.Spacing.l).frame(minHeight: Metrics.chip)
                    .frame(maxWidth: fills ? .infinity : nil)
                    .background {
                        if isChosen {
                            Capsule().fill(Palette.fg).matchedGeometryEffect(id: "chosen", in: chosen)
                        } else if wraps {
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
