import LifeWire
import LifeUI
import SwiftUI

struct SettingStepper: View {
    @Binding var value: Int
    let range: ClosedRange<Int>
    var step = 1
    /// Life's word for the number; none: the bare number.
    var unit: Setting.Unit?

    var body: some View {
        HStack(spacing: Metrics.Spacing.m) {
            Text(unit?.words("\(value)") ?? "\(value)").font(.bodyStrong).monospacedDigit()
                .contentTransition(.numericText(value: Double(value)))
                .foregroundStyle(Palette.fg)
            HStack(spacing: Metrics.Spacing.zero) {
                step(-step, mark: .minus, label: PhoneCopy.less)
                step(step, mark: .plus, label: PhoneCopy.more)
            }
            .glassEffect(.control.interactive(), in: .capsule)
        }
        .haptic(.selection, trigger: value)
    }

    private func step(_ by: Int, mark: Glyph.Mark, label: String) -> some View {
        let next = value + by
        return Button {
            Motion.animate { value = next }
        } label: {
            Glyph(mark, size: 14).foregroundStyle(Palette.fg)
                .frame(width: Metrics.askDisc, height: Metrics.chip).contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.96))
        .frame(minHeight: Metrics.tapTarget)
        .disabled(!range.contains(next))
        .opacity(range.contains(next) ? 1 : Metrics.Opacity.faded)
        .accessibilityLabel(label)
    }
}
