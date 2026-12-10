import LifeUI
import SwiftUI

/// Over a translated chat's field (§10.5, §6.3): "Write in English → Thai", then each bubble that goes, exactly as it
/// will be sent, in the network's washed look; he may change one, and his change goes exactly, with what it says back
/// in his language, muted, under it. Its switch turns it off: his words go as typed. While translating the bubbles
/// shimmer and Send stays muted (the caller's `ComposerBubble.outgoing` is nil); a failure keeps his words, says why
/// and offers its fixes (Download). "Better wording" asks Life's model for a better one: off while Life is out of reach.
struct TranslationRow: View {
    @Environment(\.dynamicTypeSize) private var typeSize: DynamicTypeSize

    /// His language and the chat's, as he reads them ("English", "Thai").
    let from: String
    let to: String
    /// On: what goes is translated; off: his words go as typed.
    @Binding var isOn: Bool
    /// Each bubble that goes, in order; empty before he typed. He may change each.
    @Binding var going: [String]
    /// Under each bubble he changed: what it says back in his language (`ComposerBubble.backTranslation`).
    var backTranslations: [String?] = []
    var isTranslating = false
    /// Why it couldn't translate, word for word.
    var failure: String?
    /// What he can do about the failure, each a quiet chip after it.
    var fixes: [(String, () -> Void)] = []
    var look: ChatLook = .of(nil)
    /// Off while out of reach: the better wording comes from the Mac.
    var canBetterWord = true
    var isBetterWordingBusy = false
    let betterWording: () -> Void

    var body: some View {
        VStack(alignment: .trailing, spacing: Metrics.Spacing.s) {
            HStack(spacing: Metrics.Spacing.s) {
                // The label takes what's left, so the switch and the chip sit on one trailing edge in every row.
                Toggle(isOn: $isOn) {
                    Text("Write in \(from) → \(to)").font(.metaStrong).foregroundStyle(.secondary)
                        .lineLimit(typeSize.isAccessibilitySize ? nil : 1).minimumScaleFactor(0.8)
                }
                // Cream marks an on switch, as every switch of the app (`RowSwitch`); never the system's green.
                .tint(Palette.fg)
                if isOn, failure == nil {
                    QuietChip("Better wording", isMuted: true, isBusy: isBetterWordingBusy, action: betterWording)
                        .fixedSize()
                        .disabled(!canBetterWord || going.isEmpty || isTranslating || isBetterWordingBusy)
                }
            }
            if !isOn {
                EmptyView()
            } else if let failure {
                // Calm news, not a fault: Send still goes, as typed.
                Text(failure).font(.meta).foregroundStyle(Palette.muted)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .appears()
                ForEach(fixes.indices, id: \.self) { i in
                    QuietChip(fixes[i].0, action: fixes[i].1).fixedSize()
                }
            } else if isTranslating {
                MessageBubble(tone: .washed, look: look) { ShimmerText(text: Text(GlanceCopy.translating)) }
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
        .motion(Motion.standard, value: isOn)
    }
}

#if DEBUG
    #Preview("TranslationRow") {
        @Previewable @State var going = ["พรุ่งนี้เจอกันสิบโมงนะ", "เจอกันพรุ่งนี้"]
        VStack(spacing: Metrics.Spacing.m) {
            TranslationRow(
                from: "English", to: "Thai", isOn: .constant(true), going: $going,
                backTranslations: [nil, "See you tomorrow"],
                look: .of("whatsapp"), betterWording: {})
            TranslationRow(
                from: "English", to: "Thai", isOn: .constant(true), going: .constant([]), isTranslating: true
            ) {}
            TranslationRow(
                from: "English", to: "French", isOn: .constant(true), going: .constant([]),
                failure: "French isn’t downloaded on this iPhone. Send goes as you typed it.",
                fixes: [("Download French", {})]
            ) {}
        }
        .padding().background(Palette.bg)
    }
#endif
