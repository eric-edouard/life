import LifeUI
import SwiftUI

/// Over a translated chat's field (§10.5, §6.3): "Write in English → Thai", then each bubble that goes, exactly as it
/// will be sent, in the network's washed look; he may change one, and his change goes exactly, with what it says back
/// in his language, muted, under it. While translating the bubbles shimmer and Send stays muted (the caller's
/// `ComposerBubble.outgoing` is nil); a failure keeps his words and says why. "Better wording" asks Life's model for a
/// better one: off while Life is out of reach.
struct TranslationRow: View {
    /// His language and the chat's, as he reads them ("English", "Thai").
    let from: String
    let to: String
    /// Each bubble that goes, in order; empty before he typed. He may change each.
    @Binding var going: [String]
    /// Under each bubble he changed: what it says back in his language (`ComposerBubble.backTranslation`).
    var backTranslations: [String?] = []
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
                    .disabled(!canBetterWord || going.isEmpty || isTranslating || isBetterWordingBusy)
            }
            if let failure {
                Text(failure).font(.meta).foregroundStyle(Palette.flag)
                    .frame(maxWidth: .infinity, alignment: .trailing)
                    .appears()
            } else if isTranslating {
                MessageBubble(tone: .washed, look: look) { ShimmerText(text: Text("Translating…")) }
                    .font(.line).messageSide(isMine: true)
                    .appears(Motion.fade)
            } else {
                ForEach(going.indices, id: \.self) { i in
                    MessageBubble(tone: .washed, look: look) {
                        TextField("", text: $going[i], axis: .vertical).fixedSize(horizontal: false, vertical: true)
                    }
                    .font(.line).messageSide(isMine: true)
                    .accessibilityLabel("Goes as")
                    .appears(Motion.fade)
                    if let back = backTranslations.indices.contains(i) ? backTranslations[i] : nil {
                        Text("Says: \(back)").font(.meta).foregroundStyle(Palette.muted)
                            .multilineTextAlignment(.trailing)
                            .appears()
                    }
                }
            }
        }
        .padding(.horizontal, Metrics.Spacing.m).padding(.vertical, Metrics.Spacing.s)
        .motion(Motion.standard, value: isTranslating)
        .motion(Motion.standard, value: failure)
    }
}

#Preview("TranslationRow") {
    @Previewable @State var going = ["พรุ่งนี้เจอกันสิบโมงนะ", "เจอกันพรุ่งนี้"]
    VStack {
        TranslationRow(
            from: "English", to: "Thai", going: $going, backTranslations: [nil, "See you tomorrow"],
            look: .of("whatsapp"), betterWording: {})
        TranslationRow(from: "English", to: "Thai", going: .constant([]), isTranslating: true) {}
    }
    .padding().background(Palette.bg)
}
