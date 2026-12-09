import LifeUI
import SwiftUI

/// Over a translated chat's field (§10.5, §6.3): "Write in English → Thai", then the bubble that goes, exactly as it
/// will be sent, in the network's washed look; under it, muted, what his edited translation says back in his language.
/// While translating the bubble shimmers and Send stays muted (the caller's `BubbleRow.outgoing` is nil); a failure
/// keeps his words and says why. "Better wording" asks Life's model for a better one: off while Life is out of reach.
struct TranslationRow: View {
    /// His language and the chat's, as he reads them ("English", "Thai").
    let from: String
    let to: String
    /// The bubble that goes; nil before he typed.
    let going: String?
    /// His edit of the translation, said back in his language (`BubbleRow.backTranslation`).
    var backTranslation: String?
    var isTranslating = false
    /// Why it couldn't translate, word for word.
    var failure: String?
    var look: ChatLook = .of(nil)
    /// Off while out of reach: the better wording comes from the Mac.
    var canBetterWord = true
    var isBetterWordingBusy = false
    let betterWording: () -> Void

    var body: some View {
        VStack(alignment: .trailing, spacing: Metrics.Spacing.s) {
            HStack(spacing: Metrics.Spacing.s) {
                Text("Write in \(from) → \(to)").font(.metaStrong).foregroundStyle(Palette.muted)
                    .frame(maxWidth: .infinity, alignment: .leading)
                QuietChip("Better wording", isMuted: true, isBusy: isBetterWordingBusy, action: betterWording)
                    .fixedSize()
                    .disabled(!canBetterWord || going == nil || isTranslating || isBetterWordingBusy)
            }
            if let failure {
                Text(failure).font(.meta).foregroundStyle(Palette.flag)
                    .frame(maxWidth: .infinity, alignment: .trailing)
                    .appears()
            } else if isTranslating {
                MessageBubble(tone: .washed, look: look) { ShimmerText(text: Text("Translating…")) }
                    .font(.line).messageSide(isMine: true)
                    .appears(Motion.fade)
            } else if let going {
                MessageBubble(tone: .washed, look: look) { Text(going) }
                    .font(.line).messageSide(isMine: true)
                    .accessibilityLabel("Goes as: \(going)")
                    .appears(Motion.fade)
                if let backTranslation {
                    Text("Says: \(backTranslation)").font(.meta).foregroundStyle(Palette.muted)
                        .multilineTextAlignment(.trailing)
                        .appears()
                }
            }
        }
        .padding(.horizontal, Metrics.Spacing.m).padding(.vertical, Metrics.Spacing.s)
        .motion(Motion.standard, value: isTranslating)
        .motion(Motion.standard, value: failure)
    }
}
