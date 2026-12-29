import LifeUI
import SwiftUI

/// Live voice availability and actions passed only by Life's own thread field (`RootView`),
/// so messaging, search, and settings fields stay untouched.
struct ComposerLiveVoice {
    let isAvailable: Bool
    let isActive: Bool
    let start: () -> Void
}

/// Secondary voice button that stands directly left of the microphone when Send or Stop holds the trailing slot.
struct LiveVoiceKey: View {
    let start: () -> Void
    var width: CGFloat = Metrics.Dictation.cardDiscMin

    var body: some View {
        Button {
            Haptics.play(.light)
            start()
        } label: {
            Glyph(.wave, size: 20)
                .foregroundStyle(Palette.fg)
                .frame(width: Metrics.ratingMark, height: Metrics.ratingMark)
                .glassEffect(Glass.bar.interactive(), in: .circle)
                .frame(width: width, height: Metrics.tapTarget)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Talk with Life")
    }
}
