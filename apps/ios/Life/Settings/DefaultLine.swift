import LifeWire
import LifeUI
import SwiftUI

struct DefaultLine: View {
    @Environment(\.dynamicTypeSize) private var typeSize: DynamicTypeSize

    let word: String
    var differs = false
    var reset: () -> Void = {}

    var body: some View {
        HStack(spacing: Metrics.Spacing.s) {
            Text("Default: \(word)").font(.line).foregroundStyle(Palette.muted).lineLimit(
                typeSize.isAccessibilitySize ? nil : 1)
            if differs {
                Button {
                    Motion.animate { reset() }
                } label: {
                    Text(GlanceCopy.reset).font(.metaStrong)
                        .foregroundStyle(Palette.fg)
                        .padding(.horizontal, Metrics.Spacing.s).frame(minHeight: Metrics.reactionMark)
                        .pillFill(Palette.tint)
                        .padding(Metrics.Spacing.m).contentShape(.rect).padding(-Metrics.Spacing.m)
                }
                .buttonStyle(SpringPressStyle(pressedScale: 0.96))
                .transition(.opacity.combined(with: .scale(scale: 0.85, anchor: .leading)))
            }
        }
        .frame(minHeight: Metrics.reactionMark, alignment: .leading)
        .motion(Motion.standard, value: differs)
    }
}
