import LifeUI
import SwiftUI

/// What a chat's field holds in Send's slot while the field is empty: Life drafts a reply. A draft open, the sparkle is
/// in that draft's own row (`DraftAnswerBar`), never in two places.
struct ComposerSparkle {
    /// What a tap does, for VoiceOver.
    let label: String
    /// False once the field holds something of his: Send takes the slot, dim until it may go.
    let isShown: Bool
    /// Send's slot stays though the field is empty.
    let holdsSlot: Bool
    /// Nil: nothing to do now, or Life is out of reach. The sparkle is dim and off.
    let act: (() -> Void)?
}

struct SparkleKey: View {
    let sparkle: ComposerSparkle

    var body: some View {
        Button {
            sparkle.act?()
        } label: {
            Glyph(.sparkle, size: 20)
                .foregroundStyle(Palette.fg.opacity(sparkle.act == nil ? Metrics.Opacity.faded : 1))
                .frame(width: Metrics.ratingMark, height: Metrics.ratingMark)
                // The microphone's own round well, so the two read as one pair.
                .background(Palette.fg.opacity(Metrics.Opacity.well), in: .circle)
                .motion(Motion.standard, value: sparkle.act == nil)
                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(sparkle.act == nil)
        .accessibilityLabel(sparkle.label)
    }
}
